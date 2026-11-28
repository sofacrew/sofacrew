import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseEpisodeName, normalizeSeriesKey, compareEpisodes, episodeLabel } from '../server/library/episodeName.js';
import { isNewFile, hasReachedEnd, resumePosition, NEW_WINDOW_MS } from '../server/library/classify.js';
import { groupLibrary, OTHERS_KEY } from '../server/library/groups.js';
import { createLibraryState } from '../server/library/libraryState.js';
import { startWatchedTracker } from '../server/library/watchedTracker.js';

describe('parseEpisodeName: real file names', () => {
  const real = [
    ['Moonfall S01E03 MULTi AD 1080p CR WEB-DL AAC2.0 x264-GROUP.mkv', 'Moonfall', 1, 3],
    ['Moonfall S01E06 MULTi AD 1080p CR WEB-DL AAC2.0 H.264-GROUP.mkv', 'Moonfall', 1, 6],
    ['Lantern Hill - S01E09 - ONE.mkv', 'Lantern Hill', 1, 9],
    ['Harbor S17E48 SUBFRENCH 1080p.mkv', 'Harbor', 17, 48],
  ];
  it.each(real)('%s', (name, series, season, episode) => {
    expect(parseEpisodeName(name)).toMatchObject({ series, season, episode });
  });

  it('files all the Moonfall under the same series key', () => {
    const keys = [3, 4, 5, 6, 7].map((n) => parseEpisodeName(`Moonfall S01E0${n} MULTi AD 1080p.mkv`).seriesKey);
    expect(new Set(keys).size).toBe(1);
  });
});

describe('parseEpisodeName: common release forms', () => {
  it('absolute numbering with a group in square brackets', () => {
    expect(parseEpisodeName('[GroupName] Sousou no Frieren - 05 (1080p) [ABCD1234].mkv'))
      .toMatchObject({ series: 'Sousou no Frieren', season: null, episode: 5 });
    expect(parseEpisodeName('[Erai-raws] Kimetsu no Yaiba - 12v2 [1080p][Multiple Subtitle].mkv'))
      .toMatchObject({ series: 'Kimetsu no Yaiba', episode: 12 });
  });

  it('4-digit episodes (One Piece)', () => {
    expect(parseEpisodeName('One.Piece.S01E1100.MULTI.1080p.WEB.x264-GRP.mkv'))
      .toMatchObject({ series: 'One Piece', season: 1, episode: 1100 });
  });

  it('1x05 and EP07 forms', () => {
    expect(parseEpisodeName('Show Name 1x05 720p.mkv')).toMatchObject({ series: 'Show Name', season: 1, episode: 5 });
    expect(parseEpisodeName('Show Name EP07 1080p.mkv')).toMatchObject({ series: 'Show Name', episode: 7 });
  });

  it('an unrecognised name gives a null series, never an error', () => {
    for (const name of ['Clip BlackTorch 3min.mkv', 'Film Quelconque 2019 1080p BluRay.mkv', '', null, undefined, 'x'.repeat(400)]) {
      expect(parseEpisodeName(name)).toEqual({ series: null, seriesKey: null, season: null, episode: null });
    }
  });

  it('does not take an episode number for an empty series name', () => {
    expect(parseEpisodeName('S01E03.mkv').series).toBeNull();
  });
});

describe('normalizeSeriesKey', () => {
  it('ignores case, accents and punctuation', () => {
    expect(normalizeSeriesKey('MOONFALL')).toBe(normalizeSeriesKey('Moonfall'));
    expect(normalizeSeriesKey('Re:Zero')).toBe(normalizeSeriesKey('re zero'));
    expect(normalizeSeriesKey('Détective Conan')).toBe(normalizeSeriesKey('detective conan'));
  });
});

describe('compareEpisodes', () => {
  it('orders by season then by episode, not alphabetically', () => {
    const list = [
      { season: 1, episode: 10, fileName: 'a' }, { season: 1, episode: 2, fileName: 'b' },
      { season: 2, episode: 1, fileName: 'c' }, { season: 1, episode: 1, fileName: 'd' },
    ];
    expect(list.sort(compareEpisodes).map((f) => `${f.season}x${f.episode}`)).toEqual(['1x1', '1x2', '1x10', '2x1']);
  });
});

describe('isNewFile', () => {
  const now = 10 * NEW_WINDOW_MS;
  it('new: dropped less than 3 days ago and not watched', () => {
    expect(isNewFile({ createdAt: now - 1000, watched: false, now })).toBe(true);
    expect(isNewFile({ createdAt: now - NEW_WINDOW_MS + 1, watched: false, now })).toBe(true);
  });
  it('no longer new after 3 days', () => {
    expect(isNewFile({ createdAt: now - NEW_WINDOW_MS, watched: false, now })).toBe(false);
  });
  it('never new once it is watched', () => {
    expect(isNewFile({ createdAt: now - 1000, watched: true, now })).toBe(false);
  });
  it('never new without a usable drop date', () => {
    for (const createdAt of [null, undefined, 0, NaN, now + 5000]) {
      expect(isNewFile({ createdAt, watched: false, now })).toBe(false);
    }
  });
});

describe('hasReachedEnd', () => {
  it('true from 90%', () => {
    expect(hasReachedEnd(1280, 1420)).toBe(true); // 90.1 %
    expect(hasReachedEnd(1278, 1420)).toBe(true); // 90.0 %
    expect(hasReachedEnd(1277, 1420)).toBe(false);
  });
  it('false without a valid duration or position', () => {
    expect(hasReachedEnd(100, 0)).toBe(false);
    expect(hasReachedEnd(NaN, 1000)).toBe(false);
    expect(hasReachedEnd(500, undefined)).toBe(false);
  });
});

describe('groupLibrary', () => {
  const f = (over) => ({ mediaId: 'id', fileName: 'x.mkv', series: null, seriesKey: null, season: null, episode: null, createdAt: 1, isNew: false, watched: false, ...over });
  const ep = (series, n, over = {}) => f({
    mediaId: `${series}-${n}`, fileName: `${series} S01E0${n}.mkv`, series, seriesKey: series.toLowerCase(), season: 1, episode: n, ...over,
  });

  it('arranges a series\' episodes in playing order', () => {
    const groups = groupLibrary([ep('Moonfall', 5), ep('Moonfall', 3), ep('Moonfall', 4)]);
    expect(groups).toHaveLength(1);
    expect(groups[0].mediaIds).toEqual(['Moonfall-3', 'Moonfall-4', 'Moonfall-5']);
  });

  it('puts series with something new first, fully watched series last', () => {
    const groups = groupLibrary([
      ep('Vue', 1, { watched: true, createdAt: 900 }),
      ep('AVoir', 1, { createdAt: 500 }),
      ep('Neuve', 1, { isNew: true, createdAt: 100 }),
    ]);
    expect(groups.map((g) => g.title)).toEqual(['Neuve', 'AVoir', 'Vue']);
  });

  it('at equal rank, the most recent drop comes first', () => {
    const groups = groupLibrary([ep('Ancienne', 1, { createdAt: 100 }), ep('Recente', 1, { createdAt: 900 })]);
    expect(groups.map((g) => g.title)).toEqual(['Recente', 'Ancienne']);
  });

  it('groups files without a recognised series under "Other files"', () => {
    const groups = groupLibrary([f({ mediaId: 'a', fileName: 'Clip A.mkv', createdAt: 1 }), f({ mediaId: 'b', fileName: 'Clip B.mkv', createdAt: 2 })]);
    expect(groups).toEqual([{ key: OTHERS_KEY, title: 'Other files', mediaIds: ['b', 'a'] }]);
  });

  it('takes the name of the most recent release as the title (original case)', () => {
    const groups = groupLibrary([
      ep('moonfall', 3, { series: 'moonfall', createdAt: 100 }),
      ep('moonfall', 4, { series: 'MOONFALL', seriesKey: 'moonfall', createdAt: 900 }),
    ]);
    expect(groups[0].title).toBe('MOONFALL');
  });

  it('an empty list gives no group', () => {
    expect(groupLibrary([])).toEqual([]);
  });
});

describe('createLibraryState', () => {
  let dir;
  let file;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sofacrew-lib-'));
    file = path.join(dir, 'data', 'library.json');
  });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  it('marks and unmarks episodes, counting the real changes', async () => {
    const state = createLibraryState({ filePath: file, now: () => 1234, writeDelayMs: 1 });
    await state.load();
    expect(state.setWatched(['a', 'b'], true)).toBe(2);
    expect(state.setWatched(['a'], true)).toBe(0); // already watched
    expect(state.isWatched('a')).toBe(true);
    expect(state.watchedInfo('a')).toEqual({ at: 1234, how: 'manual' });
    expect(state.setWatched(['a', 'zzz'], false)).toBe(1);
    expect(state.isWatched('a')).toBe(false);
    // Lets the delayed write finish before the temporary folder is deleted: otherwise the
    // deletion and the write fight over the folder (ENOTEMPTY, a random failure seen once in
    // four).
    await state.flush();
  });

  it('writes the file and reads it back after a restart', async () => {
    const first = createLibraryState({ filePath: file, now: () => 5, writeDelayMs: 1 });
    await first.load();
    first.setWatched(['abc'], true, 'auto');
    await first.flush();
    const second = createLibraryState({ filePath: file });
    await second.load();
    expect(second.watchedInfo('abc')).toEqual({ at: 5, how: 'auto' });
    expect(await fs.stat(`${file}.tmp`).then(() => true, () => false)).toBe(false); // no temporary leftover
  });

  it('starts empty when the file does not exist', async () => {
    const state = createLibraryState({ filePath: file });
    await state.load();
    expect(state.count()).toBe(0);
  });

  it('keeps a copy of an unreadable file instead of silently overwriting it', async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '{ not json');
    const logs = [];
    const state = createLibraryState({ filePath: file, log: (m) => logs.push(m) });
    await state.load();
    expect(state.count()).toBe(0);
    expect(await fs.readFile(`${file}.corrupt`, 'utf8')).toBe('{ not json');
    expect(logs.some((l) => l.includes('unreadable'))).toBe(true);
  });

  it('several close changes give a consistent file', async () => {
    const state = createLibraryState({ filePath: file, writeDelayMs: 5 });
    await state.load();
    for (let i = 0; i < 20; i += 1) state.setWatched([`id${i}`], true);
    await state.flush();
    const reread = createLibraryState({ filePath: file });
    await reread.load();
    expect(reread.count()).toBe(20);
  });
});

describe('startWatchedTracker', () => {
  it('marks watched a room that reached 90%, only once', async () => {
    const marked = [];
    const seen = new Set();
    const tracker = startWatchedTracker({
      listRooms: () => [{ mediaId: 'fini', positionSeconds: 1300 }, { mediaId: 'en-cours', positionSeconds: 300 }],
      getDurationSeconds: async () => 1400,
      markWatched: (id) => { if (seen.has(id)) return false; seen.add(id); return true; },
      onMarked: (id) => marked.push(id),
      intervalMs: 3_600_000,
    });
    await tracker.tick();
    await tracker.tick();
    tracker.stop();
    expect(marked).toEqual(['fini']);
  });

  it('a media whose duration cannot be found does not bring down the check of the others', async () => {
    const marked = [];
    const tracker = startWatchedTracker({
      listRooms: () => [{ mediaId: 'casse', positionSeconds: 999 }, { mediaId: 'ok', positionSeconds: 950 }],
      getDurationSeconds: async (id) => { if (id === 'casse') throw new Error('manifeste absent'); return 1000; },
      markWatched: () => true,
      onMarked: (id) => marked.push(id),
      intervalMs: 3_600_000,
    });
    await tracker.tick();
    tracker.stop();
    expect(marked).toEqual(['ok']);
  });
});

describe('episodeLabel', () => {
  it('formats season and episode', () => {
    expect(episodeLabel({ season: 1, episode: 4 })).toBe('S01E04');
    expect(episodeLabel({ season: 17, episode: 48 })).toBe('S17E48');
    expect(episodeLabel({ season: null, episode: 7 })).toBe('E07');
    expect(episodeLabel({ season: 1, episode: 1100 })).toBe('S01E1100');
  });
  it('returns an empty string without a number', () => {
    expect(episodeLabel({ season: 1, episode: null })).toBe('');
    expect(episodeLabel({})).toBe('');
    expect(episodeLabel()).toBe('');
  });
});

describe('resumePosition', () => {
  it('remembers the position of a started episode', () => {
    expect(resumePosition(725.9, 1420)).toBe(725);
    expect(resumePosition(30, 1420)).toBe(30);
  });
  it('does not remember a mere trial nor an almost finished episode', () => {
    expect(resumePosition(12, 1420)).toBeNull();
    expect(resumePosition(29.9, 1420)).toBeNull();
    expect(resumePosition(1300, 1420)).toBeNull(); // more than 90 %: watched, we do not resume the credits
    expect(resumePosition(1420, 1420)).toBeNull();
  });
  it('does not break on invalid values', () => {
    for (const v of [NaN, undefined, null, -5]) expect(resumePosition(v, 1420)).toBeNull();
    expect(resumePosition(100, 0)).toBe(100); // unknown duration: we remember anyway (hasReachedEnd is false)
  });
});

describe('createLibraryState: resume position', () => {
  let dir;
  let file;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sofacrew-resume-'));
    file = path.join(dir, 'library.json');
  });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  it('remembers, reads back and erases a position', async () => {
    const state = createLibraryState({ filePath: file, writeDelayMs: 1 });
    await state.load();
    expect(state.getProgress('abc')).toBeNull();
    expect(state.setProgress('abc', 725.7)).toBe(true);
    expect(state.setProgress('abc', 725.9)).toBe(false); // same whole second: nothing changed
    expect(state.getProgress('abc')).toBe(725);
    await state.flush();

    const reloaded = createLibraryState({ filePath: file });
    await reloaded.load();
    expect(reloaded.getProgress('abc')).toBe(725);
    expect(reloaded.setProgress('abc', null)).toBe(true);
    expect(reloaded.getProgress('abc')).toBeNull();
    expect(reloaded.setProgress('abc', null)).toBe(false);
    await reloaded.flush();
  });

  it('ignores on load an absurd position written by hand', async () => {
    await fs.writeFile(file, JSON.stringify({ version: 1, watched: {}, progress: { ok: { positionSeconds: 90, at: 1 }, mauvais: { positionSeconds: -4 }, texte: { positionSeconds: 'x' }, vide: null } }));
    const state = createLibraryState({ filePath: file });
    await state.load();
    expect(state.getProgress('ok')).toBe(90);
    expect(state.getProgress('mauvais')).toBeNull();
    expect(state.getProgress('texte')).toBeNull();
    expect(state.getProgress('vide')).toBeNull();
  });

  it('an old file without a resume position loads normally', async () => {
    await fs.writeFile(file, JSON.stringify({ version: 1, watched: { a: { at: 5, how: 'manual' } } }));
    const state = createLibraryState({ filePath: file });
    await state.load();
    expect(state.isWatched('a')).toBe(true);
    expect(state.getProgress('a')).toBeNull();
  });
});

describe('startWatchedTracker: position tracking', () => {
  it('reports each room\'s position at every check', async () => {
    const seen = [];
    const tracker = startWatchedTracker({
      listRooms: () => [{ mediaId: 'a', positionSeconds: 100 }, { mediaId: 'b', positionSeconds: 5 }],
      getDurationSeconds: async () => 1400,
      markWatched: () => false,
      onProgress: (info) => seen.push(info),
      intervalMs: 3_600_000,
    });
    await tracker.tick();
    tracker.stop();
    expect(seen).toEqual([
      { mediaId: 'a', positionSeconds: 100, durationSeconds: 1400 },
      { mediaId: 'b', positionSeconds: 5, durationSeconds: 1400 },
    ]);
  });
});
