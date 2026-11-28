import { describe, it, expect, afterEach } from 'vitest';
import { createRoomManager, MAX_AVATARS_PER_ROOM } from '../server/rooms/roomManager.js';
import { AVATAR_MAX_BYTES } from '../server/rooms/avatarImages.js';
import { makeJpeg } from './helpers/jpeg.js';

const managers = [];
function setup() {
  const manager = createRoomManager({});
  managers.push(manager);
  const room = manager.createRoom('media-test');
  return { manager, room };
}
const image = (n) => makeJpeg(96, 96, { payload: 200 + n }); // n distinct: different contents (and fingerprints)

afterEach(() => { managers.length = 0; });

describe('roomManager: profile images', () => {
  it('keeps a verified image and gives it back by its identifier', () => {
    const { manager, room } = setup();
    const bytes = image(1);
    const result = manager.addAvatar(room.roomId, bytes);
    expect(result.ok).toBe(true);
    expect(manager.hasAvatar(room.roomId, result.id)).toBe(true);
    expect(manager.getAvatar(room.roomId, result.id).equals(bytes)).toBe(true);
  });

  it('keeps a COPY: modifying the received buffer does not change the kept image', () => {
    const { manager, room } = setup();
    const bytes = image(2);
    const { id } = manager.addAvatar(room.roomId, bytes);
    const before = Buffer.from(manager.getAvatar(room.roomId, id));
    bytes.fill(0);
    expect(manager.getAvatar(room.roomId, id).equals(before)).toBe(true);
  });

  it('the same image sent twice makes a single entry', () => {
    const { manager, room } = setup();
    const a = manager.addAvatar(room.roomId, image(3));
    const b = manager.addAvatar(room.roomId, image(3));
    expect(a.id).toBe(b.id);
  });

  it('refuses what the server does not recognise, keeping nothing', () => {
    const { manager, room } = setup();
    expect(manager.addAvatar(room.roomId, Buffer.from('<svg></svg>')).ok).toBe(false);
    expect(manager.addAvatar(room.roomId, makeJpeg(96, 96, { payload: AVATAR_MAX_BYTES + 500 })).ok).toBe(false);
    expect(manager.addAvatar(room.roomId, makeJpeg(5000, 5000)).ok).toBe(false);
    expect(manager.addAvatar('room-inconnue', image(4))).toEqual({ ok: false, reason: 'unknown room' });
  });

  it('an image is only readable in ITS room', () => {
    const { manager, room } = setup();
    const other = manager.createRoom('media-autre');
    const { id } = manager.addAvatar(room.roomId, image(5));
    expect(manager.getAvatar(other.roomId, id)).toBeNull();
    expect(manager.hasAvatar(other.roomId, id)).toBe(false);
  });

  it('when space runs out, the oldest image that nobody displays goes', () => {
    const { manager, room } = setup();
    const ids = [];
    for (let i = 0; i < MAX_AVATARS_PER_ROOM; i += 1) ids.push(manager.addAvatar(room.roomId, image(100 + i)).id);
    const extra = manager.addAvatar(room.roomId, image(999));
    expect(extra.ok).toBe(true);
    expect(manager.hasAvatar(room.roomId, ids[0])).toBe(false); // the oldest
    expect(manager.hasAvatar(room.roomId, ids[1])).toBe(true);
    expect(manager.hasAvatar(room.roomId, extra.id)).toBe(true);
  });

  it('an image displayed by a connected viewer is never removed; if everything is displayed, the upload is refused', () => {
    const { manager, room } = setup();
    const ids = [];
    for (let i = 0; i < MAX_AVATARS_PER_ROOM; i += 1) ids.push(manager.addAvatar(room.roomId, image(200 + i)).id);
    // One client connected per image: all are displayed.
    for (const id of ids) manager.addClient(room.roomId, { viewerAvatar: id, readyState: 1, OPEN: 1, send() {} });
    expect(manager.addAvatar(room.roomId, image(998))).toEqual({ ok: false, reason: 'too many images in this room' });
    expect(ids.every((id) => manager.hasAvatar(room.roomId, id))).toBe(true);
  });

  it('listViewers only gives images that still exist in the room', () => {
    const { manager, room } = setup();
    const { id } = manager.addAvatar(room.roomId, image(6));
    manager.addClient(room.roomId, { viewerName: 'Sam', viewerAvatar: id, readyState: 1, OPEN: 1, send() {} });
    manager.addClient(room.roomId, { viewerName: 'Lou', viewerAvatar: 'ffffffffffffffff', readyState: 1, OPEN: 1, send() {} });
    const viewers = manager.listViewers(room.roomId);
    expect(viewers.find((v) => v.name === 'Sam').avatar).toBe(id);
    expect(viewers.find((v) => v.name === 'Lou').avatar).toBeNull();
  });

  it('the images are not in what is saved to disk', () => {
    const { manager, room } = setup();
    manager.addAvatar(room.roomId, image(7));
    const saved = JSON.stringify(manager.snapshotAll());
    expect(saved).not.toContain('avatar');
  });
});
