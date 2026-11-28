import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRoomStore, validateStoredRoom } from '../server/rooms/roomStore.js';

const ROOM = {
  roomId: 'a1b2c3d4e5f60718',
  token: '0123456789abcdef0123456789abcdef',
  items: [{ mediaId: 'abc123', title: 'Moonfall S01E03' }, { mediaId: 'def456', title: 'Moonfall S01E04' }],
  index: 1,
  positionSeconds: 321.5,
  createdAt: 1_700_000_000_000,
  locked: false,
  allowedKeys: [],
  bannedKeys: [],
};
const KEY_A = 'a'.repeat(32);
const KEY_B = 'b'.repeat(32);

describe('validateStoredRoom', () => {
  it('accepts a well-formed room', () => {
    expect(validateStoredRoom(ROOM)).toEqual(ROOM);
  });

  it('a room saved before the lock stays valid (neither locked, nor kicks)', () => {
    const { locked, allowedKeys, bannedKeys, ...old } = ROOM; // eslint-disable-line no-unused-vars
    expect(validateStoredRoom(old)).toEqual(ROOM);
  });

  it('takes back the lock and the well-formed browser keys', () => {
    const room = validateStoredRoom({ ...ROOM, locked: true, allowedKeys: [KEY_A], bannedKeys: [KEY_B] });
    expect(room).toMatchObject({ locked: true, allowedKeys: [KEY_A], bannedKeys: [KEY_B] });
  });

  it('drops malformed keys, does not build a lock from anything other than true', () => {
    const room = validateStoredRoom({
      ...ROOM, locked: 'oui', allowedKeys: [KEY_A, 'trop-court', 42, null, '../x', 'A'.repeat(32)], bannedKeys: 'not a list',
    });
    expect(room.locked).toBe(false);
    expect(room.allowedKeys).toEqual([KEY_A]);
    expect(room.bannedKeys).toEqual([]);
    expect(validateStoredRoom({ ...ROOM, locked: 1 }).locked).toBe(false);
  });

  it('bounds the number of remembered keys', () => {
    const many = Array.from({ length: 500 }, (_, i) => i.toString(16).padStart(32, '0'));
    expect(validateStoredRoom({ ...ROOM, bannedKeys: many }).bannedKeys).toHaveLength(200);
  });

  it('fixes an invalid index or position instead of rejecting the whole room', () => {
    expect(validateStoredRoom({ ...ROOM, index: 99 }).index).toBe(0);
    expect(validateStoredRoom({ ...ROOM, index: -1 }).index).toBe(0);
    expect(validateStoredRoom({ ...ROOM, positionSeconds: -5 }).positionSeconds).toBe(0);
    expect(validateStoredRoom({ ...ROOM, positionSeconds: 'x' }).positionSeconds).toBe(0);
  });

  it('rejects anything that could build a dangerous room', () => {
    const bad = [
      null, 'texte', 42, {},
      { ...ROOM, roomId: '../../etc/passwd' },
      { ...ROOM, roomId: 'ZZZZ' },
      { ...ROOM, token: 'court' },
      { ...ROOM, token: 'g'.repeat(32) },
      { ...ROOM, items: [] },
      { ...ROOM, items: 'not a list' },
      { ...ROOM, items: [{ mediaId: '../secret', title: 'x' }] },
      { ...ROOM, items: [{ mediaId: 'ok', title: 'x' }, null] },
      { ...ROOM, items: Array.from({ length: 201 }, (_, i) => ({ mediaId: `m${i}`, title: 't' })) },
    ];
    for (const entry of bad) expect(validateStoredRoom(entry)).toBeNull();
  });

  it('bounds the length of a title', () => {
    const room = validateStoredRoom({ ...ROOM, items: [{ mediaId: 'abc', title: 'x'.repeat(1000) }], index: 0 });
    expect(room.items[0].title).toHaveLength(200);
  });
});

describe('createRoomStore', () => {
  let dir;
  let file;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sofacrew-rooms-'));
    file = path.join(dir, 'data', 'rooms.json');
  });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  it('writes then reads the rooms back after a restart', async () => {
    const store = createRoomStore({ filePath: file, writeDelayMs: 1 });
    await store.flush(() => [ROOM]);
    const reloaded = await createRoomStore({ filePath: file }).load();
    expect(reloaded).toEqual([ROOM]);
    expect(await fs.stat(`${file}.tmp`).then(() => true, () => false)).toBe(false);
  });

  it('starts empty when the file does not exist', async () => {
    expect(await createRoomStore({ filePath: file }).load()).toEqual([]);
  });

  it('ignores invalid rooms without losing the valid ones', async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ version: 1, rooms: [ROOM, { roomId: '../x' }, { ...ROOM, roomId: 'ffffffffffffffff' }] }));
    const logs = [];
    const rooms = await createRoomStore({ filePath: file, log: (m) => logs.push(m) }).load();
    expect(rooms.map((r) => r.roomId)).toEqual([ROOM.roomId, 'ffffffffffffffff']);
    expect(logs.some((l) => l.includes('invalid'))).toBe(true);
  });

  it('keeps a copy of an unreadable file and starts empty', async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, '{ not json');
    const logs = [];
    expect(await createRoomStore({ filePath: file, log: (m) => logs.push(m) }).load()).toEqual([]);
    expect(await fs.readFile(`${file}.corrupt`, 'utf8')).toBe('{ not json');
  });

  it('several close requests make a single write, with the most recent state', async () => {
    const store = createRoomStore({ filePath: file, writeDelayMs: 20 });
    let current = [ROOM];
    store.requestSave(() => current);
    current = [{ ...ROOM, index: 0 }];
    store.requestSave(() => current);
    current = [{ ...ROOM, positionSeconds: 999 }];
    store.requestSave(() => current);
    await new Promise((r) => setTimeout(r, 120));
    await store.flush();
    const reloaded = await createRoomStore({ filePath: file }).load();
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0].positionSeconds).toBe(999);
  });

  it('never leaves a half-written file (the content is always complete JSON)', async () => {
    const store = createRoomStore({ filePath: file, writeDelayMs: 1 });
    for (let i = 0; i < 15; i += 1) {
      await store.flush(() => [{ ...ROOM, positionSeconds: i }]);
      JSON.parse(await fs.readFile(file, 'utf8'));
    }
  });
});
