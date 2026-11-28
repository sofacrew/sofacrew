import { describe, it, expect } from 'vitest';
import { estimateEtaSeconds } from '../server/transcode/transcodeQueue.js';

describe('estimateEtaSeconds', () => {
  it('extrapolates linearly from the elapsed time and the progress', () => {
    // 10 s elapsed for 20% -> 50 s in total -> 40 s remaining
    expect(estimateEtaSeconds(0.2, 10_000)).toBe(40);
  });

  it('returns 0 very close to the end, never negative', () => {
    expect(estimateEtaSeconds(0.999, 60_000)).toBe(0);
    expect(estimateEtaSeconds(1, 60_000)).toBe(0);
  });

  it('returns nothing below the noise threshold (encoder just starting)', () => {
    expect(estimateEtaSeconds(0, 5_000)).toBeNull();
    expect(estimateEtaSeconds(0.01, 5_000)).toBeNull();
  });

  it('returns nothing without a usable elapsed time', () => {
    expect(estimateEtaSeconds(0.5, 0)).toBeNull();
    expect(estimateEtaSeconds(0.5, -100)).toBeNull();
  });
});
