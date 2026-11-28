import { describe, it, expect } from 'vitest';
import {
  planThumbnails,
  parseAspectRatio,
  buildThumbnailManifest,
  sheetFileName,
  THUMB_MAX_TILES,
} from '../server/transcode/thumbnailPlan.js';
import { highestShowinfoIndex } from '../server/transcode/ffmpegWrapper.js';

describe('parseAspectRatio', () => {
  it('reads N:M', () => {
    expect(parseAspectRatio('1:1')).toBe(1);
    expect(parseAspectRatio('32:27')).toBeCloseTo(32 / 27);
  });

  it('falls back on square pixels when the value is unreadable', () => {
    expect(parseAspectRatio('N/A')).toBe(1);
    expect(parseAspectRatio('0:1')).toBe(1);
    expect(parseAspectRatio(undefined)).toBe(1);
    expect(parseAspectRatio('abc')).toBe(1);
  });
});

describe('planThumbnails', () => {
  it('reproduces the measured real case: 23:45 in 1080p, 240x136 sheets', () => {
    const plan = planThumbnails({ durationSeconds: 1424.8, width: 1920, height: 1080 });
    expect(plan).toMatchObject({ interval: 5, tileWidth: 240, tileHeight: 136, columns: 10, rows: 10 });
  });

  it('gives a lower bound of the number of thumbnails, never an excess', () => {
    // 180.22 s / 5 s: ffmpeg produced 36 thumbnails (real measurement), not 37.
    expect(planThumbnails({ durationSeconds: 180.22, width: 1920, height: 1080 }).minCount).toBe(36);
    // 1424.8 s / 5 s: ffmpeg produced 285, the lower bound announces 284.
    expect(planThumbnails({ durationSeconds: 1424.8, width: 1920, height: 1080 }).minCount).toBe(284);
  });

  it("keeps a 5 s interval as long as it stays under the ceiling", () => {
    const plan = planThumbnails({ durationSeconds: 600 * 5, width: 1920, height: 1080 });
    expect(plan.interval).toBe(5);
    expect(plan.minCount).toBe(600);
  });

  it("widens the interval on a long film so as not to exceed the ceiling", () => {
    const plan = planThumbnails({ durationSeconds: 3 * 3600, width: 1920, height: 1080 });
    expect(plan.interval).toBe(Math.ceil(10800 / THUMB_MAX_TILES));
    expect(plan.minCount).toBeLessThanOrEqual(THUMB_MAX_TILES);
  });

  it('gives an even height whatever the ratio', () => {
    for (const [w, h] of [[1920, 1080], [1280, 720], [1440, 1080], [1920, 800], [720, 576], [1080, 1920]]) {
      expect(planThumbnails({ durationSeconds: 100, width: w, height: h }).tileHeight % 2).toBe(0);
    }
  });

  it("takes anamorphosis (SAR) into account: same proportions as in the player", () => {
    // 720x576 with a 16:15 SAR is displayed as 768x576 (4:3), not 5:4
    const plan = planThumbnails({ durationSeconds: 100, width: 720, height: 576, sampleAspectRatio: '16:15' });
    expect(plan.tileHeight).toBe(180); // 240 / (4/3)
  });

  it('produces no plan without a duration or without dimensions', () => {
    expect(planThumbnails({ durationSeconds: 0, width: 1920, height: 1080 })).toBeNull();
    expect(planThumbnails({ durationSeconds: NaN, width: 1920, height: 1080 })).toBeNull();
    expect(planThumbnails({ durationSeconds: 100, width: 0, height: 1080 })).toBeNull();
    expect(planThumbnails({ durationSeconds: 100, width: 1920, height: undefined })).toBeNull();
  });

  it('covers a video shorter than one interval with a thumbnail', () => {
    expect(planThumbnails({ durationSeconds: 2, width: 1920, height: 1080 }).minCount).toBe(1);
  });
});

describe('buildThumbnailManifest', () => {
  const plan = planThumbnails({ durationSeconds: 1424.8, width: 1920, height: 1080 });

  it('takes the number of thumbnails really produced and deduces the sheets from it', () => {
    const block = buildThumbnailManifest(plan, 285);
    expect(block.count).toBe(285);
    expect(block.sheets).toEqual(['thumbs/sheet_0.jpg', 'thumbs/sheet_1.jpg', 'thumbs/sheet_2.jpg']);
    expect(block.sheets[2]).toBe(`thumbs/${sheetFileName(2)}`);
  });

  it('opens one more sheet exactly at the 101st thumbnail', () => {
    expect(buildThumbnailManifest(plan, 100).sheets).toHaveLength(1);
    expect(buildThumbnailManifest(plan, 101).sheets).toHaveLength(2);
  });

  it('falls back on the plan\'s lower bound when the real count is unknown', () => {
    for (const unknown of [0, -1, undefined, NaN, 12.5]) {
      expect(buildThumbnailManifest(plan, unknown).count).toBe(plan.minCount);
    }
  });

  it('leaks no internal data of the plan', () => {
    expect(Object.keys(buildThumbnailManifest(plan, 285)).sort())
      .toEqual(['columns', 'count', 'interval', 'rows', 'sheets', 'tileHeight', 'tileWidth']);
  });
});

describe('highestShowinfoIndex', () => {
  const line = (n) => `[Parsed_showinfo_1 @ 000001a2b3c4d5e6] n:${String(n).padStart(4)} pts:${n * 5} pts_time:${n * 5}     duration: 1`;

  it("finds the last image number in the ffmpeg output", () => {
    const text = [line(0), line(1), line(35), 'frame=    1 fps=0.3 q=5.0 Lsize=N/A'].join('\n');
    expect(highestShowinfoIndex(text)).toBe(35);
  });

  it('returns -1 when the format is unknown or missing', () => {
    expect(highestShowinfoIndex('')).toBe(-1);
    expect(highestShowinfoIndex('frame=    1 fps=0.3 time=00:08:20.00')).toBe(-1);
    expect(highestShowinfoIndex('Parsed_showinfo_1 numero 3')).toBe(-1);
  });
});
