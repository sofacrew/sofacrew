// Profile images ("your own image") sent by viewers. The browser shrinks the chosen
// image to a 96x96 JPEG before sending it; the server NEVER trusts that shrinking: it
// re-checks everything it receives. Pure logic: a byte buffer goes in, a verdict comes
// out. Nothing is ever written to disk (see roomManager: images stay in memory, for the
// life of the room).
import crypto from 'node:crypto';

export const AVATAR_MAX_BYTES = 24 * 1024;
export const AVATAR_MIN_SIDE = 16;
export const AVATAR_MAX_SIDE = 192;
export const AVATAR_ID = /^[0-9a-f]{16}$/;

// Identifier of an image: fingerprint of its content. Two uploads of the same image make
// a single entry, and the identifier reveals nothing about its author.
export function avatarId(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16);
}

// Dimensions read from the JPEG header (SOFn marker), without decoding the image.
// Returns { width, height } or null if it is not a well-formed JPEG.
export function jpegSize(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 4) return null;
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let pos = 2;
  while (pos + 4 <= bytes.length) {
    if (bytes[pos] !== 0xff) return null;
    while (bytes[pos + 1] === 0xff && pos + 2 < bytes.length) pos += 1; // padding bytes
    const marker = bytes[pos + 1];
    // SOF0 to SOF15, except DHT (c4), JPG (c8) and DAC (cc) which do not describe the image.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (pos + 9 > bytes.length) return null;
      return { height: bytes.readUInt16BE(pos + 5), width: bytes.readUInt16BE(pos + 7) };
    }
    if (marker === 0xd9 || marker === 0xda) return null; // end or data before any description
    const length = bytes.readUInt16BE(pos + 2);
    if (length < 2) return null;
    pos += 2 + length;
  }
  return null;
}

// Full verdict. Reasons: short texts of ours, never content coming from the client.
export function validateAvatar(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) return { ok: false, reason: 'empty or missing image' };
  if (bytes.length > AVATAR_MAX_BYTES) return { ok: false, reason: 'image too big' };
  const size = jpegSize(bytes);
  if (!size) return { ok: false, reason: 'JPEG expected' };
  if (bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) return { ok: false, reason: 'incomplete JPEG' };
  const { width, height } = size;
  if (width < AVATAR_MIN_SIDE || height < AVATAR_MIN_SIDE || width > AVATAR_MAX_SIDE || height > AVATAR_MAX_SIDE) {
    return { ok: false, reason: 'image dimensions refused' };
  }
  return { ok: true, id: avatarId(bytes), width, height };
}
