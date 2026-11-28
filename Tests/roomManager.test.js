import { describe, it, expect, afterEach } from 'vitest';
import { createRoomManager, MAX_PLAYLIST_LENGTH } from '../server/rooms/roomManager.js';

// Fake WebSocket client: keeps what is sent to it.
function fakeClient(name = null) {
  const sent = [];
  return { readyState: 1, OPEN: 1, viewerName: name, sent, send: (p) => sent.push(JSON.parse(p)), close() { this.readyState = 3; } };
}
const types = (client) => client.sent.map((m) => m.type);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const EPISODES = [
  { mediaId: 'ep1', title: 'Moonfall S01E03' },
  { mediaId: 'ep2', title: 'Moonfall S01E04' },
  { mediaId: 'ep3', title: 'Moonfall S01E05' },
];

const managers = [];
function newManager(options = {}) {
  const calls = { change: 0, left: [] };
  const manager = createRoomManager({
    countdownMs: 40,
    onChange: () => { calls.change += 1; },
    onMediaLeft: (info) => calls.left.push(info),
    ...options,
  });
  managers.push(manager);
  return { manager, calls };
}
afterEach(() => { managers.splice(0).forEach((m) => m.listRooms().forEach((r) => m.closeRoom(r.roomId))); });

describe('roomManager: creation and episodes', () => {
  it('a room on a single media stays possible (string or list)', () => {
    const { manager } = newManager();
    const a = manager.createRoom('seul');
    const b = manager.createRoom([{ mediaId: 'x', title: 'X' }]);
    expect(a.items).toEqual([{ mediaId: 'seul', title: 'seul' }]);
    expect(b.mediaId).toBe('x');
    expect(manager.getSnapshot(a.roomId)).toMatchObject({ mediaId: 'seul', index: 0, total: 1, paused: true });
  });

  it('a room of several episodes starts on the first one', () => {
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES);
    expect(room.mediaId).toBe('ep1');
    expect(manager.getSnapshot(room.roomId)).toMatchObject({ index: 0, total: 3 });
  });

  it('refuses an empty, too long or malformed list', () => {
    const { manager } = newManager();
    expect(() => manager.createRoom([])).toThrow();
    expect(() => manager.createRoom(Array.from({ length: MAX_PLAYLIST_LENGTH + 1 }, (_, i) => `m${i}`))).toThrow();
    expect(() => manager.createRoom([{ title: 'sans id' }])).toThrow();
    expect(() => manager.createRoom([42])).toThrow();
  });

  it('a room\'s token gives access to ALL its episodes and to no other media', () => {
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES);
    const other = manager.createRoom([{ mediaId: 'ailleurs', title: 'Autre' }]);
    for (const { mediaId } of EPISODES) expect(manager.roomAllowsMedia(room.token, mediaId)).toBe(true);
    expect(manager.roomAllowsMedia(room.token, 'ailleurs')).toBe(false);
    expect(manager.roomAllowsMedia(other.token, 'ep1')).toBe(false);
    expect(manager.roomAllowsMedia('faux', 'ep1')).toBe(false);
    expect(manager.roomAllowsMedia(undefined, 'ep1')).toBe(false);
  });

  it('an episode of the list blocks the deletion of the media, even if it is not the current one', () => {
    const { manager } = newManager();
    manager.createRoom(EPISODES);
    expect(manager.hasRoomForMedia('ep3')).toBe(true);
    expect(manager.hasRoomForMedia('autre')).toBe(false);
  });
});

describe('roomManager: adding episodes to a running room', () => {
  const MORE = [
    { mediaId: 'ep4', title: 'Moonfall S01E06' },
    { mediaId: 'ep5', title: 'Silver Ace S04E21' },
  ];
  const ids = (room) => room.items.map((item) => item.mediaId);

  it('adds at the end, without touching the current episode or playback', () => {
    const { manager, calls } = newManager();
    const room = manager.createRoom(EPISODES);
    manager.goto(room.roomId, 1);
    manager.applyRoomAction(room.roomId, { type: 'seek', positionSeconds: 300 });
    const changesBefore = calls.change;

    expect(manager.addItems(room.roomId, MORE)).toEqual({ ok: true, added: 2, skipped: 0, total: 5 });
    expect(ids(room)).toEqual(['ep1', 'ep2', 'ep3', 'ep4', 'ep5']);
    expect(room.index).toBe(1);
    expect(room.mediaId).toBe('ep2');
    expect(manager.getSnapshot(room.roomId)).toMatchObject({ index: 1, total: 5, paused: false });
    expect(manager.getSnapshot(room.roomId).positionSeconds).toBeGreaterThanOrEqual(300);
    expect(calls.change).toBeGreaterThan(changesBefore); // save to disk requested
  });

  it('the room\'s token gives access to the added episodes, and they block the deletion of the media', () => {
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES);
    expect(manager.roomAllowsMedia(room.token, 'ep4')).toBe(false);
    expect(manager.hasRoomForMedia('ep4')).toBe(false);
    manager.addItems(room.roomId, MORE);
    expect(manager.roomAllowsMedia(room.token, 'ep4')).toBe(true);
    expect(manager.roomAllowsMedia(room.token, 'ep5')).toBe(true);
    expect(manager.roomAllowsMedia(room.token, 'ailleurs')).toBe(false);
    expect(manager.hasRoomForMedia('ep5')).toBe(true);
  });

  it('additions are saved, listed for the console and announced in the log', () => {
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES);
    const viewer = fakeClient();
    manager.addClient(room.roomId, viewer);
    manager.addItems(room.roomId, MORE);

    expect(manager.snapshotAll()[0].items.map((i) => i.mediaId)).toEqual(['ep1', 'ep2', 'ep3', 'ep4', 'ep5']);
    expect(manager.listRooms()[0]).toMatchObject({ total: 5, mediaIds: ['ep1', 'ep2', 'ep3', 'ep4', 'ep5'] });
    expect(viewer.sent.find((m) => m.type === 'event' && m.event.kind === 'add').event).toMatchObject({ count: 2, total: 5 });
    expect(manager.getEventHistory(room.roomId).some((e) => e.kind === 'add')).toBe(true);
  });

  it('drops those already there (and duplicates within the request), refuses if nothing is left to add', () => {
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES);
    expect(manager.addItems(room.roomId, [EPISODES[0], MORE[0], MORE[0]])).toMatchObject({ ok: true, added: 1, skipped: 2, total: 4 });
    expect(ids(room)).toEqual(['ep1', 'ep2', 'ep3', 'ep4']);
    expect(manager.addItems(room.roomId, [EPISODES[1], MORE[0]])).toEqual({ ok: false, reason: 'already in the room' });
    expect(room.items).toHaveLength(4);
  });

  it('refuses an unknown room, a malformed list, an unknown position or a room that would overflow', () => {
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES);
    expect(manager.addItems('unknown', MORE)).toEqual({ ok: false, reason: 'unknown room' });
    expect(manager.addItems(room.roomId, []).ok).toBe(false);
    expect(manager.addItems(room.roomId, [{ title: 'sans id' }]).ok).toBe(false);
    expect(manager.addItems(room.roomId, [42]).ok).toBe(false);
    expect(manager.addItems(room.roomId, MORE, { position: 'milieu' })).toEqual({ ok: false, reason: 'position invalide' });

    const full = manager.createRoom(Array.from({ length: MAX_PLAYLIST_LENGTH }, (_, i) => `m${i}`));
    expect(manager.addItems(full.roomId, MORE)).toEqual({ ok: false, reason: 'room full' });
    expect(full.items).toHaveLength(MAX_PLAYLIST_LENGTH);
  });

  it('"right after the current episode": inserts after it, it keeps its place, the rest is shifted', () => {
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES);
    manager.goto(room.roomId, 1); // on ep2; ep3 was the next one
    expect(manager.addItems(room.roomId, MORE, { position: 'next' }).ok).toBe(true);
    expect(ids(room)).toEqual(['ep1', 'ep2', 'ep4', 'ep5', 'ep3']);
    expect(room.index).toBe(1);
    expect(room.mediaId).toBe('ep2');
    expect(manager.goto(room.roomId, 2).ok).toBe(true);
    expect(room.mediaId).toBe('ep4'); // the next one is indeed the added episode
  });

  it('during a countdown, "after the current episode" goes AFTER the one about to start', async () => {
    // The episode announced on screen (ep2) must remain the one that starts.
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES);
    const viewer = fakeClient();
    manager.addClient(room.roomId, viewer);
    manager.requestNext(room.roomId, 0); // countdown towards ep2

    expect(manager.addItems(room.roomId, MORE, { position: 'next' }).ok).toBe(true);
    expect(ids(room)).toEqual(['ep1', 'ep2', 'ep4', 'ep5', 'ep3']);
    await sleep(120);
    expect(room.mediaId).toBe('ep2');
    expect(viewer.sent.filter((m) => m.type === 'countdown')).toHaveLength(1); // not restarted, not cancelled
    expect(viewer.sent.some((m) => m.type === 'countdown-cancel')).toBe(false);
  });

  it('an addition at the end during a countdown does not disturb it', async () => {
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES);
    manager.requestNext(room.roomId, 0);
    manager.addItems(room.roomId, MORE);
    await sleep(120);
    expect(room.mediaId).toBe('ep2');
  });

  it('on the last episode, an addition makes the next one possible', () => {
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES);
    manager.goto(room.roomId, 2);
    expect(manager.requestNext(room.roomId, 2).started).toBe(false); // nothing after
    manager.addItems(room.roomId, MORE);
    expect(manager.requestNext(room.roomId, 2).started).toBe(true);
  });
});

describe('roomManager: changing episode', () => {
  it('goto restarts from zero, playing, and tells everyone', () => {
    const { manager, calls } = newManager();
    const room = manager.createRoom(EPISODES);
    const viewer = fakeClient();
    manager.addClient(room.roomId, viewer);
    manager.applyRoomAction(room.roomId, { type: 'play', positionSeconds: 1300 });

    expect(manager.goto(room.roomId, 1, { by: 'Alex' })).toEqual({ ok: true });
    expect(room.mediaId).toBe('ep2');
    expect(manager.getSnapshot(room.roomId)).toMatchObject({ mediaId: 'ep2', index: 1, paused: false });
    expect(manager.getSnapshot(room.roomId).positionSeconds).toBeLessThan(2);
    expect(types(viewer)).toEqual(expect.arrayContaining(['media', 'state', 'event']));
    expect(viewer.sent.find((m) => m.type === 'media')).toMatchObject({ index: 1, mediaId: 'ep2', title: 'Moonfall S01E04' });
    expect(viewer.sent.find((m) => m.type === 'event').event).toMatchObject({ kind: 'episode', name: 'Alex', auto: false, index: 1, total: 3 });
    expect(calls.change).toBeGreaterThan(0);
  });

  it('reports the episode being left with its position ("watched" tracking)', () => {
    const { manager, calls } = newManager();
    const room = manager.createRoom(EPISODES);
    manager.applyRoomAction(room.roomId, { type: 'seek', positionSeconds: 1280 });
    manager.goto(room.roomId, 2);
    expect(calls.left).toEqual([{ mediaId: 'ep1', positionSeconds: 1280 }]);
  });

  it('refuses an invalid or unknown index, or the episode already running', () => {
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES);
    for (const bad of [-1, 3, 1.5, '1', NaN, null, undefined]) {
      expect(manager.goto(room.roomId, bad).ok).toBe(false);
    }
    expect(manager.goto(room.roomId, 0)).toEqual({ ok: false, reason: 'already running' });
    expect(manager.goto('unknown', 1).ok).toBe(false);
    expect(room.index).toBe(0);
  });
});

describe('roomManager: end of episode and countdown', () => {
  it('moves to the next one after the countdown, automatically', async () => {
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES);
    const viewer = fakeClient();
    manager.addClient(room.roomId, viewer);

    expect(manager.requestNext(room.roomId, 0)).toEqual({ started: true });
    expect(viewer.sent.find((m) => m.type === 'countdown')).toMatchObject({ toIndex: 1, title: 'Moonfall S01E04' });
    expect(room.index).toBe(0); // not yet
    await sleep(120);
    expect(room.index).toBe(1);
    expect(viewer.sent.find((m) => m.type === 'event' && m.event.kind === 'episode').event.auto).toBe(true);
  });

  it('several viewers report the end at the same time: a single countdown', async () => {
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES);
    const viewer = fakeClient();
    manager.addClient(room.roomId, viewer);
    expect(manager.requestNext(room.roomId, 0).started).toBe(true);
    expect(manager.requestNext(room.roomId, 0).started).toBe(false);
    expect(manager.requestNext(room.roomId, 0).started).toBe(false);
    await sleep(120);
    expect(room.index).toBe(1); // a single step, not three
    expect(viewer.sent.filter((m) => m.type === 'countdown')).toHaveLength(1);
  });

  it('ignores a stale end of episode or that of the last episode', () => {
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES);
    expect(manager.requestNext(room.roomId, 1).started).toBe(false); // not the current episode
    manager.goto(room.roomId, 2);
    expect(manager.requestNext(room.roomId, 2).started).toBe(false); // last episode
    expect(manager.requestNext('unknown', 0).started).toBe(false);
  });

  it('cancelling stops the switch to the next one', async () => {
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES);
    const viewer = fakeClient();
    manager.addClient(room.roomId, viewer);
    manager.requestNext(room.roomId, 0);
    expect(manager.cancelNext(room.roomId, 'Sam')).toBe(true);
    expect(types(viewer)).toContain('countdown-cancel');
    expect(viewer.sent.find((m) => m.type === 'event').event).toMatchObject({ kind: 'next-cancel', name: 'Sam' });
    await sleep(120);
    expect(room.index).toBe(0);
    expect(manager.cancelNext(room.roomId, 'Sam')).toBe(false); // nothing left to cancel
  });

  it('restarting playback or jumping during the countdown cancels it', async () => {
    for (const action of [{ type: 'play', positionSeconds: 100 }, { type: 'seek', positionSeconds: 50 }]) {
      const { manager } = newManager();
      const room = manager.createRoom(EPISODES);
      manager.requestNext(room.roomId, 0);
      manager.applyRoomAction(room.roomId, action);
      await sleep(120);
      expect(room.index).toBe(0);
    }
  });

  it('a pause during the countdown does not cancel it (the finished video sends pause)', async () => {
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES);
    manager.requestNext(room.roomId, 0);
    manager.applyRoomAction(room.roomId, { type: 'pause', positionSeconds: 1420 });
    await sleep(120);
    expect(room.index).toBe(1);
  });

  it('a manual goto replaces the countdown without a double switch', async () => {
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES);
    manager.requestNext(room.roomId, 0);
    manager.goto(room.roomId, 2, { by: 'Alex' });
    await sleep(120);
    expect(room.index).toBe(2); // not 1 then 2
  });

  it('closing the room cancels its countdown', async () => {
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES);
    manager.requestNext(room.roomId, 0);
    manager.closeRoom(room.roomId);
    await sleep(120);
    expect(room.index).toBe(0);
  });
});

describe('roomManager: saving and restoring', () => {
  it('snapshotAll gives enough to rebuild each room', () => {
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES);
    manager.goto(room.roomId, 1);
    manager.applyRoomAction(room.roomId, { type: 'pause', positionSeconds: 321 });
    const [saved] = manager.snapshotAll();
    expect(saved).toMatchObject({ roomId: room.roomId, token: room.token, index: 1, positionSeconds: 321 });
    expect(saved.items).toEqual(EPISODES);
    expect(saved).not.toHaveProperty('clients');
  });

  it('a restored room keeps its link, its episode, its position, and restarts paused', () => {
    const { manager: before } = newManager();
    const room = before.createRoom(EPISODES);
    before.goto(room.roomId, 2);
    before.applyRoomAction(room.roomId, { type: 'seek', positionSeconds: 600 });
    const [saved] = before.snapshotAll();

    const { manager: after } = newManager();
    const restored = after.createRoom(saved.items, { ...saved, restored: true });
    expect(restored.roomId).toBe(room.roomId);
    expect(after.verifyToken(room.roomId, room.token)).toBe(true);
    expect(after.getSnapshot(room.roomId)).toMatchObject({ mediaId: 'ep3', index: 2, paused: true, positionSeconds: 600 });
    expect(restored.emptyAt).not.toBeNull(); // counts as empty: the grace period runs
  });

  it('a restored room counts as empty from the restoration: the grace period runs', () => {
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES, { restored: true });
    expect(room.emptyAt).toBeGreaterThan(0);
    const viewer = fakeClient();
    manager.addClient(room.roomId, viewer);
    expect(room.emptyAt).toBeNull(); // a viewer who comes back stops it
  });

  it('refuses to restore an index outside the list', () => {
    const { manager } = newManager();
    expect(() => manager.createRoom(EPISODES, { index: 9, restored: true })).toThrow();
  });
});

describe('roomManager: admin list', () => {
  it('gives the current episode and the total number', () => {
    const { manager } = newManager();
    const room = manager.createRoom(EPISODES);
    manager.goto(room.roomId, 1);
    expect(manager.listRooms()[0]).toMatchObject({ title: 'Moonfall S01E04', index: 1, total: 3, mediaId: 'ep2' });
  });
});
