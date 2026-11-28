import fs from 'node:fs/promises';
import path from 'node:path';

// Library memory: which episodes have been watched. A small JSON file
// (data/library.json, ignored by git), written atomically (temporary file then rename)
// so that a stop in the middle of a write never leaves a half-written file. The data
// are the host's choices (watched / unwatched), not cache: "Delete the cache" does not
// touch it.
//
// The "new" character is NOT stored: it is deduced from the file's drop date (see
// classify.js), so there is nothing to initialise or purge.

const FILE_VERSION = 1;

export function createLibraryState({ filePath, now = Date.now, log = () => {}, writeDelayMs = 300 }) {
  let watched = {}; // { [mediaId]: { at: ms, how: 'auto' | 'manual' } }
  let progress = {}; // { [mediaId]: { positionSeconds, at: ms } } : where to resume a started episode
  let timer = null;
  let writing = Promise.resolve();

  async function load() {
    let raw;
    try {
      raw = await fs.readFile(filePath, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.watched === 'object' && parsed.watched !== null) watched = parsed.watched;
      if (parsed && typeof parsed.progress === 'object' && parsed.progress !== null) {
        // Only valid positions are kept: a hand-edited file must not make a room start at an
        // absurd position.
        for (const [id, entry] of Object.entries(parsed.progress)) {
          if (Number.isFinite(entry?.positionSeconds) && entry.positionSeconds >= 0) progress[id] = { positionSeconds: entry.positionSeconds, at: Number(entry.at) || 0 };
        }
      }
    } catch (err) {
      // Unreadable file: we start from zero but keep the old one aside rather than overwrite
      // it on the next save.
      log(`[library] ${path.basename(filePath)} unreadable (${err.message}), copy kept as .corrupt`);
      await fs.copyFile(filePath, `${filePath}.corrupt`).catch(() => {});
    }
  }

  async function writeNow() {
    const tmp = `${filePath}.tmp`;
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(tmp, JSON.stringify({ version: FILE_VERSION, watched, progress }, null, 2));
    await fs.rename(tmp, filePath);
  }

  // Writes are grouped and queued: several close changes (e.g. "mark all watched") give a
  // single write, never two in parallel.
  function scheduleSave() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      writing = writing.then(writeNow).catch((err) => log(`[library] write failed: ${err.message}`));
    }, writeDelayMs);
    timer.unref?.();
  }

  async function flush() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
      writing = writing.then(writeNow).catch((err) => log(`[library] write failed: ${err.message}`));
    }
    await writing;
  }

  const isWatched = (mediaId) => Object.hasOwn(watched, mediaId);
  const watchedInfo = (mediaId) => (isWatched(mediaId) ? watched[mediaId] : null);

  // Returns the number of episodes whose state really changed.
  function setWatched(mediaIds, value, how = 'manual') {
    let changed = 0;
    for (const id of mediaIds) {
      if (value && !isWatched(id)) {
        watched[id] = { at: now(), how };
        changed += 1;
      } else if (!value && isWatched(id)) {
        delete watched[id];
        changed += 1;
      }
    }
    if (changed > 0) scheduleSave();
    return changed;
  }

  // Resume position of a started episode. Returns true if it changed (null or invalid
  // position: the entry is erased).
  function setProgress(mediaId, positionSeconds) {
    if (!Number.isFinite(positionSeconds) || positionSeconds < 0) {
      if (!Object.hasOwn(progress, mediaId)) return false;
      delete progress[mediaId];
      scheduleSave();
      return true;
    }
    const rounded = Math.floor(positionSeconds);
    if (progress[mediaId]?.positionSeconds === rounded) return false;
    progress[mediaId] = { positionSeconds: rounded, at: now() };
    scheduleSave();
    return true;
  }

  const getProgress = (mediaId) => (Object.hasOwn(progress, mediaId) ? progress[mediaId].positionSeconds : null);

  return {
    load, flush, isWatched, watchedInfo, setWatched, setProgress, getProgress,
    count: () => Object.keys(watched).length,
  };
}
