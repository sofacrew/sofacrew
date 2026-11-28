// Series posters, with no network access at all: a `posters/` folder filled by hand,
// one image per series (`Moonfall.jpg`: the series name, free case and punctuation,
// read like a release file name).
// An image is never served as it is on the disk: it is read, verified (JPEG, PNG or
// WebP magic bytes, bounded size) then copied into Sofacrew's cache, and it is that
// copy which is served. An invalid image is ignored, the error is logged without ever
// bubbling up.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { resolveWithin } from '../paths.js';
import { normalizeSeriesKey } from './episodeName.js';

export const MAX_POSTER_BYTES = 600 * 1024;
const MANUAL_NAME = /^(.+)\.(jpg|jpeg|png|webp)$/i;
const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

// Public identifier of a series in URLs: never the name itself.
export function posterHash(seriesKey) {
  return crypto.createHash('sha1').update(String(seriesKey)).digest('hex').slice(0, 16);
}

// The real type of an image from its first bytes (not its name, not a Content-Type
// announced by someone), or null.
export function sniffImage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

async function readValidImage(file) {
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size === 0 || stat.size > MAX_POSTER_BYTES) return null;
  const bytes = await fs.readFile(file);
  const type = sniffImage(bytes);
  return type ? { bytes, type, signature: `${stat.size}:${stat.mtimeMs}` } : null;
}

async function writeAtomic(file, bytes) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, bytes);
  await fs.rename(tmp, file);
}

// manualDir: `posters/` folder (may not exist); cacheDir: working copy in
// `<cacheDir>/_posters/`.
export function createPosterStore({ manualDir, cacheDir, onLog = () => {}, refreshMs = 30_000, now = Date.now } = {}) {
  const posterCache = path.join(cacheDir, '_posters');
  let bySeries = new Map(); // seriesKey -> { hash, file, contentType, color, title, source }
  let byHash = new Map();
  let refreshedAt = 0;
  let running = null;
  const copied = new Map(); // source file -> signature already copied

  async function collectManual() {
    const found = [];
    if (!manualDir) return found;
    let names;
    try { names = await fs.readdir(manualDir); } catch { return found; }
    for (const name of names) {
      const match = MANUAL_NAME.exec(name);
      if (!match) continue;
      const key = normalizeSeriesKey(match[1]);
      if (!key) continue;
      try { found.push({ keys: [key], file: resolveWithin(manualDir, name), color: null, title: match[1], source: 'folder' }); } catch { /* name refused */ }
    }
    return found;
  }

  async function rebuild() {
    const sources = await collectManual();
    const nextBySeries = new Map();
    const nextByHash = new Map();
    await fs.mkdir(posterCache, { recursive: true }).catch(() => {});
    for (const source of sources) {
      const keys = source.keys.filter((k) => !nextBySeries.has(k));
      if (keys.length === 0) continue;
      let image;
      try {
        image = await readValidImage(source.file);
      } catch (err) {
        if (err.code !== 'ENOENT') onLog(`[posters] ${path.basename(source.file)} ignored: ${err.message}`);
        continue;
      }
      if (!image) {
        onLog(`[posters] ${path.basename(source.file)} ignored: not a JPEG, PNG or WebP image under ${MAX_POSTER_BYTES / 1024} KB`);
        continue;
      }
      for (const key of keys) {
        const hash = posterHash(key);
        const file = path.join(posterCache, `${hash}.${EXTENSIONS[image.type]}`);
        const signature = `${source.file}|${image.signature}`;
        if (copied.get(file) !== signature) {
          try {
            await writeAtomic(file, image.bytes);
            copied.set(file, signature);
          } catch (err) {
            onLog(`[posters] copy failed (${err.message})`);
            continue;
          }
        }
        const entry = { hash, file, contentType: image.type, color: source.color, title: source.title, source: source.source, seriesKey: key };
        nextBySeries.set(key, entry);
        nextByHash.set(hash, entry);
      }
    }
    bySeries = nextBySeries;
    byHash = nextByHash;
  }

  // Re-reads the sources at most every `refreshMs`, never twice in parallel. Never
  // fails: an error is logged and the previous index stays in place.
  async function ensureFresh({ force = false } = {}) {
    if (!force && now() - refreshedAt < refreshMs) return;
    if (!running) {
      running = rebuild()
        .catch((err) => onLog(`[posters] read failed: ${err.message}`))
        .finally(() => { refreshedAt = now(); running = null; });
    }
    await running;
  }

  return {
    ensureFresh,
    hashFor: (seriesKey) => bySeries.get(seriesKey)?.hash ?? null,
    getByHash: (hash) => byHash.get(hash) ?? null,
    list: () => [...bySeries.values()].map(({ seriesKey, hash, source, color }) => ({ seriesKey, hash, source, color })),
  };
}
