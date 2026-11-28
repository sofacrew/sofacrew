import { describe, it, expect } from 'vitest';
import {
  ratioFromPointer,
  timeAtRatio,
  bubbleLeft,
  thumbnailTile,
  thumbnailScale,
} from '../client/js/scrubMath.js';

const rect = { left: 100, width: 800 };

describe('ratioFromPointer', () => {
  it('gives the fraction travelled along the bar', () => {
    expect(ratioFromPointer(100, rect)).toBe(0);
    expect(ratioFromPointer(500, rect)).toBe(0.5);
    expect(ratioFromPointer(900, rect)).toBe(1);
  });

  it('clamps to 0..1 when the pointer leaves the bar (drag)', () => {
    expect(ratioFromPointer(-50, rect)).toBe(0);
    expect(ratioFromPointer(5000, rect)).toBe(1);
  });

  it('does not crash on a bar without width', () => {
    expect(ratioFromPointer(10, { left: 0, width: 0 })).toBe(0);
    expect(ratioFromPointer(10, null)).toBe(0);
  });
});

describe('timeAtRatio', () => {
  it("finds the example: bar hovered at 4:25 out of 23:45", () => {
    const duration = 23 * 60 + 45;
    const ratio = (4 * 60 + 25) / duration;
    expect(timeAtRatio(ratio, duration)).toBeCloseTo(265, 5);
  });

  it('never exceeds the duration and stays at 0 without a known duration', () => {
    expect(timeAtRatio(2, 100)).toBe(100);
    expect(timeAtRatio(-1, 100)).toBe(0);
    expect(timeAtRatio(0.5, NaN)).toBe(0);
    expect(timeAtRatio(0.5, 0)).toBe(0);
    expect(timeAtRatio(0.5, Infinity)).toBe(0);
  });
});

describe('bubbleLeft', () => {
  it('centres the bubble on the pointer in the middle of the bar', () => {
    expect(bubbleLeft(400, 100, 800)).toBe(350);
  });

  it('sticks the bubble to the edges without overflowing the bar', () => {
    expect(bubbleLeft(10, 100, 800)).toBe(0);
    expect(bubbleLeft(795, 100, 800)).toBe(700);
  });

  it('stays at 0 when the bubble is wider than the bar', () => {
    expect(bubbleLeft(50, 400, 300)).toBe(0);
  });
});

describe('thumbnailTile', () => {
  // Real case: 285 thumbnails, 1 every 5 s, sheets of 10 x 10
  const thumbs = { interval: 5, columns: 10, rows: 10, count: 285 };

  it('finds the thumbnail of the first sheet', () => {
    expect(thumbnailTile(0, thumbs)).toEqual({ sheet: 0, column: 0, row: 0 });
    expect(thumbnailTile(4.9, thumbs)).toEqual({ sheet: 0, column: 0, row: 0 });
    expect(thumbnailTile(5, thumbs)).toEqual({ sheet: 0, column: 1, row: 0 });
    expect(thumbnailTile(55, thumbs)).toEqual({ sheet: 0, column: 1, row: 1 });
  });

  it('changes sheet every 100 thumbnails', () => {
    expect(thumbnailTile(495, thumbs)).toEqual({ sheet: 0, column: 9, row: 9 });
    expect(thumbnailTile(500, thumbs)).toEqual({ sheet: 1, column: 0, row: 0 });
    expect(thumbnailTile(1000, thumbs)).toEqual({ sheet: 2, column: 0, row: 0 });
  });

  it('clamps to the last real thumbnail, never an empty cell of the sheet', () => {
    // index 284 = sheet 2, row 8, column 4
    expect(thumbnailTile(1424, thumbs)).toEqual({ sheet: 2, column: 4, row: 8 });
    expect(thumbnailTile(99999, thumbs)).toEqual({ sheet: 2, column: 4, row: 8 });
  });

  it('also clamps from below', () => {
    expect(thumbnailTile(-10, thumbs)).toEqual({ sheet: 0, column: 0, row: 0 });
  });
});

describe('thumbnailScale', () => {
  it('keeps the native size on a wide bar', () => {
    expect(thumbnailScale(1300, 240)).toBe(1);
  });

  it('shrinks on a small screen without going below half', () => {
    expect(thumbnailScale(330, 240)).toBe(0.5);
    expect(thumbnailScale(540, 240)).toBeCloseTo(0.75);
  });

  it('falls back on 1 without a usable measurement', () => {
    expect(thumbnailScale(0, 240)).toBe(1);
    expect(thumbnailScale(500, 0)).toBe(1);
  });
});
