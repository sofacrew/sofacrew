import { describe, it, expect } from 'vitest';
import {
  toggleEpisode, toggleMany, removeEpisode, moveEpisode, pruneUnavailable,
  nextUnwatchedPerSeries, playlistDuration, seriesCount, formatTotal, MAX_PLAYLIST,
} from '../client/js/playlist.js';
import { MAX_PLAYLIST_LENGTH } from '../server/rooms/roomManager.js';

describe('toggleEpisode', () => {
  it('ticks at the end, unticks if already present', () => {
    expect(toggleEpisode([], 'a')).toEqual(['a']);
    expect(toggleEpisode(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleEpisode(['a', 'b', 'c'], 'b')).toEqual(['a', 'c']);
  });

  it('never modifies the received array', () => {
    const order = ['a', 'b'];
    toggleEpisode(order, 'c');
    toggleEpisode(order, 'a');
    expect(order).toEqual(['a', 'b']);
  });

  it('refuses to go beyond the limit', () => {
    const full = Array.from({ length: 3 }, (_, i) => `e${i}`);
    expect(toggleEpisode(full, 'nouveau', 3)).toEqual(full);
    expect(toggleEpisode(full, 'e1', 3)).toEqual(['e0', 'e2']); // unticking stays possible
  });

  it('the limit is the server\'s', () => {
    expect(MAX_PLAYLIST).toBe(MAX_PLAYLIST_LENGTH);
  });
});

describe('toggleMany: tick a whole series', () => {
  it('adds the missing ones, in the given order, without duplicates', () => {
    expect(toggleMany(['x'], ['a', 'b', 'c'])).toEqual(['x', 'a', 'b', 'c']);
    expect(toggleMany(['b'], ['a', 'b', 'c'])).toEqual(['b', 'a', 'c']);
    expect(toggleMany([], ['a', 'a', 'b'])).toEqual(['a', 'b']);
  });

  it('unticks everything if everything is already ticked, and leaves the other series', () => {
    expect(toggleMany(['x', 'a', 'b'], ['a', 'b'])).toEqual(['x']);
  });

  it('respects the limit without crashing', () => {
    expect(toggleMany(['x'], ['a', 'b', 'c'], 2)).toEqual(['x', 'a']);
    expect(toggleMany([], [])).toEqual([]);
  });
});

describe('moveEpisode', () => {
  const order = ['a', 'b', 'c', 'd'];

  it('moves up and down by one place', () => {
    expect(moveEpisode(order, 'c', -1)).toEqual(['a', 'c', 'b', 'd']);
    expect(moveEpisode(order, 'b', 1)).toEqual(['a', 'c', 'b', 'd']);
  });

  it('never leaves the list', () => {
    expect(moveEpisode(order, 'a', -1)).toEqual(order);
    expect(moveEpisode(order, 'd', 1)).toEqual(order);
    expect(moveEpisode(order, 'a', 99)).toEqual(['b', 'c', 'd', 'a']);
    expect(moveEpisode(order, 'd', -99)).toEqual(['d', 'a', 'b', 'c']);
  });

  it('an unknown identifier or an invalid step changes nothing', () => {
    expect(moveEpisode(order, 'z', 1)).toEqual(order);
    expect(moveEpisode(order, 'b', 0)).toEqual(order);
    expect(moveEpisode(order, 'b', 1.5)).toEqual(order);
    expect(moveEpisode(order, 'b', NaN)).toEqual(order);
  });

  it('never modifies the received array', () => {
    moveEpisode(order, 'c', -2);
    expect(order).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('removeEpisode and pruneUnavailable', () => {
  it('removes an episode', () => {
    expect(removeEpisode(['a', 'b'], 'a')).toEqual(['b']);
    expect(removeEpisode(['a'], 'z')).toEqual(['a']);
  });

  it('drops the episodes that are no longer ready, keeping the order', () => {
    expect(pruneUnavailable(['a', 'b', 'c'], new Set(['a', 'c']))).toEqual(['a', 'c']);
    expect(pruneUnavailable(['a', 'b'], ['b'])).toEqual(['b']);
    expect(pruneUnavailable([], ['a'])).toEqual([]);
  });
});

describe('nextUnwatchedPerSeries', () => {
  const files = new Map([
    ['o6', { encoded: true, watched: true }], ['o7', { encoded: true, watched: true }], ['o8', { encoded: true, watched: false }], ['o9', { encoded: false, watched: false }],
    ['a19', { encoded: true, watched: true }], ['a20', { encoded: true, watched: true }],
    ['f1', { encoded: true, watched: true }], ['f2', { encoded: false, watched: false }],
    ['n1', { encoded: true, watched: false }],
    ['x1', { encoded: true, watched: false }],
  ]);
  const groups = [
    { key: 'moonfall', mediaIds: ['o6', 'o7', 'o8', 'o9'] },
    { key: 'silver ace', mediaIds: ['a19', 'a20'] },
    { key: 'full clearing', mediaIds: ['f1', 'f2'] },
    { key: 'new', mediaIds: ['n1'] },
    { key: '__others__', mediaIds: ['x1'] },
  ];

  it('the first ready, unwatched episode of each series', () => {
    expect(nextUnwatchedPerSeries(groups, files)).toEqual(['o8', 'n1']);
  });

  it('a fully watched series, or one whose next episode is not encoded, adds nothing', () => {
    expect(nextUnwatchedPerSeries([groups[1], groups[2]], files)).toEqual([]);
  });

  it('ignores "Other files" and unknown identifiers', () => {
    expect(nextUnwatchedPerSeries([groups[4]], files)).toEqual([]);
    expect(nextUnwatchedPerSeries([{ key: 's', mediaIds: ['inconnu'] }], files)).toEqual([]);
    expect(nextUnwatchedPerSeries([], files)).toEqual([]);
  });
});

describe('duration and summary', () => {
  const files = new Map([
    ['a', { seriesKey: 'x', manifest: { durationSeconds: 1420.4 } }],
    ['b', { seriesKey: 'x', manifest: { durationSeconds: 1416.9 } }],
    ['c', { seriesKey: 'y', manifest: { durationSeconds: 'illisible' } }],
    ['d', { seriesKey: null, manifest: null }],
  ]);

  it('adds up the known durations, ignores the rest', () => {
    expect(playlistDuration(['a', 'b'], files)).toBeCloseTo(2837.3, 1);
    expect(playlistDuration(['a', 'c', 'd', 'inconnu'], files)).toBeCloseTo(1420.4, 1);
    expect(playlistDuration([], files)).toBe(0);
  });

  it('counts the distinct series; a file without a series counts as one', () => {
    expect(seriesCount(['a', 'b'], files)).toBe(1);
    expect(seriesCount(['a', 'c'], files)).toBe(2);
    expect(seriesCount(['d', 'inconnu'], files)).toBe(2);
    expect(seriesCount([], files)).toBe(0);
  });

  it('formatTotal: readable', () => {
    expect(formatTotal(0)).toBe('0 s');
    expect(formatTotal(45)).toBe('45 s');
    expect(formatTotal(1420)).toBe('24 min');
    expect(formatTotal(7080)).toBe('1 h 58');
    expect(formatTotal(7200)).toBe('2 h');
    expect(formatTotal(-5)).toBe('0 s');
    expect(formatTotal('abc')).toBe('0 s');
  });
});
