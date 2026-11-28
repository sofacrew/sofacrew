import crypto from 'node:crypto';

import { createRoomState, applyAction, currentPosition } from './syncState.js';
import { createEventLog, publicEvent, DEFAULT_NAME } from './eventLog.js';
import { parseEpisodeName, episodeLabel } from '../library/episodeName.js';
import { resolveProfile } from '../../client/js/profile.js';
import { validateAvatar } from './avatarImages.js';
import { isViewerKey } from '../../client/js/viewerKey.js';

// Rooms kept in memory; the list (ids, tokens, episodes, position) is also saved to
// disk by roomStore.js on every change, so that a server restart does not kill the
// links already shared. Clients reconnect by themselves (see the client), playback
// resumes paused.
// Grace period before closing an empty room - a simple page reload or a brief network
// drop disconnects then reconnects the WebSocket, and must not invalidate the link
// shared with friends.
const EMPTY_ROOM_TTL_MS = 15 * 60 * 1000;

// A room chains several episodes. When one ends, a countdown gives everyone time to
// cancel before the next.
const COUNTDOWN_MS = 8000;
export const MAX_PLAYLIST_LENGTH = 200;
// Profile images kept in memory per room: at most 32 of 24 KB, so under 800 KB per
// room, and nothing on disk. See addAvatar.
export const MAX_AVATARS_PER_ROOM = 32;
// Browser keys kept per room for the lock and the kicks: bounded, the oldest goes if
// the limit is exceeded.
export const MAX_ACCESS_KEYS = 200;

function addKey(set, key) {
  if (!isViewerKey(key)) return;
  set.delete(key); // puts it back last
  set.add(key);
  while (set.size > MAX_ACCESS_KEYS) set.delete(set.values().next().value);
}
const MAX_TITLE_LENGTH = 200;

// items: [{ mediaId, title }]; a single string (one media) is still accepted.
function normalizeItems(input) {
  const list = Array.isArray(input) ? input : [input];
  if (list.length === 0 || list.length > MAX_PLAYLIST_LENGTH) throw new Error('invalid episode list');
  return list.map((item) => {
    const mediaId = typeof item === 'string' ? item : item?.mediaId;
    if (typeof mediaId !== 'string' || !mediaId) throw new Error('mediaId invalide');
    const title = typeof item === 'object' && typeof item.title === 'string' && item.title ? item.title : mediaId;
    return { mediaId, title: title.slice(0, MAX_TITLE_LENGTH) };
  });
}

export function createRoomManager({
  inviteTokenLength = 32,
  countdownMs = COUNTDOWN_MS,
  emptyRoomTtlMs = EMPTY_ROOM_TTL_MS,
  onChange = () => {},
  onMediaLeft = () => {},
} = {}) {
  const rooms = new Map();

  function clearCountdown(room) {
    if (room.countdown) {
      clearTimeout(room.countdown.timer);
      room.countdown = null;
    }
  }

  const cleanupInterval = setInterval(() => {
    const now = Date.now();
    let removed = false;
    for (const [roomId, room] of rooms) {
      if (room.emptyAt && now - room.emptyAt > emptyRoomTtlMs) {
        clearCountdown(room);
        onMediaLeft({ mediaId: room.mediaId, positionSeconds: currentPosition(room.state) });
        rooms.delete(roomId);
        removed = true;
      }
    }
    if (removed) onChange();
  }, 60 * 1000);
  cleanupInterval.unref();

  // Creation of a new room, or restoration of a saved room (options
  // roomId/token/index/positionSeconds/createdAt: it restarts paused and counts as empty,
  // so the grace period runs as long as nobody has reconnected).
  function createRoom(input, {
    roomId, token, index = 0, positionSeconds = 0, createdAt, restored = false,
    locked = false, allowedKeys = [], bannedKeys = [],
  } = {}) {
    const items = normalizeItems(input);
    if (!Number.isInteger(index) || index < 0 || index >= items.length) throw new Error('index invalide');
    const mediaId = items[index].mediaId;
    const room = {
      roomId: roomId || crypto.randomBytes(8).toString('hex'),
      token: token || crypto.randomBytes(inviteTokenLength / 2).toString('hex'),
      items,
      index,
      mediaId, // current media, always equal to items[index].mediaId
      // A restored room, or one started to resume a started episode, starts paused at that
      // position; otherwise at the beginning.
      state: restored || positionSeconds > 0
        ? { mediaId, paused: true, positionSeconds: Math.max(0, positionSeconds), updatedAtMs: Date.now() }
        : createRoomState(mediaId),
      clients: new Set(),
      avatars: new Map(), // id -> JPEG bytes; never saved to disk (snapshotAll does not read them)
      // Lock and kicks (browser keys, see client/js/viewerKey.js): saved to disk, otherwise a
      // restart would reopen a locked room or give a kicked viewer their place back.
      locked: Boolean(locked),
      allowedKeys: new Set(),
      bannedKeys: new Set(),
      emptyAt: restored ? Date.now() : null,
      createdAt: createdAt || Date.now(),
      log: createEventLog(),
      countdown: null,
    };
    for (const key of allowedKeys) addKey(room.allowedKeys, key);
    for (const key of bannedKeys) addKey(room.bannedKeys, key);
    rooms.set(room.roomId, room);
    onChange();
    return room;
  }

  function getRoom(roomId) {
    return rooms.get(roomId);
  }

  function verifyToken(roomId, token) {
    const room = rooms.get(roomId);
    return Boolean(room && token && room.token === token);
  }

  function findRoomByToken(token) {
    if (!token) return null;
    for (const room of rooms.values()) {
      if (room.token === token) return room;
    }
    return null;
  }

  // Authorises access to the media files (HLS, subtitles, fonts, previews): a token gives
  // access to the episodes of ITS room, never to another media.
  function roomAllowsMedia(token, mediaId, key = null) {
    const room = findRoomByToken(token);
    return Boolean(room && admissionOf(room, key).ok && room.items.some((item) => item.mediaId === mediaId));
  }

  // Is a browser admitted to the room? Kicked: never. Locked room: only those who were in
  // it when it was locked (their key is kept, so a wifi drop does not close the door on
  // them). `key`: validated viewer key, or null.
  function admissionOf(room, key) {
    if (key && room.bannedKeys.has(key)) return { ok: false, reason: 'kicked' };
    if (room.locked && !(key && room.allowedKeys.has(key))) return { ok: false, reason: 'locked' };
    return { ok: true };
  }

  function admission(roomId, key = null) {
    const room = rooms.get(roomId);
    return room ? admissionOf(room, key) : { ok: false, reason: 'unknown room' };
  }

  // Locks or reopens a room (host action). Locking keeps the key of each viewer present:
  // only they can come back. Returns the new state, or null if the room does not exist.
  function setLocked(roomId, locked) {
    const room = rooms.get(roomId);
    if (!room) return null;
    const next = Boolean(locked);
    if (next === room.locked) return next;
    room.locked = next;
    if (next) {
      for (const client of room.clients) addKey(room.allowedKeys, client.viewerKey);
    } else {
      room.allowedKeys.clear();
    }
    announce(roomId, { kind: next ? 'lock' : 'unlock', viewerId: null, name: '' });
    onChange();
    return next;
  }

  // Kicks a connected viewer (host action): their key is banned, their connection cut.
  // viewerId is the connection identifier given by listRooms; it only designates a viewer
  // of THIS room. A browser without a key (page opened before the update) is only
  // disconnected. Returns { ok, name } or { ok: false, reason }.
  function kickViewer(roomId, viewerId) {
    const room = rooms.get(roomId);
    if (!room) return { ok: false, reason: 'unknown room' };
    const client = [...room.clients].find((c) => Number.isInteger(viewerId) && c.viewerId === viewerId);
    if (!client) return { ok: false, reason: 'viewer not found' };
    const name = client.viewerName || DEFAULT_NAME;
    if (client.viewerKey) {
      addKey(room.bannedKeys, client.viewerKey);
      room.allowedKeys.delete(client.viewerKey);
    }
    announce(roomId, { kind: 'kick', viewerId: null, name });
    try {
      client.send(JSON.stringify({ type: 'kicked' }));
      client.close(4401, 'kicked');
    } catch { /* connection already closing */ }
    onChange();
    return { ok: true, name };
  }

  function addClient(roomId, ws) {
    const room = rooms.get(roomId);
    if (!room) return;
    room.clients.add(ws);
    room.emptyAt = null;
  }

  function removeClient(roomId, ws) {
    const room = rooms.get(roomId);
    if (!room) return;
    room.clients.delete(ws);
    if (room.clients.size === 0) room.emptyAt = Date.now();
  }

  function broadcast(roomId, message, { exceptWs } = {}) {
    const room = rooms.get(roomId);
    if (!room) return;
    const payload = JSON.stringify(message);
    for (const client of room.clients) {
      if (client === exceptWs) continue;
      // A connection closing at the same instant must not prevent the others from receiving
      // the message (nor make the host action that caused it fail).
      if (client.readyState === client.OPEN) {
        try { client.send(payload); } catch { /* connection closing */ }
      }
    }
  }

  // Room log (arrivals, departures, pause, play, jumps, episodes).
  function recordEvent(roomId, event) {
    const room = rooms.get(roomId);
    return room ? publicEvent(room.log.record(event)) : null;
  }

  // Records the event in the log and broadcasts it to everyone.
  function announce(roomId, event) {
    const stored = recordEvent(roomId, event);
    if (stored) broadcast(roomId, { type: 'event', event: stored });
  }

  const getEventHistory = (roomId) => rooms.get(roomId)?.log.snapshot() ?? [];

  function cancelCountdownAndTell(roomId, by, byColor = null) {
    const room = rooms.get(roomId);
    if (!room?.countdown) return false;
    clearCountdown(room);
    broadcast(roomId, { type: 'countdown-cancel' });
    if (by) announce(roomId, { kind: 'next-cancel', viewerId: null, name: by, color: byColor });
    return true;
  }

  // A play restarted or a jump during the countdown cancels the switch to the next
  // episode: someone is rewatching the end or jumping elsewhere.
  function applyRoomAction(roomId, action) {
    const room = rooms.get(roomId);
    if (!room) throw new Error(`Unknown room: ${roomId}`);
    room.state = applyAction(room.state, action);
    if (room.countdown && (action.type === 'play' || action.type === 'seek')) cancelCountdownAndTell(roomId, null);
    onChange();
    return room.state;
  }

  function getSnapshot(roomId) {
    const room = rooms.get(roomId);
    if (!room) return null;
    return {
      mediaId: room.mediaId,
      index: room.index,
      total: room.items.length,
      paused: room.state.paused,
      positionSeconds: currentPosition(room.state),
    };
  }

  // Moves the room to episode `index`: the state restarts from zero, playing, for
  // everyone; each client reloads the media (`media` message).
  // by: name of whoever decided it (null: automatic switch at the end).
  function goto(roomId, index, { by = null, byColor = null } = {}) {
    const room = rooms.get(roomId);
    if (!room) return { ok: false, reason: 'unknown room' };
    if (!Number.isInteger(index) || index < 0 || index >= room.items.length) return { ok: false, reason: 'unknown episode' };
    if (index === room.index) return { ok: false, reason: 'already running' };

    clearCountdown(room);
    // The episode being left is reported (the "watched" tracking uses it: at the end of an
    // episode the position restarts at zero, it has to be read beforehand).
    onMediaLeft({ mediaId: room.mediaId, positionSeconds: currentPosition(room.state) });

    room.index = index;
    room.mediaId = room.items[index].mediaId;
    room.state = { mediaId: room.mediaId, paused: false, positionSeconds: 0, updatedAtMs: Date.now() };
    const { title } = room.items[index];
    const label = episodeLabel(parseEpisodeName(title));
    broadcast(roomId, { type: 'media', index, total: room.items.length, mediaId: room.mediaId, title, label });
    broadcast(roomId, { type: 'state', index, paused: false, positionSeconds: 0 });
    announce(roomId, { kind: 'episode', viewerId: null, name: by || '', color: byColor, auto: by === null, index, total: room.items.length, title, label });
    onChange();
    return { ok: true };
  }

  // Adds episodes to a RUNNING room (host action). `input`: as at creation, { mediaId,
  // title } already verified (ready) by the caller. Those already in the room are
  // dropped (a duplicate makes no sense: the list identifies an episode by its media).
  // `position`: 'end' (default) at the end of the list, or 'next' right after the current
  // episode, or after the one about to start if a countdown is running (otherwise the
  // episode announced on screen would no longer be the one that starts). The current
  // episode, the playback position and the countdown never move: we only insert after
  // them. Returns { ok, added, skipped, total } or { ok: false, reason }.
  function addItems(roomId, input, { position = 'end' } = {}) {
    const room = rooms.get(roomId);
    if (!room) return { ok: false, reason: 'unknown room' };
    if (position !== 'end' && position !== 'next') return { ok: false, reason: 'position invalide' };
    let list;
    try {
      list = normalizeItems(input);
    } catch {
      return { ok: false, reason: 'invalid episode list' };
    }
    const known = new Set(room.items.map((item) => item.mediaId));
    const fresh = [];
    for (const item of list) {
      if (known.has(item.mediaId)) continue;
      known.add(item.mediaId); // a duplicate within the request itself also counts
      fresh.push(item);
    }
    if (fresh.length === 0) return { ok: false, reason: 'already in the room' };
    if (room.items.length + fresh.length > MAX_PLAYLIST_LENGTH) return { ok: false, reason: 'room full' };

    const anchor = room.countdown ? room.countdown.toIndex : room.index;
    room.items.splice(position === 'next' ? anchor + 1 : room.items.length, 0, ...fresh);
    announce(roomId, { kind: 'add', viewerId: null, name: '', count: fresh.length, total: room.items.length });
    onChange();
    return { ok: true, added: fresh.length, skipped: list.length - fresh.length, total: room.items.length };
  }

  // A viewer reports the end of episode `fromIndex`: if a next one exists and no
  // countdown is running, it starts. Several viewers report it at the same time: only the
  // first counts.
  function requestNext(roomId, fromIndex) {
    const room = rooms.get(roomId);
    if (!room || fromIndex !== room.index || room.index >= room.items.length - 1 || room.countdown) return { started: false };
    const toIndex = room.index + 1;
    const timer = setTimeout(() => {
      room.countdown = null;
      goto(roomId, toIndex, { by: null });
    }, countdownMs);
    timer.unref?.();
    room.countdown = { toIndex, timer };
    broadcast(roomId, { type: 'countdown', toIndex, title: room.items[toIndex].title, seconds: Math.round(countdownMs / 1000) });
    return { started: true };
  }

  // Reference position broadcast during playback, so that each client catches up after a
  // drift (see client/js/syncDrift.js). Nothing is sent for a paused room or one without
  // viewers.
  function broadcastPlaybackTicks() {
    for (const room of rooms.values()) {
      if (room.state.paused || room.clients.size === 0) continue;
      broadcast(room.roomId, { type: 'tick', index: room.index, positionSeconds: currentPosition(room.state) });
    }
  }

  // Names of the connected viewers (default name until a client has given its own).
  function listViewerNames(roomId) {
    const room = rooms.get(roomId);
    return room ? [...room.clients].map((c) => c.viewerName || DEFAULT_NAME) : [];
  }

  // Connected viewers with their profile: name, border colour (always a concrete
  // identifier), icon (or null for the two letters) and custom image (id of a room image,
  // or null). The values are those already validated by the WebSocket handler; we go
  // through the validation again out of caution, a value outside the list never leaves
  // here.
  function listViewers(roomId) {
    const room = rooms.get(roomId);
    if (!room) return [];
    return [...room.clients].map((c) => {
      const name = c.viewerName || DEFAULT_NAME;
      const avatar = c.viewerAvatar && room.avatars.has(c.viewerAvatar) ? c.viewerAvatar : null;
      return { name, ...resolveProfile(name, { color: c.viewerColor, icon: c.viewerIcon }), avatar };
    });
  }

  // A viewer's profile image: verified (JPEG, size, dimensions) then kept in memory for
  // the life of the room. When there is no space left, the oldest image that nobody
  // displays any more is removed; if all are displayed, the upload is refused.
  function addAvatar(roomId, bytes) {
    const room = rooms.get(roomId);
    if (!room) return { ok: false, reason: 'unknown room' };
    const checked = validateAvatar(bytes);
    if (!checked.ok) return checked;
    if (room.avatars.has(checked.id)) return { ok: true, id: checked.id };
    if (room.avatars.size >= MAX_AVATARS_PER_ROOM) {
      const shown = new Set([...room.clients].map((c) => c.viewerAvatar));
      const victim = [...room.avatars.keys()].find((id) => !shown.has(id));
      if (!victim) return { ok: false, reason: 'too many images in this room' };
      room.avatars.delete(victim);
    }
    room.avatars.set(checked.id, Buffer.from(bytes)); // copy: the received buffer is not kept as it is
    return { ok: true, id: checked.id };
  }

  const getAvatar = (roomId, id) => rooms.get(roomId)?.avatars.get(id) ?? null;
  const hasAvatar = (roomId, id) => Boolean(rooms.get(roomId)?.avatars.has(id));

  // Admin view: state of all the living rooms.
  function listRooms() {
    return [...rooms.values()].map((room) => ({
      roomId: room.roomId,
      token: room.token,
      mediaId: room.mediaId,
      title: room.items[room.index].title,
      index: room.index,
      total: room.items.length,
      // All the room's episodes: the console's add dialog greys out those already in it.
      mediaIds: room.items.map((item) => item.mediaId),
      viewers: room.clients.size,
      // Who is here: for the console's Rooms tab (lock, kick).
      viewerList: [...room.clients].map((c) => {
        const name = c.viewerName || DEFAULT_NAME;
        return { viewerId: c.viewerId, name, ...resolveProfile(name, { color: c.viewerColor, icon: c.viewerIcon }) };
      }),
      locked: room.locked,
      bannedCount: room.bannedKeys.size,
      paused: room.state.paused,
      positionSeconds: currentPosition(room.state),
      createdAt: room.createdAt,
      emptyAt: room.emptyAt,
    }));
  }

  // What is saved to disk (roomStore.js): enough to rebuild each room, nothing of the
  // connection state.
  function snapshotAll() {
    return [...rooms.values()].map((room) => ({
      roomId: room.roomId,
      token: room.token,
      items: room.items,
      index: room.index,
      positionSeconds: currentPosition(room.state),
      createdAt: room.createdAt,
      locked: room.locked,
      allowedKeys: [...room.allowedKeys],
      bannedKeys: [...room.bannedKeys],
    }));
  }

  // Forced closing of a room by the host (destructive action: logged on the caller's
  // side). Each viewer first receives `{type:'closed'}` then a 4410 close: without that
  // the page took the cut for a network failure, tried to reconnect about twenty times
  // and ended with a "connection lost" without saying that the host had closed the room.
  function closeRoom(roomId) {
    const room = rooms.get(roomId);
    if (!room) return false;
    clearCountdown(room);
    onMediaLeft({ mediaId: room.mediaId, positionSeconds: currentPosition(room.state) });
    for (const client of room.clients) {
      if (client.readyState !== client.OPEN) continue;
      try {
        client.send(JSON.stringify({ type: 'closed' }));
        client.close(4410, 'room closed');
      } catch { /* connection already closing */ }
    }
    rooms.delete(roomId);
    onChange();
    return true;
  }

  function countClients(roomId) {
    return rooms.get(roomId)?.clients.size ?? 0;
  }

  // Safeguard: a room open on a media (one of its episodes), even with no connected
  // viewer at the moment, must block the deletion/re-encoding of that media.
  function hasRoomForMedia(mediaId) {
    for (const room of rooms.values()) {
      if (room.items.some((item) => item.mediaId === mediaId)) return true;
    }
    return false;
  }

  return {
    createRoom, getRoom, verifyToken, findRoomByToken, roomAllowsMedia, addClient, removeClient,
    applyRoomAction, getSnapshot, broadcast, listRooms, closeRoom, countClients,
    hasRoomForMedia, broadcastPlaybackTicks, recordEvent, announce, getEventHistory,
    listViewerNames, listViewers, addAvatar, getAvatar, hasAvatar, admission, setLocked, kickViewer, goto, requestNext, cancelNext: cancelCountdownAndTell, snapshotAll,
    addItems,
  };
}
