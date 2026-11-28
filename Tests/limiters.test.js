import { describe, it, expect } from 'vitest';
import { createAttemptLimiter } from '../server/security/attemptLimiter.js';
import { createRateLimiter } from '../server/rooms/rateLimiter.js';

// Manual clock: we move time forward without waiting.
const clock = (start = 1_000_000) => {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
};

describe('createAttemptLimiter (host password)', () => {
  it('locks an IP after the allowed number of failures', () => {
    const c = clock();
    const limiter = createAttemptLimiter({ limit: 3, windowMs: 60_000, now: c.now });
    expect(limiter.isLocked('1.1.1.1')).toBe(false);
    expect(limiter.registerFailure('1.1.1.1')).toBe(1);
    expect(limiter.registerFailure('1.1.1.1')).toBe(2);
    expect(limiter.isLocked('1.1.1.1')).toBe(false);
    expect(limiter.registerFailure('1.1.1.1')).toBe(3);
    expect(limiter.isLocked('1.1.1.1')).toBe(true);
  });

  it("isolates IPs: a stranger's lockout does not touch the host", () => {
    const c = clock();
    const limiter = createAttemptLimiter({ limit: 2, windowMs: 60_000, now: c.now });
    limiter.registerFailure('attaquant');
    limiter.registerFailure('attaquant');
    expect(limiter.isLocked('attaquant')).toBe(true);
    expect(limiter.isLocked('alex')).toBe(false);
  });

  it('forgets the failures that left the window', () => {
    const c = clock();
    const limiter = createAttemptLimiter({ limit: 2, windowMs: 60_000, now: c.now });
    limiter.registerFailure('a');
    limiter.registerFailure('a');
    expect(limiter.isLocked('a')).toBe(true);
    c.advance(60_001);
    expect(limiter.isLocked('a')).toBe(false);
  });

  it('resets after a successful login (clear)', () => {
    const c = clock();
    const limiter = createAttemptLimiter({ limit: 2, windowMs: 60_000, now: c.now });
    limiter.registerFailure('a');
    limiter.clear('a');
    expect(limiter.registerFailure('a')).toBe(1);
  });

  it('purges keys never seen again with sweep()', () => {
    const c = clock();
    const limiter = createAttemptLimiter({ limit: 5, windowMs: 60_000, now: c.now });
    for (let i = 0; i < 50; i += 1) limiter.registerFailure(`ip-${i}`);
    expect(limiter.size()).toBe(50);
    c.advance(61_000);
    limiter.sweep();
    expect(limiter.size()).toBe(0);
  });
});

describe('createRateLimiter (WebSocket rate)', () => {
  it('accepts up to the limit then refuses', () => {
    const c = clock();
    const limiter = createRateLimiter({ limit: 3, windowMs: 1000, now: c.now });
    expect([limiter.hit(), limiter.hit(), limiter.hit()]).toEqual([true, true, true]);
    expect(limiter.hit()).toBe(false);
  });

  it('accepts again once the window has elapsed', () => {
    const c = clock();
    const limiter = createRateLimiter({ limit: 2, windowMs: 1000, now: c.now });
    limiter.hit();
    limiter.hit();
    expect(limiter.hit()).toBe(false);
    c.advance(1000);
    expect(limiter.hit()).toBe(true);
  });

  it('normal use (a few messages per second) is never refused with the default values', () => {
    const c = clock();
    const limiter = createRateLimiter({ now: c.now });
    let refused = 0;
    for (let second = 0; second < 120; second += 1) {
      for (let i = 0; i < 5; i += 1) if (!limiter.hit()) refused += 1;
      c.advance(1000);
    }
    expect(refused).toBe(0);
  });
});
