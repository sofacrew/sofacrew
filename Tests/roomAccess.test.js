import { describe, it, expect, afterEach } from 'vitest';
import { createRoomManager, MAX_ACCESS_KEYS } from '../server/rooms/roomManager.js';
import { isViewerKey, loadViewerKey, VIEWER_KEY_STORAGE } from '../client/js/viewerKey.js';

const KEY_A = 'a'.repeat(32);
const KEY_B = 'b'.repeat(32);
const KEY_C = 'c'.repeat(32);

const managers = [];
function setup(onChange = () => {}) {
  const manager = createRoomManager({ onChange });
  managers.push(manager);
  return { manager, room: manager.createRoom('media-test') };
}
// Fake viewer: what the WebSocket handler puts on a connection.
function fakeClient(manager, roomId, { viewerId, viewerKey, viewerName = 'Sam' } = {}) {
  const sent = [];
  const client = {
    viewerId, viewerKey, viewerName, readyState: 1, OPEN: 1, closed: null,
    send(data) { sent.push(JSON.parse(data)); },
    close(code, reason) { this.closed = { code, reason }; },
    sent,
  };
  manager.addClient(roomId, client);
  return client;
}

afterEach(() => { managers.length = 0; });

describe('viewerKey', () => {
  it('a valid key: 32 lowercase hexadecimals, nothing else', () => {
    expect(isViewerKey(KEY_A)).toBe(true);
    for (const v of ['', 'a'.repeat(31), 'a'.repeat(33), 'A'.repeat(32), 'g'.repeat(32), `${'a'.repeat(31)}\n`, null, undefined, 42, {}, ['a'.repeat(32)]]) {
      expect(isViewerKey(v)).toBe(false);
    }
  });

  it('draws a key, remembers it, then reads it back', () => {
    const data = new Map();
    const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
    const first = loadViewerKey(storage, () => KEY_A);
    expect(first).toBe(KEY_A);
    expect(data.get(VIEWER_KEY_STORAGE)).toBe(KEY_A);
    expect(loadViewerKey(storage, () => KEY_B)).toBe(KEY_A); // read back, not drawn again
  });

  it('replaces a damaged stored value, and survives unavailable storage', () => {
    const data = new Map([[VIEWER_KEY_STORAGE, '<script>']]);
    const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
    expect(loadViewerKey(storage, () => KEY_B)).toBe(KEY_B);
    const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
    expect(loadViewerKey(broken, () => KEY_C)).toBe(KEY_C);
  });
});

describe('roomManager: admission', () => {
  it('an open room accepts everyone, with or without a key', () => {
    const { manager, room } = setup();
    expect(manager.admission(room.roomId, KEY_A)).toEqual({ ok: true });
    expect(manager.admission(room.roomId, null)).toEqual({ ok: true });
  });

  it('locking keeps the viewers present: only they come back', () => {
    const { manager, room } = setup();
    fakeClient(manager, room.roomId, { viewerId: 1, viewerKey: KEY_A });
    expect(manager.setLocked(room.roomId, true)).toBe(true);
    expect(manager.admission(room.roomId, KEY_A)).toEqual({ ok: true }); // a wifi drop does not close the door
    expect(manager.admission(room.roomId, KEY_B)).toEqual({ ok: false, reason: 'locked' });
    expect(manager.admission(room.roomId, null)).toEqual({ ok: false, reason: 'locked' });
  });

  it('reopening forgets the list of those present', () => {
    const { manager, room } = setup();
    fakeClient(manager, room.roomId, { viewerId: 1, viewerKey: KEY_A });
    manager.setLocked(room.roomId, true);
    manager.setLocked(room.roomId, false);
    expect(manager.admission(room.roomId, KEY_B).ok).toBe(true);
    manager.setLocked(room.roomId, true); // locked again with nobody in: nobody comes back any more
    expect(manager.admission(room.roomId, KEY_A).ok).toBe(true); // A is still connected, so remembered again
  });

  it('an unknown room is refused', () => {
    const { manager } = setup();
    expect(manager.admission('unknown', KEY_A)).toEqual({ ok: false, reason: 'unknown room' });
    expect(manager.setLocked('unknown', true)).toBeNull();
  });

  it('locking twice does nothing more (no duplicate in the log)', () => {
    const { manager, room } = setup();
    manager.setLocked(room.roomId, true);
    manager.setLocked(room.roomId, true);
    const kinds = manager.getEventHistory(room.roomId).map((e) => e.kind);
    expect(kinds).toEqual(['lock']);
  });

  it('the lock and its lifting are announced in the log', () => {
    const { manager, room } = setup();
    manager.setLocked(room.roomId, true);
    manager.setLocked(room.roomId, false);
    expect(manager.getEventHistory(room.roomId).map((e) => e.kind)).toEqual(['lock', 'unlock']);
  });

  it('the media files follow the same rule', () => {
    const { manager, room } = setup();
    fakeClient(manager, room.roomId, { viewerId: 1, viewerKey: KEY_A });
    expect(manager.roomAllowsMedia(room.token, 'media-test', KEY_B)).toBe(true); // open
    manager.setLocked(room.roomId, true);
    expect(manager.roomAllowsMedia(room.token, 'media-test', KEY_A)).toBe(true);
    expect(manager.roomAllowsMedia(room.token, 'media-test', KEY_B)).toBe(false); // the token alone is no longer enough
    expect(manager.roomAllowsMedia(room.token, 'media-test')).toBe(false);
    expect(manager.roomAllowsMedia(room.token, 'autre-media', KEY_A)).toBe(false); // and never another media
  });
});

describe('roomManager: kick', () => {
  it('cuts the viewer, bans their key, and the room stays open to the others', () => {
    const { manager, room } = setup();
    const sam = fakeClient(manager, room.roomId, { viewerId: 7, viewerKey: KEY_A, viewerName: 'Sam' });
    fakeClient(manager, room.roomId, { viewerId: 8, viewerKey: KEY_B, viewerName: 'Lou' });
    const result = manager.kickViewer(room.roomId, 7);
    expect(result).toEqual({ ok: true, name: 'Sam' });
    expect(sam.closed).toEqual({ code: 4401, reason: 'kicked' });
    expect(sam.sent.some((m) => m.type === 'kicked')).toBe(true);
    expect(manager.admission(room.roomId, KEY_A)).toEqual({ ok: false, reason: 'kicked' });
    expect(manager.admission(room.roomId, KEY_B).ok).toBe(true);
    expect(manager.getEventHistory(room.roomId).some((e) => e.kind === 'kick' && e.name === 'Sam')).toBe(true);
  });

  it('a kicked viewer stays kicked, even when the room is locked then reopened', () => {
    const { manager, room } = setup();
    fakeClient(manager, room.roomId, { viewerId: 7, viewerKey: KEY_A });
    manager.setLocked(room.roomId, true); // A is remembered
    manager.kickViewer(room.roomId, 7); // ... then kicked: the key leaves the list of those present
    expect(manager.admission(room.roomId, KEY_A)).toEqual({ ok: false, reason: 'kicked' });
    manager.setLocked(room.roomId, false);
    expect(manager.admission(room.roomId, KEY_A)).toEqual({ ok: false, reason: 'kicked' });
  });

  it('can only target a viewer of THIS room, with an integer identifier', () => {
    const { manager, room } = setup();
    const other = manager.createRoom('media-autre');
    fakeClient(manager, other.roomId, { viewerId: 9, viewerKey: KEY_C });
    for (const id of [9, 999, '9', 9.5, null, undefined, NaN, {}, [9]]) {
      expect(manager.kickViewer(room.roomId, id).ok).toBe(false);
    }
    expect(manager.kickViewer('unknown', 9)).toEqual({ ok: false, reason: 'unknown room' });
    expect(manager.admission(other.roomId, KEY_C).ok).toBe(true); // the other room was not touched
  });

  it('a browser without a key (old page) is only disconnected', () => {
    const { manager, room } = setup();
    const old = fakeClient(manager, room.roomId, { viewerId: 3, viewerKey: null });
    expect(manager.kickViewer(room.roomId, 3).ok).toBe(true);
    expect(old.closed.code).toBe(4401);
    expect(manager.admission(room.roomId, null).ok).toBe(true);
  });

  it('an already closed connection does not make the kick crash', () => {
    const { manager, room } = setup();
    const client = fakeClient(manager, room.roomId, { viewerId: 5, viewerKey: KEY_A });
    client.send = () => { throw new Error('socket closed'); };
    expect(() => manager.kickViewer(room.roomId, 5)).not.toThrow();
    expect(manager.admission(room.roomId, KEY_A).reason).toBe('kicked');
  });

  it('the list of remembered keys is bounded', () => {
    const { manager, room } = setup();
    for (let i = 0; i < MAX_ACCESS_KEYS + 20; i += 1) {
      const key = i.toString(16).padStart(32, '0');
      fakeClient(manager, room.roomId, { viewerId: 1000 + i, viewerKey: key });
      manager.kickViewer(room.roomId, 1000 + i);
    }
    const saved = manager.snapshotAll()[0].bannedKeys;
    expect(saved).toHaveLength(MAX_ACCESS_KEYS);
    expect(saved).not.toContain('0'.repeat(32)); // the oldest ones go
  });
});

describe('roomManager: list for the console and saving', () => {
  it('listRooms gives who is here, the lock state and the number of kicked', () => {
    const { manager, room } = setup();
    fakeClient(manager, room.roomId, { viewerId: 11, viewerKey: KEY_A, viewerName: 'Sam' });
    manager.setLocked(room.roomId, true);
    const [info] = manager.listRooms();
    expect(info.locked).toBe(true);
    expect(info.bannedCount).toBe(0);
    expect(info.viewerList).toEqual([expect.objectContaining({ viewerId: 11, name: 'Sam', icon: null })]);
    expect(info.viewerList[0].color).toMatch(/^[a-z]+$/);
  });

  it('the lock and the keys are in what is saved, and come back on restoration', () => {
    const { manager, room } = setup();
    fakeClient(manager, room.roomId, { viewerId: 1, viewerKey: KEY_A });
    fakeClient(manager, room.roomId, { viewerId: 2, viewerKey: KEY_B });
    manager.setLocked(room.roomId, true);
    manager.kickViewer(room.roomId, 2);
    const [saved] = manager.snapshotAll();
    expect(saved).toMatchObject({ locked: true, allowedKeys: [KEY_A], bannedKeys: [KEY_B] });

    const restored = createRoomManager({});
    managers.push(restored);
    restored.createRoom(saved.items, { ...saved, restored: true });
    expect(restored.admission(saved.roomId, KEY_A).ok).toBe(true);
    expect(restored.admission(saved.roomId, KEY_B)).toEqual({ ok: false, reason: 'kicked' });
    expect(restored.admission(saved.roomId, KEY_C)).toEqual({ ok: false, reason: 'locked' });
  });

  it('every change triggers the save', () => {
    let saves = 0;
    const { manager, room } = setup(() => { saves += 1; });
    const before = saves;
    fakeClient(manager, room.roomId, { viewerId: 1, viewerKey: KEY_A });
    manager.setLocked(room.roomId, true);
    manager.kickViewer(room.roomId, 1);
    expect(saves - before).toBeGreaterThanOrEqual(2);
  });
});
