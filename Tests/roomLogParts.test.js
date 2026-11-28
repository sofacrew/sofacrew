import { describe, it, expect } from 'vitest';
import { describeEvent, describeEventParts } from '../client/js/roomLog.js';

describe('describeEventParts: the name is a separate piece (coloured by the page)', () => {
  it('marks the name with who', () => {
    expect(describeEventParts({ kind: 'pause', name: 'Sam', positionSeconds: 277 }))
      .toEqual([{ text: 'Sam', who: true }, { text: ' paused at 4:37' }]);
    expect(describeEventParts({ kind: 'join', name: 'Alex' })).toEqual([{ text: 'Alex', who: true }, { text: ' joined' }]);
  });

  it('a name change: only the new name is marked', () => {
    expect(describeEventParts({ kind: 'rename', previousName: 'Guest 482', name: 'Sam' }))
      .toEqual([{ text: 'Guest 482 is now ' }, { text: 'Sam', who: true }]);
  });

  it('an automatically started episode has no name', () => {
    const parts = describeEventParts({ kind: 'episode', auto: true, label: 'S01E06' });
    expect(parts).toEqual([{ text: 'Next episode: S01E06' }]);
    expect(parts.some((p) => p.who)).toBe(false);
  });

  it('the name stays plain text, never HTML', () => {
    const parts = describeEventParts({ kind: 'join', name: '<img src=x onerror=alert(1)>' });
    expect(parts[0]).toEqual({ text: '<img src=x onerror=alert(1)>', who: true });
  });

  it('unknown or invalid event: null', () => {
    expect(describeEventParts({ kind: 'inconnu' })).toBeNull();
    expect(describeEventParts(null)).toBeNull();
    expect(describeEventParts('texte')).toBeNull();
  });
});

describe('describeEvent: the full sentence is unchanged', () => {
  it('rebuilds the same sentence as before', () => {
    expect(describeEvent({ kind: 'pause', name: 'Sam', positionSeconds: 277 })).toBe('Sam paused at 4:37');
    expect(describeEvent({ kind: 'seek', name: 'Alex', positionSeconds: 600, fromSeconds: 277 })).toBe('Alex jumped forward to 10:00');
    expect(describeEvent({ kind: 'seek', name: 'Alex', via: 'skip-intro' })).toBe('Alex skipped the intro');
    expect(describeEvent({ kind: 'next-cancel', name: 'Lou' })).toBe('Lou cancelled the switch to the next episode');
    expect(describeEvent({ kind: 'inconnu' })).toBeNull();
  });
});
