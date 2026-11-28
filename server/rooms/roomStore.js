import fs from 'node:fs/promises';
import path from 'node:path';

import { MAX_PLAYLIST_LENGTH, MAX_ACCESS_KEYS } from './roomManager.js';
import { isViewerKey } from '../../client/js/viewerKey.js';

// Saving rooms to disk (data/rooms.json, ignored by git): a server restart (update,
// window closed, power cut) no longer kills the links already shared. Same atomic write
// as libraryState.js (temporary file then rename).
//
// The file contains the invitation tokens IN CLEAR: it is the same level of secret as
// config/config.json (outside the repository, never logged).

const FILE_VERSION = 1;
const ROOM_ID = /^[a-f0-9]{16}$/;
const TOKEN = /^[a-f0-9]{16,64}$/;
const MEDIA_ID = /^[A-Za-z0-9_-]{1,64}$/;

// Strict check of what is read back: a damaged or hand-edited file must never produce
// an invalid room. Returns the cleaned room, or null.
export function validateStoredRoom(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.roomId !== 'string' || !ROOM_ID.test(raw.roomId)) return null;
  if (typeof raw.token !== 'string' || !TOKEN.test(raw.token)) return null;
  if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > MAX_PLAYLIST_LENGTH) return null;
  const items = [];
  for (const item of raw.items) {
    if (!item || typeof item.mediaId !== 'string' || !MEDIA_ID.test(item.mediaId)) return null;
    items.push({ mediaId: item.mediaId, title: typeof item.title === 'string' ? item.title.slice(0, 200) : item.mediaId });
  }
  const index = Number.isInteger(raw.index) && raw.index >= 0 && raw.index < items.length ? raw.index : 0;
  const positionSeconds = Number.isFinite(raw.positionSeconds) && raw.positionSeconds >= 0 ? raw.positionSeconds : 0;
  const createdAt = Number.isFinite(raw.createdAt) && raw.createdAt > 0 ? raw.createdAt : Date.now();
  // Lock and kicks: only well-formed browser keys are taken back (a hand-edited file
  // produces neither an absurd lock nor an endless list).
  const keys = (value) => (Array.isArray(value) ? value.filter(isViewerKey).slice(0, MAX_ACCESS_KEYS) : []);
  return {
    roomId: raw.roomId, token: raw.token, items, index, positionSeconds, createdAt,
    locked: raw.locked === true, allowedKeys: keys(raw.allowedKeys), bannedKeys: keys(raw.bannedKeys),
  };
}

export function createRoomStore({ filePath, log = () => {}, writeDelayMs = 1000 }) {
  let timer = null;
  let writing = Promise.resolve();
  let latestGetter = null;

  async function load() {
    let raw;
    try {
      raw = await fs.readFile(filePath, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      log(`[rooms] ${path.basename(filePath)} unreadable (${err.message}), copy kept as .corrupt`);
      await fs.copyFile(filePath, `${filePath}.corrupt`).catch(() => {});
      return [];
    }
    const rooms = [];
    for (const entry of Array.isArray(parsed?.rooms) ? parsed.rooms : []) {
      const room = validateStoredRoom(entry);
      if (room) rooms.push(room);
      else log('[rooms] a saved room is invalid, ignored');
    }
    return rooms;
  }

  async function writeRooms(rooms) {
    const tmp = `${filePath}.tmp`;
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(tmp, JSON.stringify({ version: FILE_VERSION, rooms }, null, 2));
    await fs.rename(tmp, filePath);
  }

  // Writes are queued: never two in parallel on the same file.
  const queueWrite = (rooms) => {
    writing = writing.then(() => writeRooms(rooms)).catch((err) => log(`[rooms] save failed: ${err.message}`));
  };

  // getRooms is called at write time, not at request time: the save reflects the latest
  // state, even after several close changes (a single file written, not one per change).
  function requestSave(getRooms) {
    latestGetter = getRooms;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (latestGetter) queueWrite(latestGetter());
    }, writeDelayMs);
    timer.unref?.();
  }

  // Writes immediately and waits for the end (clean server shutdown, tests).
  async function flush(getRooms) {
    clearTimeout(timer);
    timer = null;
    const getter = getRooms || latestGetter;
    if (getter) queueWrite(getter());
    await writing;
  }

  return { load, requestSave, flush };
}
