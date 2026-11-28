import { describe, it, expect } from 'vitest';
import {
  shouldCorrectDrift, DRIFT_THRESHOLD_SECONDS, MIN_CORRECTION_INTERVAL_MS, LOCAL_SEEK_QUIET_MS,
} from '../client/js/syncDrift.js';
import { createRecoveryPlanner } from '../client/js/recovery.js';
import { loadPrefs, savePrefs, pickAudioTrack, pickSubtitleTrack, PREFS_KEY } from '../client/js/trackPrefs.js';
import { chapterAt, activeSkip, chapterMarks } from '../client/js/chapters.js';

describe('shouldCorrectDrift', () => {
  const ok = { localTime: 100, serverTime: 110, localPaused: false, seeking: false, readyState: 4, now: 1_000_000, lastCorrectionAt: 0, lastLocalSeekAt: 0 };

  it('resyncs a viewer who is more than 2 s behind', () => {
    expect(shouldCorrectDrift(ok)).toBe(true);
    expect(shouldCorrectDrift({ ...ok, localTime: 120, serverTime: 100 })).toBe(true); // ahead too
  });

  it('does nothing below the threshold', () => {
    expect(shouldCorrectDrift({ ...ok, serverTime: 100 + DRIFT_THRESHOLD_SECONDS })).toBe(false);
    expect(shouldCorrectDrift({ ...ok, serverTime: 100.5 })).toBe(false);
  });

  it('never fights a viewer who is loading or jumping', () => {
    expect(shouldCorrectDrift({ ...ok, seeking: true })).toBe(false);
    expect(shouldCorrectDrift({ ...ok, readyState: 2 })).toBe(false); // buffering
    expect(shouldCorrectDrift({ ...ok, applyingRemote: true })).toBe(false);
  });

  it('does not touch a video that is paused on the viewer\'s side', () => {
    expect(shouldCorrectDrift({ ...ok, localPaused: true })).toBe(false);
  });

  it('lets their own jump through before resyncing', () => {
    expect(shouldCorrectDrift({ ...ok, lastLocalSeekAt: ok.now - (LOCAL_SEEK_QUIET_MS - 1) })).toBe(false);
    expect(shouldCorrectDrift({ ...ok, lastLocalSeekAt: ok.now - LOCAL_SEEK_QUIET_MS })).toBe(true);
  });

  it('at most one resync every 15 s', () => {
    expect(shouldCorrectDrift({ ...ok, lastCorrectionAt: ok.now - (MIN_CORRECTION_INTERVAL_MS - 1) })).toBe(false);
    expect(shouldCorrectDrift({ ...ok, lastCorrectionAt: ok.now - MIN_CORRECTION_INTERVAL_MS })).toBe(true);
  });

  it('refuses invalid values rather than jumping anywhere', () => {
    expect(shouldCorrectDrift({ ...ok, serverTime: NaN })).toBe(false);
    expect(shouldCorrectDrift({ ...ok, localTime: undefined })).toBe(false);
  });
});

describe('createRecoveryPlanner', () => {
  const clock = () => { let t = 0; return { now: () => t, advance: (ms) => { t += ms; } }; };

  it('retries a network error with exponential back-off then gives up', () => {
    const c = clock();
    const plan = createRecoveryPlanner({ now: c.now });
    const delays = [];
    let last;
    for (let i = 0; i < 9; i += 1) { last = plan.next('network'); delays.push(last.delayMs); c.advance(100); }
    expect(delays.slice(0, 8)).toEqual([1000, 2000, 4000, 8000, 8000, 8000, 8000, 8000]);
    expect(last).toEqual({ action: 'fatal' });
  });

  it('gets its whole network budget back once the window has elapsed', () => {
    const c = clock();
    const plan = createRecoveryPlanner({ now: c.now });
    for (let i = 0; i < 8; i += 1) plan.next('network');
    c.advance(301_000);
    expect(plan.next('network')).toEqual({ action: 'restart-load', delayMs: 1000 });
  });

  it('media error: recovery, then codec swap, then giving up', () => {
    const c = clock();
    const plan = createRecoveryPlanner({ now: c.now });
    expect(plan.next('media').action).toBe('recover-media');
    c.advance(1000);
    expect(plan.next('media').action).toBe('swap-codec-and-recover');
    c.advance(1000);
    expect(plan.next('media').action).toBe('fatal');
  });

  it('a media error isolated in time starts from zero again', () => {
    const c = clock();
    const plan = createRecoveryPlanner({ now: c.now });
    plan.next('media');
    c.advance(31_000);
    expect(plan.next('media').action).toBe('recover-media');
  });

  it('any other fatal error is given up on', () => {
    expect(createRecoveryPlanner().next('autre').action).toBe('fatal');
  });
});

describe('trackPrefs', () => {
  const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };

  it('remembers and reads back a choice, merging audio and subtitles', () => {
    const s = memory();
    savePrefs(s, { audio: { lang: 'jpn', name: 'jpn' } });
    savePrefs(s, { subtitles: { language: 'fre', title: 'French' } });
    expect(loadPrefs(s)).toEqual({ audio: { lang: 'jpn', name: 'jpn' }, subtitles: { language: 'fre', title: 'French' } });
  });

  it('survives unavailable or corrupted storage', () => {
    expect(loadPrefs({ getItem: () => { throw new Error('bloque'); } })).toEqual({});
    expect(loadPrefs({ getItem: () => '{ not json' })).toEqual({});
    expect(() => savePrefs({ getItem: () => null, setItem: () => { throw new Error('plein'); } }, { a: 1 })).not.toThrow();
    const s = memory(); s.setItem(PREFS_KEY, '42');
    expect(loadPrefs(s)).toEqual({});
  });

  describe('pickAudioTrack (Moonfall: fre dub, jpn, fre audio description)', () => {
    const tracks = [{ id: 0, lang: 'fre', name: 'fre' }, { id: 1, lang: 'jpn', name: 'jpn' }, { id: 2, lang: 'fre', name: 'Audiodescription' }];
    it('finds the chosen language', () => {
      expect(pickAudioTrack(tracks, { lang: 'jpn', name: 'jpn' }).id).toBe(1);
    });
    it('tells two tracks of the same language apart by their name', () => {
      expect(pickAudioTrack(tracks, { lang: 'fre', name: 'Audiodescription' }).id).toBe(2);
      expect(pickAudioTrack(tracks, { lang: 'fre', name: 'fre' }).id).toBe(0);
    });
    it('falls back on the first track of the language if the name changed', () => {
      expect(pickAudioTrack(tracks, { lang: 'fre', name: 'autre nom' }).id).toBe(0);
    });
    it('returns null if the language is missing or there is no preference (default track)', () => {
      expect(pickAudioTrack(tracks, { lang: 'kor', name: '' })).toBeNull();
      expect(pickAudioTrack(tracks, undefined)).toBeNull();
      expect(pickAudioTrack(undefined, { lang: 'fre' })).toBeNull();
    });
  });

  describe('pickSubtitleTrack (Lantern Hill)', () => {
    const tracks = [
      { language: 'eng', title: 'English [Signs]', forced: true },
      { language: 'eng', title: 'English', forced: false },
      { language: 'fre', title: 'French', forced: false },
    ];
    it('"None" is a choice that is remembered', () => {
      expect(pickSubtitleTrack(tracks, { none: true })).toEqual({ none: true });
    });
    it('finds the track by language and title', () => {
      expect(pickSubtitleTrack(tracks, { language: 'fre', title: 'French' })).toBe(tracks[2]);
    });
    it('prefers a non-forced track of the same language to the Signs track', () => {
      expect(pickSubtitleTrack(tracks, { language: 'eng', title: 'Another title' })).toBe(tracks[1]);
    });
    it('returns null without a preference or with a missing language (default track)', () => {
      expect(pickSubtitleTrack(tracks, undefined)).toBeNull();
      expect(pickSubtitleTrack(tracks, { language: 'kor', title: 'x' })).toBeNull();
    });
  });
});

describe('chapters (player side)', () => {
  const chapters = [
    { start: 0, end: 97, title: null, kind: null },
    { start: 97, end: 184, title: 'Intro', kind: 'intro' },
    { start: 184, end: 1420, title: null, kind: null },
  ];
  it('finds the chapter of an instant, start included and end excluded', () => {
    expect(chapterAt(chapters, 0).start).toBe(0);
    expect(chapterAt(chapters, 97).title).toBe('Intro');
    expect(chapterAt(chapters, 183.9).title).toBe('Intro');
    expect(chapterAt(chapters, 184).start).toBe(184);
    expect(chapterAt(chapters, 1420)).toBeNull();
    expect(chapterAt([], 10)).toBeNull();
    expect(chapterAt(undefined, 10)).toBeNull();
  });
  it('offers to skip the intro during the intro, towards the end of the chapter', () => {
    expect(activeSkip(chapters, 100)).toEqual({ label: 'Skip intro', target: 184 });
    expect(activeSkip(chapters, 97)).not.toBeNull();
  });
  it('offers nothing outside the intro nor in its last 2 seconds', () => {
    expect(activeSkip(chapters, 50)).toBeNull();
    expect(activeSkip(chapters, 183)).toBeNull();
    expect(activeSkip(chapters, 500)).toBeNull();
    expect(activeSkip([], 100)).toBeNull();
  });
  it('draws a mark at each chapter start except the first', () => {
    expect(chapterMarks(chapters, 1420)).toEqual([97 / 1420, 184 / 1420]);
    expect(chapterMarks([], 1420)).toEqual([]);
    expect(chapterMarks(chapters, 0)).toEqual([]);
  });
});

describe('activeSkip: next episode during the end credits', () => {
  const chapters = [
    { start: 0, end: 90, title: null, kind: null },
    { start: 90, end: 1330, title: null, kind: null },
    { start: 1330, end: 1420, title: 'Credits', kind: 'credits' },
  ];
  it('offers the next episode during the credits when the room has one', () => {
    expect(activeSkip(chapters, 1340, { hasNext: true })).toEqual({ label: 'Next episode', next: true });
  });
  it('offers nothing during the credits without a next episode', () => {
    expect(activeSkip(chapters, 1340, { hasNext: false })).toBeNull();
    expect(activeSkip(chapters, 1340)).toBeNull();
  });
  it('offers nothing outside the credits', () => {
    expect(activeSkip(chapters, 500, { hasNext: true })).toBeNull();
  });
});
