import { describe, it, expect } from 'vitest';
import { describeEvent } from '../client/js/roomLog.js';
import { formatTime, formatClock } from '../client/js/format.js';

describe('describeEvent', () => {
  it("takes the example from the specification: Sam pauses at 4:37", () => {
    expect(describeEvent({ kind: 'pause', name: 'Sam', positionSeconds: 277 })).toBe('Sam paused at 4:37');
  });

  it('arrivals, departures and name change', () => {
    expect(describeEvent({ kind: 'join', name: 'Léa' })).toBe('Léa joined');
    expect(describeEvent({ kind: 'leave', name: 'Léa' })).toBe('Léa left');
    expect(describeEvent({ kind: 'rename', name: 'Samuel', previousName: 'Sam' })).toBe('Sam is now Samuel');
  });

  it('playback', () => {
    expect(describeEvent({ kind: 'play', name: 'Alex', positionSeconds: 3725 })).toBe('Alex started playback at 1:02:05');
  });

  it('a jump gives its direction when it is known', () => {
    expect(describeEvent({ kind: 'seek', name: 'Alex', positionSeconds: 725, fromSeconds: 100 })).toBe('Alex jumped forward to 12:05');
    expect(describeEvent({ kind: 'seek', name: 'Alex', positionSeconds: 60, fromSeconds: 600 })).toBe('Alex jumped back to 1:00');
    expect(describeEvent({ kind: 'seek', name: 'Alex', positionSeconds: 60 })).toBe('Alex jumped to 1:00');
    expect(describeEvent({ kind: 'seek', name: 'Alex', positionSeconds: 60, fromSeconds: 60 })).toBe('Alex jumped to 1:00');
  });

  it("skipping the intro has its own sentence", () => {
    expect(describeEvent({ kind: 'seek', name: 'Sam', positionSeconds: 184, fromSeconds: 97, via: 'skip-intro' })).toBe("Sam skipped the intro");
  });

  it('does not break on an unknown or incomplete event', () => {
    expect(describeEvent({ kind: 'inconnu', name: 'X' })).toBeNull();
    expect(describeEvent(null)).toBeNull();
    expect(describeEvent(undefined)).toBeNull();
    expect(describeEvent('texte')).toBeNull();
    expect(describeEvent({ kind: 'pause', name: 'X' })).toBe('X paused');
  });

  it('the name stays plain text: no interpretation, the client shows it with textContent', () => {
    expect(describeEvent({ kind: 'join', name: '<b>gras</b>' })).toBe('<b>gras</b> joined');
  });
});

describe('formatTime', () => {
  it('formats minutes:seconds then hours', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(277.9)).toBe('4:37');
    expect(formatTime(3725)).toBe('1:02:05');
  });
  it('does not break on an invalid value', () => {
    expect(formatTime(NaN)).toBe('0:00');
    expect(formatTime(-5)).toBe('0:00');
    expect(formatTime(undefined)).toBe('0:00');
  });
});

describe('formatClock', () => {
  it("gives the local time on 8 characters, as in the specification's example", () => {
    expect(formatClock(new Date(2026, 10, 15, 18, 26, 40).getTime())).toBe('18:26:40');
    expect(formatClock(new Date(2026, 10, 15, 7, 5, 9).getTime())).toBe('07:05:09');
  });
  it('does not break on an invalid date', () => {
    expect(formatClock(NaN)).toBe('--:--:--');
  });
});

describe('describeEvent: episodes added by the host', () => {
  it('announces one or several episodes, never showing anything but a number', () => {
    expect(describeEvent({ kind: 'add', count: 1, total: 4 })).toBe('The host added an episode to the room');
    expect(describeEvent({ kind: 'add', count: 3, total: 6 })).toBe('The host added 3 episodes to the room');
    // A field that is not an integer is not displayed as it is.
    expect(describeEvent({ kind: 'add', count: '<b>9</b>' })).toBe('The host added an episode to the room');
    expect(describeEvent({ kind: 'add' })).toBe('The host added an episode to the room');
  });
});

describe('describeEvent: episodes', () => {
  it('automatic switch and a viewer\'s choice', () => {
    expect(describeEvent({ kind: 'episode', auto: true, label: 'S01E04', index: 1 })).toBe('Next episode: S01E04');
    expect(describeEvent({ kind: 'episode', auto: false, name: 'Sam', label: 'S01E05', index: 2 })).toBe('Sam started S01E05');
    expect(describeEvent({ kind: 'episode', auto: true, title: 'Film', index: 0 })).toBe('Next episode: Film');
    expect(describeEvent({ kind: 'episode', auto: true, index: 3 })).toBe('Next episode: episode 4');
  });
  it('cancelling the switch to the next one', () => {
    expect(describeEvent({ kind: 'next-cancel', name: 'Alex' })).toBe("Alex cancelled the switch to the next episode");
  });
});
