import { describe, it, expect } from 'vitest';
import {
  squareCrop, checkSourceFile, isStoredAvatar, dataUrlToBlob,
  AVATAR_SIZE, AVATAR_MAX_BYTES, MAX_SOURCE_BYTES, JPEG_QUALITIES,
} from '../client/js/avatarImage.js';
import { AVATAR_MAX_BYTES as SERVER_MAX_BYTES } from '../server/rooms/avatarImages.js';

describe('squareCrop: the centred square', () => {
  it('landscape image: we keep the centre', () => {
    expect(squareCrop(1920, 1080)).toEqual({ sx: 420, sy: 0, side: 1080 });
  });

  it('portrait image: we keep the centre', () => {
    expect(squareCrop(600, 1000)).toEqual({ sx: 0, sy: 200, side: 600 });
  });

  it('image already square', () => {
    expect(squareCrop(512, 512)).toEqual({ sx: 0, sy: 0, side: 512 });
  });

  it('odd dimensions: integers, never outside the image', () => {
    const { sx, sy, side } = squareCrop(101, 50);
    expect([sx, sy, side]).toEqual([25, 0, 50]);
    for (const [w, h] of [[7, 3], [1, 1], [999, 1], [1, 999], [333, 777]]) {
      const c = squareCrop(w, h);
      expect(Number.isInteger(c.sx) && Number.isInteger(c.sy) && Number.isInteger(c.side)).toBe(true);
      expect(c.sx).toBeGreaterThanOrEqual(0);
      expect(c.sy).toBeGreaterThanOrEqual(0);
      expect(c.sx + c.side).toBeLessThanOrEqual(w);
      expect(c.sy + c.side).toBeLessThanOrEqual(h);
    }
  });

  it('absurd dimensions: null', () => {
    for (const [w, h] of [[0, 10], [10, 0], [-5, 10], [NaN, 10], [10, Infinity], [undefined, 3], ['a', 'b']]) {
      expect(squareCrop(w, h)).toBeNull();
    }
  });
});

describe('checkSourceFile', () => {
  const file = (type, size) => ({ type, size });

  it('accepts an ordinary image', () => {
    for (const type of ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'IMAGE/PNG']) {
      expect(checkSourceFile(file(type, 200_000)).ok).toBe(true);
    }
  });

  it('refuses SVG (an SVG can carry script)', () => {
    expect(checkSourceFile(file('image/svg+xml', 1000))).toMatchObject({ ok: false });
    expect(checkSourceFile(file('IMAGE/SVG+XML', 1000)).ok).toBe(false);
  });

  it('refuses what is not an image', () => {
    for (const type of ['text/html', 'application/pdf', 'video/mp4', '', undefined]) {
      expect(checkSourceFile(file(type, 1000)).ok).toBe(false);
    }
  });

  it('refuses an empty or huge file', () => {
    expect(checkSourceFile(file('image/png', 0)).ok).toBe(false);
    expect(checkSourceFile(file('image/png', MAX_SOURCE_BYTES + 1)).ok).toBe(false);
    expect(checkSourceFile(file('image/png', MAX_SOURCE_BYTES)).ok).toBe(true);
  });

  it('refuses a missing file, with a displayable sentence', () => {
    for (const v of [null, undefined, {}, 'texte', 42]) {
      const verdict = checkSourceFile(v);
      expect(verdict.ok).toBe(false);
      expect(verdict.reason).toMatch(/\S/);
    }
  });
});

describe('isStoredAvatar: what is read back from the browser storage', () => {
  it('accepts a base64 JPEG of reasonable size', () => {
    expect(isStoredAvatar('data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==')).toBe(true);
  });

  it('refuses any other type, text, HTML, a URL', () => {
    for (const v of [
      'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,iVBORw0KGgo=', 'data:text/html;base64,PHNjcmlwdD4=',
      'https://exemple.test/a.jpg', 'javascript:alert(1)', 'data:image/jpeg;base64,', 'data:image/jpeg;base64,<script>',
      'data:image/jpeg;base64,AAAA"onerror="alert(1)', '', null, undefined, 42, {},
    ]) expect(isStoredAvatar(v)).toBe(false);
  });

  it('refuses oversized content', () => {
    expect(isStoredAvatar(`data:image/jpeg;base64,${'A'.repeat(41_000)}`)).toBe(false);
  });
});

describe('dataUrlToBlob', () => {
  it('gives back the same bytes, typed as JPEG', async () => {
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
    const blob = dataUrlToBlob(`data:image/jpeg;base64,${bytes.toString('base64')}`);
    expect(blob.type).toBe('image/jpeg');
    expect(Buffer.from(await blob.arrayBuffer()).equals(bytes)).toBe(true);
  });
});

describe('constants', () => {
  it('the page aims under the server limit, and the badge size', () => {
    expect(AVATAR_MAX_BYTES).toBeLessThan(SERVER_MAX_BYTES);
    expect(AVATAR_SIZE).toBe(96);
    expect(JPEG_QUALITIES).toEqual([...JPEG_QUALITIES].sort((a, b) => b - a)); // from best to weakest
  });
});
