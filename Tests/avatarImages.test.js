import { describe, it, expect } from 'vitest';
import {
  jpegSize, validateAvatar, avatarId, AVATAR_MAX_BYTES, AVATAR_MIN_SIDE, AVATAR_MAX_SIDE, AVATAR_ID,
} from '../server/rooms/avatarImages.js';
import { makeJpeg } from './helpers/jpeg.js';

describe('jpegSize: dimensions read from the header, without decoding', () => {
  it('reads width and height', () => {
    expect(jpegSize(makeJpeg(96, 96))).toEqual({ width: 96, height: 96 });
    expect(jpegSize(makeJpeg(120, 80))).toEqual({ width: 120, height: 80 });
  });

  it('skips the earlier segments (JFIF, EXIF, tables) and accepts progressive JPEG', () => {
    expect(jpegSize(makeJpeg(64, 64, { before: [0xe1, 0xdb, 0xc4] }))).toEqual({ width: 64, height: 64 });
    expect(jpegSize(makeJpeg(64, 48, { sofMarker: 0xc2 }))).toEqual({ width: 48 + 16, height: 48 });
  });

  it('does not take a table marker (DHT) for the image description', () => {
    const bytes = makeJpeg(50, 60, { before: [0xc4] });
    expect(jpegSize(bytes)).toEqual({ width: 50, height: 60 });
  });

  it('refuses anything that is not a well-formed JPEG', () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
    const bad = [
      png, Buffer.alloc(0), Buffer.from([0xff, 0xd8]), Buffer.from('just text'), Buffer.from('<svg></svg>'),
      Buffer.from([0xff, 0xd8, 0x00, 0x01, 0x02, 0x03, 0x04]), // no marker after the start
      Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0]), // data before any description
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01, 0, 0, 0, 0]), // impossible segment length
      null, undefined, 'texte', 42,
    ];
    for (const b of bad) expect(jpegSize(b)).toBeNull();
  });

  it('a header cut short does not crash the reading', () => {
    const full = makeJpeg(96, 96);
    for (let cut = 0; cut < 30; cut += 1) expect(() => jpegSize(full.subarray(0, cut))).not.toThrow();
  });
});

describe('validateAvatar', () => {
  it('accepts a correct 96x96 JPEG and gives its identifier', () => {
    const verdict = validateAvatar(makeJpeg(96, 96, { payload: 3000 }));
    expect(verdict.ok).toBe(true);
    expect(verdict.id).toMatch(AVATAR_ID);
    expect(verdict).toMatchObject({ width: 96, height: 96 });
  });

  it('refuses what is not a JPEG (PNG, SVG, HTML, GIF)', () => {
    for (const bytes of [
      Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 1)]),
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      Buffer.from('<!doctype html><script>alert(1)</script>'),
      Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(200)]),
    ]) expect(validateAvatar(bytes)).toEqual({ ok: false, reason: 'JPEG expected' });
  });

  it('refuses an image that is too big, without reading it', () => {
    expect(validateAvatar(makeJpeg(96, 96, { payload: AVATAR_MAX_BYTES + 100 }))).toEqual({ ok: false, reason: 'image too big' });
    expect(validateAvatar(makeJpeg(96, 96, { payload: AVATAR_MAX_BYTES - 200 })).ok).toBe(true); // just under the limit
  });

  it('refuses out-of-range dimensions (too small, or huge for a badge)', () => {
    expect(validateAvatar(makeJpeg(AVATAR_MIN_SIDE - 1, 96)).reason).toBe('image dimensions refused');
    expect(validateAvatar(makeJpeg(96, AVATAR_MIN_SIDE - 1)).reason).toBe('image dimensions refused');
    expect(validateAvatar(makeJpeg(AVATAR_MAX_SIDE + 1, 96)).reason).toBe('image dimensions refused');
    expect(validateAvatar(makeJpeg(4000, 4000)).reason).toBe('image dimensions refused');
    expect(validateAvatar(makeJpeg(AVATAR_MIN_SIDE, AVATAR_MAX_SIDE)).ok).toBe(true);
  });

  it('refuses a truncated JPEG (no end marker)', () => {
    const bytes = makeJpeg(96, 96, { payload: 500 });
    expect(validateAvatar(bytes.subarray(0, bytes.length - 2)).reason).toBe('incomplete JPEG');
  });

  it('refuses empty, missing or of another type', () => {
    for (const v of [Buffer.alloc(0), null, undefined, 'texte', 42, {}, []]) expect(validateAvatar(v).ok).toBe(false);
  });
});

describe('avatarId', () => {
  it('stable fingerprint of the content: same image, same identifier', () => {
    const a = makeJpeg(96, 96, { payload: 400 });
    const b = Buffer.from(a);
    expect(avatarId(a)).toBe(avatarId(b));
    expect(avatarId(a)).toMatch(AVATAR_ID);
    expect(avatarId(a)).not.toBe(avatarId(makeJpeg(96, 96, { payload: 401 })));
  });
});
