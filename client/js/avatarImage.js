// "Your own image": the chosen file is shrunk IN the browser (centered square of
// 96 px, JPEG of 20 KB at most) before being sent to the room. The server
// re-checks everything (rooms/avatarImages.js): this shrinking is a courtesy to the
// network, never a security guarantee.
// The pure functions (crop computation, checks) are tested; the shrinking itself
// (canvas) only runs in a browser.

import { t } from './i18n.js';

export const AVATAR_SIZE = 96;
export const AVATAR_MAX_BYTES = 20 * 1024; // under the server limit (24 KB)
export const MAX_SOURCE_BYTES = 15 * 1024 * 1024;
export const JPEG_QUALITIES = [0.86, 0.78, 0.7, 0.62, 0.54, 0.46, 0.38];
export const AVATAR_STORAGE_KEY = 'sofacrew:avatar';

// Centered square in a width x height image: { sx, sy, side }, or null if the
// dimensions make no sense.
export function squareCrop(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return null;
  const side = Math.floor(Math.min(width, height));
  return { sx: Math.floor((width - side) / 2), sy: Math.floor((height - side) / 2), side };
}

// Check of the chosen file, before any decoding. Returns { ok } or
// { ok: false, reason } (a sentence ready to display).
export function checkSourceFile(file) {
  if (!file || typeof file.size !== 'number') return { ok: false, reason: t('avatar.noFile') };
  const type = String(file.type || '').toLowerCase();
  if (type === 'image/svg+xml') return { ok: false, reason: t('avatar.noSvg') };
  if (!type.startsWith('image/')) return { ok: false, reason: t('avatar.notImage') };
  if (file.size === 0) return { ok: false, reason: t('avatar.empty') };
  if (file.size > MAX_SOURCE_BYTES) return { ok: false, reason: t('avatar.tooBig') };
  return { ok: true };
}

// An image read back from the browser storage is only accepted if it has the
// expected shape: a base64 JPEG of reasonable size, nothing else.
const STORED = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;
export function isStoredAvatar(value) {
  return typeof value === 'string' && value.length <= 40_000 && STORED.test(value);
}

export function dataUrlToBlob(dataUrl) {
  const [, base64] = String(dataUrl).split(',');
  const binary = atob(base64 || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: 'image/jpeg' });
}

const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

// Shrinks the file: { blob, dataUrl }. Throws if the browser cannot read it
// (unknown format, damaged file) or if the image is still too heavy.
export async function processImageFile(file) {
  const bitmap = await createImageBitmap(file); // applies the EXIF orientation; rejects what it cannot decode
  try {
    const crop = squareCrop(bitmap.width, bitmap.height);
    if (!crop) throw new Error('image illisible');
    const canvas = document.createElement('canvas');
    canvas.width = AVATAR_SIZE;
    canvas.height = AVATAR_SIZE;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#111318'; // a transparent PNG becomes a JPEG: the background is the disc's colour
    ctx.fillRect(0, 0, AVATAR_SIZE, AVATAR_SIZE);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, crop.sx, crop.sy, crop.side, crop.side, 0, 0, AVATAR_SIZE, AVATAR_SIZE);
    for (const quality of JPEG_QUALITIES) {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size <= AVATAR_MAX_BYTES) return { blob, dataUrl: await blobToDataUrl(blob) };
    }
    throw new Error('image trop complexe');
  } finally {
    bitmap.close?.();
  }
}
