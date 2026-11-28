import { describe, it, expect } from 'vitest';
import { sanitizeName, createEventLog, publicEvent, MAX_NAME_LENGTH } from '../server/rooms/eventLog.js';

describe('sanitizeName', () => {
  it('keeps a normal name as it is', () => {
    expect(sanitizeName('Sam')).toBe('Sam');
    expect(sanitizeName('Léa-Marie')).toBe('Léa-Marie');
    expect(sanitizeName('日本語')).toBe('日本語');
  });

  it('rogne les espaces et compacte les espaces multiples', () => {
    expect(sanitizeName('  Sam   the   Great  ')).toBe('Sam the Great');
  });

  it('removes control characters and text-direction marks', () => {
    expect(sanitizeName('Sam\u0007\u0000')).toBe('Sam');
    expect(sanitizeName('\u202eSam')).toBe('Sam'); // reading-direction override
    expect(sanitizeName('S\u200bam')).toBe('Sam'); // zero-width space
    expect(sanitizeName('Sam\n\r\tLe')).toBe('Sam Le');
  });

  it('bounds to 24 characters without cutting an emoji in two', () => {
    expect(sanitizeName('x'.repeat(100))).toHaveLength(MAX_NAME_LENGTH);
    const emojis = sanitizeName('😀'.repeat(40));
    expect([...emojis]).toHaveLength(MAX_NAME_LENGTH);
    expect(emojis).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/); // no half an emoji
  });

  it('returns null for anything that is not a usable name', () => {
    for (const bad of ['', '   ', '\u200b\u200b', '\n', null, undefined, 42, {}, [], true]) {
      expect(sanitizeName(bad)).toBeNull();
    }
  });

  it('does not let HTML through in an executable form (it will be shown as plain text, but we do not assume it)', () => {
    // The name is text: "<b>" stays as characters, never interpreted (the client uses
    // textContent).
    expect(sanitizeName('<img src=x onerror=alert(1)>')).toBe('<img src=x onerror=alert(1)>'.slice(0, MAX_NAME_LENGTH));
  });
});

describe('createEventLog', () => {
  const clock = (start = 1000) => { let t = start; return { now: () => t, advance: (ms) => { t += ms; } }; };

  it('numbers the events and returns them in order', () => {
    const c = clock();
    const log = createEventLog({ now: c.now });
    log.record({ kind: 'join', viewerId: 1, name: 'Alex' });
    c.advance(500);
    log.record({ kind: 'pause', viewerId: 1, name: 'Alex', positionSeconds: 10 });
    const events = log.snapshot();
    expect(events.map((e) => [e.id, e.kind, e.at])).toEqual([[1, 'join', 1000], [2, 'pause', 1500]]);
  });

  it('only keeps the latest events', () => {
    const log = createEventLog({ max: 3 });
    for (let i = 0; i < 10; i += 1) log.record({ kind: 'pause', viewerId: 1, name: 'K', positionSeconds: i });
    const events = log.snapshot();
    expect(events).toHaveLength(3);
    expect(events.map((e) => e.positionSeconds)).toEqual([7, 8, 9]);
  });

  it('a burst of jumps by the same viewer makes a single line, with its starting point', () => {
    const c = clock();
    const log = createEventLog({ now: c.now });
    const first = log.record({ kind: 'seek', viewerId: 1, name: 'Sam', positionSeconds: 70, fromSeconds: 60 });
    c.advance(500);
    const second = log.record({ kind: 'seek', viewerId: 1, name: 'Sam', positionSeconds: 90, fromSeconds: 70 });
    c.advance(500);
    const third = log.record({ kind: 'seek', viewerId: 1, name: 'Sam', positionSeconds: 120, fromSeconds: 90 });
    expect(second.id).toBe(first.id);
    expect(third.id).toBe(first.id);
    const events = log.snapshot();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ positionSeconds: 120, fromSeconds: 60 }); // from the start of the burst to its end
  });

  it('does not merge the jumps of two viewers, nor a late jump', () => {
    const c = clock();
    const log = createEventLog({ now: c.now });
    log.record({ kind: 'seek', viewerId: 1, name: 'A', positionSeconds: 10, fromSeconds: 0 });
    log.record({ kind: 'seek', viewerId: 2, name: 'B', positionSeconds: 20, fromSeconds: 10 });
    c.advance(4000);
    log.record({ kind: 'seek', viewerId: 2, name: 'B', positionSeconds: 30, fromSeconds: 20 });
    expect(log.snapshot()).toHaveLength(3);
  });

  it('does not merge a jump with another type of event', () => {
    const log = createEventLog();
    log.record({ kind: 'pause', viewerId: 1, name: 'A', positionSeconds: 10 });
    log.record({ kind: 'seek', viewerId: 1, name: 'A', positionSeconds: 20, fromSeconds: 10 });
    expect(log.snapshot()).toHaveLength(2);
  });

  it('never passes on the internal connection identifier', () => {
    const log = createEventLog();
    log.record({ kind: 'join', viewerId: 42, name: 'Alex' });
    expect(log.snapshot()[0]).not.toHaveProperty('viewerId');
    expect(publicEvent({ id: 1, viewerId: 9, kind: 'join' })).toEqual({ id: 1, kind: 'join' });
  });
});
