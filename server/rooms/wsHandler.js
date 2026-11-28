// Handling of the room-sync WebSocket connections. Every input coming from the client
// (roomId in the URL, message contents) is validated before use - explicit security
// boundary.
import { assertSafeId } from '../paths.js';
import { createRateLimiter } from './rateLimiter.js';
import { sanitizeName, DEFAULT_NAME } from './eventLog.js';
// Fixed list of profile colours and icons, shared with the page: the server only
// accepts these identifiers (see client/js/profile.js).
import { resolveProfile, defaultColorId } from '../../client/js/profile.js';
import { AVATAR_ID } from './avatarImages.js';
import { isViewerKey } from '../../client/js/viewerKey.js';

// Close codes specific to Sofacrew (the 4000-4999 range is reserved for applications):
// the page reads them in order NOT to reconnect in a loop.
export const WS_CLOSE_KICKED = 4401;
export const WS_CLOSE_LOCKED = 4403;

// A sync message ({type, positionSeconds}) fits in a few dozen bytes. The ws server
// must be created with `maxPayload: WS_MAX_PAYLOAD_BYTES` to refuse a big message
// BEFORE putting it in memory (without this option, ws accepts 100 MB per message).
export const WS_MAX_PAYLOAD_BYTES = 1024;

const DEFAULT_HEARTBEAT_MS = 30_000;
const DEFAULT_TICK_MS = 10_000;
// Jump reasons the client may declare (the server accepts nothing else).
const SEEK_REASONS = new Set(['skip-intro']);
// A `seek` that moves the room by less than this is not a viewer gesture: it is a
// browser sending back the jump it has just received (page opened before the fix, or
// target slow to load). The position is applied as before, but the log does not make a
// line of it: otherwise "Alex skipped the intro" was followed by an "Alice jumped to
// 2:25" for each friend, although they had touched nothing.
export const SEEK_JOURNAL_MIN_SECONDS = 1;

let nextViewerId = 1;
// Very generous rate for normal use (a few messages per second at most).
const DEFAULT_RATE_LIMIT = { limit: 100, windowMs: 10_000 };

export function attachRoomWebSocket(wss, roomManager, {
  onLog,
  heartbeatIntervalMs = DEFAULT_HEARTBEAT_MS,
  tickIntervalMs = DEFAULT_TICK_MS,
  rateLimit = DEFAULT_RATE_LIMIT,
} = {}) {
  const log = onLog || (() => {});

  wss.on('connection', (ws, request, { roomId, viewerKey = null }) => {
    ws.isAlive = true;
    ws.viewerKey = viewerKey; // key of this browser (client/js/viewerKey.js), or null
    ws.viewerId = nextViewerId;
    nextViewerId += 1;
    ws.viewerName = null;
    ws.viewerColor = null; // colour identifier; null until the viewer has announced themself
    ws.viewerIcon = null;
    ws.viewerAvatar = null; // id of a room image (sent earlier over HTTP), or null
    ws.joined = false;
    ws.on('pong', () => { ws.isAlive = true; });

    // ESSENTIAL: ws emits 'error' on a malformed frame (invalid UTF-8, message too big,
    // protocol error). Without a listener, Node raises the event as an uncaught exception
    // and the whole server stops, so all the rooms. Checked: a single invalid frame was
    // enough.
    ws.on('error', (err) => {
      log(`[ws] connection error on room ${roomId}: ${err.message}`);
      ws.terminate();
    });

    // Locked room, or kicked browser: the connection is accepted long enough to say why
    // (the page reads the reason and the close code, and does not retry), then closed.
    // Nothing is recorded: no arrival in the log, no place in the room.
    const verdict = roomManager.admission(roomId, viewerKey);
    if (!verdict.ok) {
      log(`[ws] connection refused on room ${roomId} (${verdict.reason})`);
      try { ws.send(JSON.stringify({ type: 'refused', reason: verdict.reason })); } catch { /* connection already closed */ }
      ws.close(verdict.reason === 'kicked' ? WS_CLOSE_KICKED : WS_CLOSE_LOCKED, verdict.reason);
      return;
    }

    const limiter = createRateLimiter(rateLimit);

    ws.on('message', (raw) => {
      if (ws.readyState !== ws.OPEN) return;
      if (!limiter.hit()) {
        log(`[ws] message rate too high on room ${roomId}, connection closed`);
        ws.close(1008, 'Too many messages');
        return;
      }
      if (raw.length > WS_MAX_PAYLOAD_BYTES) {
        ws.close(1009, 'Message too large');
        return;
      }
      let action;
      try {
        action = JSON.parse(raw.toString());
      } catch {
        return; // malformed message, silently ignored
      }
      if (!action || typeof action !== 'object') return;

      // The viewer gives their name (on opening, then if they change it).
      if (action.type === 'hello') {
        handleHello(ws, roomId, action.name, action);
        return;
      }

      // Episodes of a room: choice of an episode, end of the current episode (which starts
      // the countdown), cancelling the switch to the next. The values are validated by the
      // room manager (integer index in the list).
      if (action.type === 'goto') {
        const result = roomManager.goto(roomId, action.index, { by: ws.viewerName || DEFAULT_NAME, byColor: colorOf(ws) });
        if (!result.ok && result.reason !== 'already running') log(`[ws] episode change refused on room ${roomId}: ${result.reason}`);
        return;
      }
      if (action.type === 'ended') {
        roomManager.requestNext(roomId, action.index);
        return;
      }
      if (action.type === 'cancel-next') {
        roomManager.cancelNext(roomId, ws.viewerName || DEFAULT_NAME, colorOf(ws));
        return;
      }

      try {
        const before = roomManager.getSnapshot(roomId);
        const newState = roomManager.applyRoomAction(roomId, action);
        roomManager.broadcast(roomId, {
          type: 'state',
          paused: newState.paused,
          positionSeconds: newState.positionSeconds,
        });
        // Log: a play on a room already playing (or a pause on a room already paused) changes
        // nothing and is not recorded.
        const movedSeconds = before ? Math.abs(newState.positionSeconds - before.positionSeconds) : Infinity;
        const changesPlayState = (action.type === 'seek' && movedSeconds >= SEEK_JOURNAL_MIN_SECONDS)
          || before?.paused !== newState.paused;
        if (changesPlayState) {
          announce(roomId, {
            kind: action.type,
            viewerId: ws.viewerId,
            name: ws.viewerName || DEFAULT_NAME,
            color: colorOf(ws),
            positionSeconds: newState.positionSeconds,
            ...(action.type === 'seek' ? { fromSeconds: before?.positionSeconds } : {}),
            ...(action.type === 'seek' && SEEK_REASONS.has(action.via) ? { via: action.via } : {}),
          });
        }
      } catch (err) {
        log(`[ws] invalid action on room ${roomId}: ${err.message}`);
      }
    });

    ws.on('close', () => {
      roomManager.removeClient(roomId, ws);
      if (ws.joined) {
        announce(roomId, { kind: 'leave', viewerId: ws.viewerId, name: ws.viewerName || DEFAULT_NAME, color: colorOf(ws) });
      }
      broadcastViewers(roomId);
    });

    roomManager.addClient(roomId, ws);
    const snapshot = roomManager.getSnapshot(roomId);
    if (snapshot) ws.send(JSON.stringify({ type: 'state', ...snapshot }));
    broadcastViewers(roomId);
  });

  // A phone that falls asleep or a network cut without a clean close leaves a ghost
  // connection: it inflates the viewer counter and prevents the room from becoming
  // "empty" (and therefore from being cleaned up). One ping every 30 s; a connection that
  // has not answered the previous one is cut.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try { ws.ping(); } catch { /* connection already closing */ }
    }
  }, heartbeatIntervalMs);
  heartbeat.unref();

  // Reference position every 10 s during playback (soft resync on the client side).
  const ticker = setInterval(() => roomManager.broadcastPlaybackTicks(), tickIntervalMs);
  ticker.unref();

  const stop = () => { clearInterval(heartbeat); clearInterval(ticker); };
  wss.on('close', stop);

  // `names` is still sent for a player opened before the server update; `viewers` carries,
  // for each one, name, colour and icon (always values already validated here, never the
  // browser's raw ones).
  function broadcastViewers(roomId) {
    roomManager.broadcast(roomId, {
      type: 'viewers',
      count: roomManager.countClients(roomId),
      names: roomManager.listViewerNames(roomId),
      viewers: roomManager.listViewers(roomId),
    });
  }

  const colorOf = (ws) => ws.viewerColor ?? defaultColorId(ws.viewerName || DEFAULT_NAME);

  // Records the event in the room log and broadcasts it to everyone.
  const announce = (roomId, event) => roomManager.announce(roomId, event);

  // `raw`: the message as received; the name, colour and icon are validated one by one
  // (an identifier outside the list becomes the default value).
  function handleHello(ws, roomId, rawName, raw) {
    const name = sanitizeName(rawName) || DEFAULT_NAME;
    const profile = resolveProfile(name, raw);
    const previous = ws.viewerName;
    ws.viewerName = name;
    ws.viewerColor = profile.color;
    ws.viewerIcon = profile.icon;
    // The image is never in this message (1 KB at most): only its identifier, accepted if it
    // has the right format AND designates an already verified image of THIS room.
    ws.viewerAvatar = typeof raw?.avatar === 'string' && AVATAR_ID.test(raw.avatar) && roomManager.hasAvatar(roomId, raw.avatar)
      ? raw.avatar
      : null;
    if (!ws.joined) {
      ws.joined = true;
      // The latest events first (the newcomer sees what they missed), then their own arrival,
      // broadcast to everyone.
      ws.send(JSON.stringify({ type: 'history', events: roomManager.getEventHistory(roomId) }));
      announce(roomId, { kind: 'join', viewerId: ws.viewerId, name, color: profile.color });
    } else if (previous !== name) {
      announce(roomId, { kind: 'rename', viewerId: ws.viewerId, name, color: profile.color, previousName: previous });
    }
    // Changing only the colour or the icon does not make a log line.
    broadcastViewers(roomId);
  }

  return { stop };
}

// To call from the HTTP server's "upgrade" handler: checks that the room and the token
// are valid before accepting the WebSocket connection.
export function handleUpgrade(wss, roomManager, request, socket, head) {
  // A network reset during the handshake would emit 'error' on the raw socket, with no
  // listener: same effect as above, the server stopping.
  socket.on('error', () => socket.destroy());

  let url;
  try {
    url = new URL(request.url, 'http://localhost');
  } catch {
    socket.destroy();
    return;
  }
  const match = url.pathname.match(/^\/ws\/([^/]+)$/);
  if (!match) {
    socket.destroy();
    return;
  }
  const roomId = match[1];
  try {
    assertSafeId(roomId, 'roomId');
  } catch {
    socket.destroy();
    return;
  }
  const token = url.searchParams.get('token');
  if (!roomManager.verifyToken(roomId, token)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }
  const rawKey = url.searchParams.get('vk');
  const viewerKey = isViewerKey(rawKey) ? rawKey : null; // an invalid format means "no key"
  wss.handleUpgrade(request, socket, head, (ws) => {
    wss.emit('connection', ws, request, { roomId, viewerKey });
  });
}
