import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import { WebSocketServer } from 'ws';

import { config } from './config.js';
import { assertSafeId, resolveWithin } from './paths.js';
import { sendFileAt } from './sendFileAt.js';
import { listReadyMedia, listAllMedia, getMediaManifest, deleteMedia } from './mediaLibrary.js';
import { createTranscodeQueue } from './transcode/transcodeQueue.js';
import { computeMediaId } from './transcode/transcodeJob.js';
import { listSourceFiles } from './sourceFiles.js';
import { createRoomManager, MAX_PLAYLIST_LENGTH } from './rooms/roomManager.js';
import { createRoomStore } from './rooms/roomStore.js';
import { attachRoomWebSocket, handleUpgrade, WS_MAX_PAYLOAD_BYTES } from './rooms/wsHandler.js';
import { createAttemptLimiter } from './security/attemptLimiter.js';
import { repairCacheAtStartup } from './cacheMaintenance.js';
import { parseEpisodeName } from './library/episodeName.js';
import { createLibraryState } from './library/libraryState.js';
import { isNewFile, hasReachedEnd, resumePosition } from './library/classify.js';
import { groupLibrary } from './library/groups.js';
import { startWatchedTracker } from './library/watchedTracker.js';
import { createPosterStore, posterHash } from './library/posters.js';
import { AVATAR_MAX_BYTES, AVATAR_ID } from './rooms/avatarImages.js';
import { isViewerKey } from '../client/js/viewerKey.js';

fs.mkdirSync(config.mediaDir, { recursive: true });
fs.mkdirSync(config.cacheDir, { recursive: true });
fs.mkdirSync(config.dataDir, { recursive: true });

// Library memory (watched episodes), loaded before accepting any request.
const libraryState = createLibraryState({
  filePath: path.join(config.dataDir, 'library.json'),
  log: console.log,
});
await libraryState.load();

// Safety net: a rejected promise nobody awaits must not stop the server (and so all
// the rooms). We log and carry on.
process.on('unhandledRejection', (reason) => {
  console.error(`[error] unhandled promise rejection: ${reason?.message || reason}`);
});

// Puts the cache back in shape before accepting any request (interrupted encodings,
// orphan folders): the queue is empty at this point.
await repairCacheAtStartup(config.cacheDir, { log: console.log });

const CONTENT_TYPES = {
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.m4s': 'video/iso.segment',
  '.jpg': 'image/jpeg',
  '.mp4': 'video/mp4',
  '.ass': 'text/plain; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

// Every async route goes through this wrapper. Express 5 already hands a rejected promise
// to the error handler (Express 4 did not: an exception such as a locked file on Windows
// stopped the whole server), so the wrapper is now a plain safeguard: the rule stays
// explicit and does not depend on the framework version.
const asyncHandler = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

const app = express();
app.disable('x-powered-by'); // do not announce the stack
// Behind Caddy (same machine, bind on 127.0.0.1): without this, req.ip is always
// Caddy's address, so all internet visitors share the same password-failure counter.
// 'loopback': X-Forwarded-For is only trusted if it comes from the loopback, i.e.
// from Caddy which always rewrites it (checked: a header forged by the client is
// overwritten). The setting is configurable (SOFACREW_TRUST_PROXY, see trustProxy.js) for
// a proxy that is not on the loopback address, e.g. another container.
app.set('trust proxy', config.trustProxy);

// Security headers. The room link carries the token in the URL: the strict referrer
// policy keeps it from leaking to a third party if a link is ever followed from a room page.
// The pages load nothing from another site (the fonts are served from here too).
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  // Sofacrew never needs the camera, the microphone or the location, and no other site has
  // any business embedding or opening its pages or media.
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  next();
});

app.use(express.json({ limit: '64kb' }));
// Content security policy for the CONSOLE only: it is the page that keeps the host
// password in the browser, so a script injection there would be serious. Not on the
// room page: tested, it makes the subtitles disappear (JASSUB falls back to a path
// that uses eval, which this policy forbids).
const CONSOLE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: blob:", // blob: : the console's posters are fetched with the password in a header
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');
app.get(['/', '/index.html'], (_req, res, next) => {
  res.setHeader('Content-Security-Policy', CONSOLE_CSP);
  next();
});

app.use(express.static(path.join(config.rootDir, 'client')));
app.use('/vendor/hlsjs', express.static(path.join(config.rootDir, 'node_modules/hls.js/dist')));
app.use('/vendor/jassub', express.static(path.join(config.rootDir, 'node_modules/jassub/dist')));
// IBM Plex, served from here rather than from a font service (which would learn when each
// viewer opens a page). Fonts never change for a given version: cache them for a week.
for (const family of ['ibm-plex-sans', 'ibm-plex-mono']) {
  app.use(`/vendor/fonts/${family}`, express.static(path.join(config.rootDir, 'node_modules/@fontsource', family, 'files'), { maxAge: '7d' }));
}

// Saving rooms to disk: a server restart (update, window closed) no longer kills the
// links already shared. Clients reconnect by themselves; playback resumes paused.
const roomStore = createRoomStore({ filePath: path.join(config.dataDir, 'rooms.json'), log: console.log });
const saveRooms = () => roomStore.requestSave(() => roomManager.snapshotAll());

// An episode being left (switch to the next one, room closed or expired):
//  - if it had reached 90 % it counts as watched (at the end of an episode the room's
//    position resets to zero, the periodic tracking would no longer see it);
//  - otherwise, if it was watched for at least 30 s, its position is remembered so as
//    to resume where we stopped in the next room.
async function markIfFinished({ mediaId, positionSeconds }) {
  try {
    const duration = (await getMediaManifest(config.cacheDir, mediaId)).durationSeconds || 0;
    if (hasReachedEnd(positionSeconds, duration)) {
      if (libraryState.setWatched([mediaId], true, 'auto') > 0) {
        console.log(`[library] episode marked watched (end reached before moving on): ${mediaId}`);
      }
      libraryState.setProgress(mediaId, null);
    } else {
      const resume = resumePosition(positionSeconds, duration);
      if (resume !== null) libraryState.setProgress(mediaId, resume);
    }
  } catch { /* manifest missing: nothing to remember */ }
}

const roomManager = createRoomManager({
  inviteTokenLength: config.inviteTokenLength,
  onChange: saveRooms,
  onMediaLeft: markIfFinished,
});

// Series posters: `posters/` folder filled by hand (library/posters.js).
const posters = createPosterStore({
  manualDir: config.postersDir,
  cacheDir: config.cacheDir,
  onLog: console.log,
});

const restoredRooms = await roomStore.load();
for (const saved of restoredRooms) {
  roomManager.createRoom(saved.items, { ...saved, restored: true });
}
if (restoredRooms.length > 0) console.log(`[rooms] ${restoredRooms.length} room(s) restored from disk (paused, waiting for their viewers)`);

// "Host" gate: reserved for the host (library + room creation). Invited friends never
// need this password, only the room link (which carries its own token, checked
// separately further down).
// Constant-time comparison: a `===` exits at the first differing byte and leaks the
// length/prefix through timing.
function timingSafeEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA); // same cost, no early exit
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

// The port is open to the internet: without a limit, the host password can be brute
// forced. 10 failures per IP over 10 minutes, then 429.
const FAILED_ATTEMPT_LIMIT = 10;
const failedAttempts = createAttemptLimiter({ limit: FAILED_ATTEMPT_LIMIT, windowMs: 10 * 60 * 1000 });
setInterval(() => failedAttempts.sweep(), 10 * 60 * 1000).unref();

// The password only travels in the x-host-password header, never in the URL (which
// ends up in the browser history and in proxy logs).
function requireHostPassword(req, res, next) {
  const ip = req.ip || req.socket.remoteAddress || 'inconnue';
  if (failedAttempts.isLocked(ip)) {
    return res.status(429).json({ error: 'too many attempts, try again later' });
  }
  const provided = req.get('x-host-password');
  if (!timingSafeEquals(provided, config.hostPassword)) {
    const count = failedAttempts.registerFailure(ip);
    console.warn(`[security] host password refused from ${ip} (${count}/${FAILED_ATTEMPT_LIMIT})`);
    return res.status(401).json({ error: 'wrong host password' });
  }
  failedAttempts.clear(ip);
  next();
}

app.get('/api/media', requireHostPassword, asyncHandler(async (_req, res) => {
  res.json(await listReadyMedia(config.cacheDir));
}));

// The episodes of a room from media ids: each one must be a valid id, exist and be
// ready (throws otherwise). Used to create a room and to add episodes to a running
// room.
async function readyItems(ids) {
  const items = [];
  for (const id of ids) {
    assertSafeId(id, 'mediaId');
    const manifest = await getMediaManifest(config.cacheDir, id);
    if (manifest.status !== 'ready') throw new Error('media is not ready yet');
    items.push({ mediaId: id, title: manifest.title });
  }
  return items;
}

// The list of a room's episodes as the page receives it: title, series, season,
// number and poster (id of the /poster/:hash route, or null). Sent when the page
// opens and broadcast again when the host adds episodes.
async function playlistFor(room) {
  await posters.ensureFresh();
  return room.items.map(({ mediaId, title }) => {
    const { series, seriesKey, season, episode } = parseEpisodeName(title);
    return { mediaId, title, series, season, episode, poster: seriesKey ? posters.hashFor(seriesKey) : null };
  });
}

// Creates a room on one episode (mediaId) or several (mediaIds, in playing order).
// Each episode must be ready; a duplicate is refused.
app.post('/api/rooms', requireHostPassword, asyncHandler(async (req, res) => {
  const { mediaId, mediaIds } = req.body || {};
  const ids = Array.isArray(mediaIds) ? mediaIds : [mediaId];
  if (ids.length === 0 || ids.length > MAX_PLAYLIST_LENGTH || new Set(ids).size !== ids.length) {
    return res.status(400).json({ error: `mediaIds must contain 1 to ${MAX_PLAYLIST_LENGTH} episodes, without duplicates` });
  }
  let items;
  try {
    items = await readyItems(ids);
  } catch {
    return res.status(400).json({ error: 'invalid, unknown or not ready mediaId' });
  }
  // First episode already started: the room starts (paused) where we left off.
  const resumedAt = libraryState.getProgress(items[0].mediaId);
  const room = roomManager.createRoom(items, { positionSeconds: resumedAt ?? 0 });
  console.log(`[admin] room created: ${room.roomId} (${items.length} episode${items.length > 1 ? 's' : ''}${resumedAt ? `, resumes at ${resumedAt} s` : ''})`);
  res.json({ roomId: room.roomId, token: room.token, resumedAt });
}));

// --- Administration API (host only) ---

app.get('/api/admin/media', requireHostPassword, asyncHandler(async (_req, res) => {
  res.json(await listAllMedia(config.cacheDir, { withSize: true }));
}));

app.delete('/api/admin/media/:id', requireHostPassword, asyncHandler(async (req, res) => {
  let id;
  try {
    id = assertSafeId(req.params.id, 'mediaId');
  } catch {
    return res.status(400).json({ error: 'invalid mediaId' });
  }
  if (roomManager.hasRoomForMedia(id)) {
    return res.status(409).json({ error: 'a room uses this media: close it before deleting the cache' });
  }
  // Deleting the cache of a media the queue is currently writing would break the
  // running encoding (and, on Windows, fails on open files).
  if (transcodeQueue.isMediaBusy(id)) {
    return res.status(409).json({ error: 'an encoding uses this media: cancel it first' });
  }
  console.log(`[admin] transcoded cache deleted: ${id}`);
  await deleteMedia(config.cacheDir, id);
  res.json({ deleted: id });
}));

// Cancelling a queue job (encoding or previews): when running, ffmpeg is killed and
// the partial cache deleted; when waiting, the job is simply removed.
app.post('/api/admin/queue/cancel', requireHostPassword, (req, res) => {
  const { relativePath } = req.body || {};
  if (typeof relativePath !== 'string' || !relativePath) {
    return res.status(400).json({ error: 'relativePath is missing' });
  }
  const cancelled = transcodeQueue.cancel(relativePath);
  if (!cancelled) return res.status(404).json({ error: 'this file has no queued or running job' });
  console.log(`[admin] cancelled (${cancelled === 'current' ? 'running' : 'queued'}): ${relativePath}`);
  res.json({ cancelled });
});

app.post('/api/admin/queue/cancel-all', requireHostPassword, (_req, res) => {
  const result = transcodeQueue.cancelAll();
  console.log(`[admin] whole queue cancelled (running: ${result.current ? 'yes' : 'no'}, waiting: ${result.pending})`);
  res.json(result);
});

// Unified view of the watched folder: every file placed on disk, with its encoding
// state. An encoded file whose source was removed also appears (orphan), otherwise it
// would become invisible and unmanageable.
app.get('/api/admin/files', requireHostPassword, asyncHandler(async (_req, res) => {
  const [sources, manifests] = await Promise.all([
    listSourceFiles(config.mediaDir),
    listAllMedia(config.cacheDir, { withSize: true }),
  ]);
  const manifestById = new Map(manifests.map((m) => [m.id, m]));
  const queueState = transcodeQueue.getState();
  const pending = new Set(queueState.pending);
  const now = Date.now();

  // Grouping by series and "watched" / "new" state: computed here so the console only
  // has to display (see library/).
  const libraryInfo = (mediaId, fileName, createdAt) => {
    const watchedInfo = libraryState.watchedInfo(mediaId);
    return {
      ...parseEpisodeName(fileName),
      createdAt: createdAt ?? null,
      watched: Boolean(watchedInfo),
      watchedAt: watchedInfo?.at ?? null,
      watchedHow: watchedInfo?.how ?? null,
      progressSeconds: libraryState.getProgress(mediaId),
      isNew: isNewFile({ createdAt, watched: Boolean(watchedInfo), now }),
    };
  };

  const files = sources.map((file) => {
    const mediaId = computeMediaId(file.relativePath);
    const manifest = manifestById.get(mediaId) || null;
    manifestById.delete(mediaId);
    const isCurrent = queueState.current?.relativePath === file.relativePath;
    return {
      ...file,
      ...libraryInfo(mediaId, file.fileName, file.createdAt),
      mediaId,
      encoded: manifest?.status === 'ready',
      status: isCurrent ? 'processing'
        : pending.has(file.relativePath) ? 'queued'
          : manifest?.status || 'none',
      phase: isCurrent ? queueState.current.phase : null,
      progress: isCurrent ? queueState.current.progress : null,
      etaSeconds: isCurrent ? queueState.current.etaSeconds : null,
      manifest,
      hasSource: true,
    };
  });

  // What remains are the manifests without a source file: encoded, source deleted.
  for (const manifest of manifestById.values()) {
    files.push({
      relativePath: manifest.sourceRelPath,
      fileName: manifest.sourceRelPath,
      sizeBytes: null,
      modifiedAt: Date.parse(manifest.updatedAt) || 0,
      ...libraryInfo(manifest.id, path.basename(manifest.sourceRelPath || ''), null),
      mediaId: manifest.id,
      encoded: manifest.status === 'ready',
      status: manifest.status,
      phase: null,
      progress: null,
      etaSeconds: null,
      manifest,
      hasSource: false,
    });
  }

  await posters.ensureFresh();
  const groups = groupLibrary(files).map((group) => ({ ...group, poster: posters.hashFor(group.key) }));
  res.json({ files, groups, queue: queueState });
}));

// Checks that a file can be queued for encoding and queues it. Returns
// { status, body } (HTTP status and response body), never an exception.
function requestEncode(relativePath) {
  if (typeof relativePath !== 'string' || !relativePath) {
    return { status: 400, body: { error: 'relativePath is missing' } };
  }
  let sourcePath;
  try {
    sourcePath = resolveWithin(config.mediaDir, relativePath);
  } catch {
    return { status: 400, body: { error: 'path outside the watched folder' } };
  }
  if (!fs.existsSync(sourcePath)) {
    return { status: 404, body: { error: 'file not found' } };
  }
  if (roomManager.hasRoomForMedia(computeMediaId(relativePath))) {
    return { status: 409, body: { error: 'a room uses this media: close it before re-encoding it' } };
  }
  return { status: 200, body: transcodeQueue.enqueue(relativePath) };
}

// Manual trigger of an encoding (no encoding is automatic).
app.post('/api/admin/files/encode', requireHostPassword, (req, res) => {
  const { status, body } = requestEncode((req.body || {}).relativePath);
  res.status(status).json(body);
});

// Several files at once (e.g. "Encode the new ones"). Each file is checked like a
// single encoding; one refusal does not prevent the others.
const MAX_BATCH = 200;
app.post('/api/admin/files/encode-batch', requireHostPassword, (req, res) => {
  const { relativePaths } = req.body || {};
  if (!Array.isArray(relativePaths) || relativePaths.length === 0 || relativePaths.length > MAX_BATCH) {
    return res.status(400).json({ error: `relativePaths must contain 1 to ${MAX_BATCH} files` });
  }
  let queued = 0;
  const skipped = [];
  for (const relativePath of relativePaths) {
    const { status, body } = requestEncode(relativePath);
    if (status === 200 && body.queued) queued += 1;
    else skipped.push({ relativePath: typeof relativePath === 'string' ? relativePath : null, reason: body.error || body.reason });
  }
  res.json({ queued, skipped });
});

// Marks episodes as watched / unwatched (the host's choice, on top of the automatic
// marking at 90 %). mediaIds: valid media ids, at most MAX_BATCH.
app.post('/api/admin/library/watched', requireHostPassword, (req, res) => {
  const { mediaIds, watched } = req.body || {};
  if (!Array.isArray(mediaIds) || mediaIds.length === 0 || mediaIds.length > MAX_BATCH || typeof watched !== 'boolean') {
    return res.status(400).json({ error: `mediaIds (1 to ${MAX_BATCH}) and watched (boolean) are required` });
  }
  try {
    mediaIds.forEach((id) => assertSafeId(id, 'mediaId'));
  } catch {
    return res.status(400).json({ error: 'invalid mediaId' });
  }
  const changed = libraryState.setWatched(mediaIds, watched, 'manual');
  console.log(`[library] ${changed} episode(s) marked ${watched ? 'watched' : 'unwatched'} (manual)`);
  res.json({ changed });
});

// Completion of an already encoded media, without re-encoding: missing timeline
// previews and chapters (`force` regenerates the previews). Like encoding, never
// automatic: the host triggers it.
app.post('/api/admin/files/previews', requireHostPassword, asyncHandler(async (req, res) => {
  const { relativePath } = req.body || {};
  if (typeof relativePath !== 'string' || !relativePath) {
    return res.status(400).json({ error: 'relativePath is missing' });
  }
  let sourcePath;
  try {
    sourcePath = resolveWithin(config.mediaDir, relativePath);
  } catch {
    return res.status(400).json({ error: 'path outside the watched folder' });
  }
  if (!fs.existsSync(sourcePath)) {
    return res.status(404).json({ error: 'source file not found' });
  }
  const mediaId = computeMediaId(relativePath);
  const manifest = await getMediaManifest(config.cacheDir, mediaId).catch(() => null);
  if (manifest?.status !== 'ready') {
    return res.status(409).json({ error: 'this file is not encoded yet: encode it first' });
  }
  if (roomManager.hasRoomForMedia(mediaId)) {
    return res.status(409).json({ error: 'a room uses this media: close it before generating previews' });
  }
  res.json(transcodeQueue.enqueuePreviews(relativePath, { force: (req.body || {}).force === true }));
}));

// Queues the previews of all encoded media that do not have any yet (except media
// used by a room, as for the single one).
app.post('/api/admin/files/previews-all', requireHostPassword, asyncHandler(async (_req, res) => {
  const [sources, manifests] = await Promise.all([
    listSourceFiles(config.mediaDir),
    listAllMedia(config.cacheDir),
  ]);
  const missing = new Set(manifests.filter((m) => m.status === 'ready' && (!m.thumbnails || m.chapters === undefined)).map((m) => m.id));
  let queued = 0;
  for (const file of sources) {
    const mediaId = computeMediaId(file.relativePath);
    if (!missing.has(mediaId) || roomManager.hasRoomForMedia(mediaId)) continue;
    if (transcodeQueue.enqueuePreviews(file.relativePath).queued) queued += 1;
  }
  res.json({ queued });
}));

// Queues all files not yet transcoded.
app.post('/api/admin/files/encode-all', requireHostPassword, asyncHandler(async (_req, res) => {
  const [sources, manifests] = await Promise.all([
    listSourceFiles(config.mediaDir),
    listAllMedia(config.cacheDir),
  ]);
  const readyIds = new Set(manifests.filter((m) => m.status === 'ready').map((m) => m.id));
  let queued = 0;
  for (const file of sources) {
    if (readyIds.has(computeMediaId(file.relativePath))) continue;
    if (transcodeQueue.enqueue(file.relativePath).queued) queued += 1;
  }
  res.json({ queued });
}));

app.get('/api/admin/rooms', requireHostPassword, (_req, res) => {
  res.json(roomManager.listRooms()); // the title is that of the current episode
});

// Locks or reopens a room (Rooms tab of the console). Locked: nobody new gets in;
// those already in can come back (their browser is recognised).
app.post('/api/admin/rooms/:roomId/lock', requireHostPassword, (req, res) => {
  let roomId;
  try {
    roomId = assertSafeId(req.params.roomId, 'roomId');
  } catch {
    return res.status(400).json({ error: 'invalid roomId' });
  }
  const { locked } = req.body || {};
  if (typeof locked !== 'boolean') return res.status(400).json({ error: 'locked must be true or false' });
  const state = roomManager.setLocked(roomId, locked);
  if (state === null) return res.status(404).json({ error: 'room not found' });
  console.log(`[admin] room ${roomId} ${state ? 'locked' : 'reopened'}`);
  res.json({ locked: state });
});

// Kicks a connected viewer: they are disconnected and their browser cannot come back.
// The viewerId comes from the rooms list; it only designates a viewer of THIS room.
app.post('/api/admin/rooms/:roomId/kick', requireHostPassword, (req, res) => {
  let roomId;
  try {
    roomId = assertSafeId(req.params.roomId, 'roomId');
  } catch {
    return res.status(400).json({ error: 'invalid roomId' });
  }
  const { viewerId } = req.body || {};
  if (!Number.isInteger(viewerId)) return res.status(400).json({ error: 'invalid viewerId' });
  const result = roomManager.kickViewer(roomId, viewerId);
  if (!result.ok) return res.status(404).json({ error: result.reason });
  console.log(`[admin] viewer ${viewerId} kicked from room ${roomId}`);
  res.json({ kicked: true, name: result.name });
});

// Adds ready episodes to a RUNNING room, at the end (default) or right after the
// current episode. Those already in it are dropped. The current episode and playback
// do not move; viewers receive the updated list (`playlist` message).
const ADD_REFUSALS = {
  'already in the room': 'these episodes are already in the room',
  'room full': `a room cannot exceed ${MAX_PLAYLIST_LENGTH} episodes`,
};
app.post('/api/admin/rooms/:roomId/episodes', requireHostPassword, asyncHandler(async (req, res) => {
  let roomId;
  try {
    roomId = assertSafeId(req.params.roomId, 'roomId');
  } catch {
    return res.status(400).json({ error: 'invalid roomId' });
  }
  const { mediaIds, position = 'end' } = req.body || {};
  if (!Array.isArray(mediaIds) || mediaIds.length === 0 || mediaIds.length > MAX_PLAYLIST_LENGTH || new Set(mediaIds).size !== mediaIds.length) {
    return res.status(400).json({ error: `mediaIds must contain 1 to ${MAX_PLAYLIST_LENGTH} episodes, without duplicates` });
  }
  if (position !== 'end' && position !== 'next') return res.status(400).json({ error: 'position must be "end" or "next"' });
  const room = roomManager.getRoom(roomId);
  if (!room) return res.status(404).json({ error: 'room not found' });

  let items;
  try {
    items = await readyItems(mediaIds);
  } catch {
    return res.status(400).json({ error: 'invalid, unknown or not ready mediaId' });
  }
  const result = roomManager.addItems(roomId, items, { position });
  if (!result.ok) {
    // The room may have closed while the manifests were being read.
    if (result.reason === 'unknown room') return res.status(404).json({ error: 'room not found' });
    return res.status(409).json({ error: ADD_REFUSALS[result.reason] || 'cannot add episodes' });
  }
  console.log(`[admin] room ${roomId}: ${result.added} episode${result.added > 1 ? 's' : ''} added (${position === 'next' ? 'after the current episode' : 'at the end'}, ${result.skipped} already present, ${result.total} in total)`);
  roomManager.broadcast(roomId, { type: 'playlist', index: room.index, playlist: await playlistFor(room) });
  res.json({ added: result.added, skipped: result.skipped, total: result.total });
}));

app.delete('/api/admin/rooms/:roomId', requireHostPassword, (req, res) => {
  let roomId;
  try {
    roomId = assertSafeId(req.params.roomId, 'roomId');
  } catch {
    return res.status(400).json({ error: 'invalid roomId' });
  }
  console.log(`[admin] room ${roomId} force-closed`);
  const closed = roomManager.closeRoom(roomId);
  res.json({ closed });
});

// Browser key (client/js/viewerKey.js): header for the page's requests, `vk` parameter
// for those that a tag or a worker cannot sign with a header. An invalid format means
// "no key".
function viewerKeyOf(req) {
  const raw = req.get('x-viewer-key') || req.query.vk;
  return isViewerKey(raw) ? raw : null;
}

// Sentences shown to the refused person (the page displays them as they are).
const REFUSED_MESSAGES = {
  kicked: 'you were kicked from this room',
  locked: 'this room is locked: ask the host to reopen it',
};

// A locked room, or a kicked browser, opens NOTHING: neither the info page, nor the
// media files, nor the posters and profile images. Without that, the lock would only
// cut the sync and let them watch the episode without it.
function refuseIfNotAdmitted(req, res, roomId) {
  const verdict = roomManager.admission(roomId, viewerKeyOf(req));
  if (verdict.ok) return false;
  res.status(403).json({ error: REFUSED_MESSAGES[verdict.reason] || 'access denied' });
  return true;
}

app.get('/api/rooms/:roomId', asyncHandler(async (req, res) => {
  let roomId;
  try {
    roomId = assertSafeId(req.params.roomId, 'roomId');
  } catch {
    return res.status(400).json({ error: 'invalid roomId' });
  }
  if (!roomManager.verifyToken(roomId, req.query.token)) {
    return res.status(401).json({ error: 'invalid token' });
  }
  if (refuseIfNotAdmitted(req, res, roomId)) return;
  const room = roomManager.getRoom(roomId);
  if (!room) return res.status(404).json({ error: 'room not found' });
  try {
    const manifest = await getMediaManifest(config.cacheDir, room.mediaId);
    // The list of episodes (title, season, number) and the current one: the player uses
    // it for the panel list and to load the media when the room changes episode.
    const playlist = await playlistFor(room);
    res.json({ roomId, mediaId: room.mediaId, index: room.index, playlist, manifest });
  } catch {
    res.status(404).json({ error: 'media not found' });
  }
}));

// Profile images ("your own image"): the browser shrinks the image to a 96x96 JPEG
// and sends it here; the server re-checks it (see rooms/avatarImages.js), keeps it IN
// MEMORY for the life of the room, never on disk, and serves it to the room's other
// viewers. The room token is checked before reading the body.
const avatarUploads = createAttemptLimiter({ limit: 30, windowMs: 10 * 60 * 1000 });
setInterval(() => avatarUploads.sweep(), 10 * 60 * 1000).unref();

function requireRoomToken(req, res, next) {
  let roomId;
  try {
    roomId = assertSafeId(req.params.roomId, 'roomId');
  } catch {
    return res.status(400).json({ error: 'invalid roomId' });
  }
  if (!roomManager.verifyToken(roomId, req.get('x-room-token') || req.query.token)) {
    return res.status(401).json({ error: 'invalid token' });
  }
  if (refuseIfNotAdmitted(req, res, roomId)) return;
  req.roomId = roomId;
  next();
}

app.post('/api/rooms/:roomId/avatar', requireRoomToken, express.raw({ type: 'image/jpeg', limit: AVATAR_MAX_BYTES }), (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'inconnue';
  if (avatarUploads.isLocked(ip)) return res.status(429).json({ error: 'too many uploads, try again later' });
  avatarUploads.registerFailure(ip); // the limiter counts every upload here, accepted or not
  if (!Buffer.isBuffer(req.body)) return res.status(415).json({ error: 'image/jpeg expected' });
  const result = roomManager.addAvatar(req.roomId, req.body);
  if (!result.ok) return res.status(400).json({ error: result.reason });
  console.log(`[avatars] image accepted for room ${req.roomId} (${req.body.length} bytes)`);
  res.json({ id: result.id });
});

app.get('/api/rooms/:roomId/avatar/:id', requireRoomToken, (req, res) => {
  const bytes = AVATAR_ID.test(req.params.id) ? roomManager.getAvatar(req.roomId, req.params.id) : null;
  if (!bytes) return res.status(404).send('image not found');
  res.set({
    'Content-Type': 'image/jpeg',
    // The id is the content fingerprint: this image never changes.
    'Cache-Control': 'private, max-age=3600',
    // Defence on top of the global nosniff: even opened alone in a tab, nothing runs.
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Content-Length': String(bytes.length),
  });
  res.end(bytes);
});

app.get('/room/:roomId', (_req, res) => {
  sendFileAt(res, path.join(config.rootDir, 'client', 'room.html'));
});

// Serves a media's HLS segments, subtitles and fonts by id. Two checks on every
// request: the path can never leave the cache folder of this id, and the supplied
// token must match an active room for THIS specific media (no access to the file
// without going through a room link).
app.get('/media/:id/*path', (req, res) => {
  let filePath;
  let id;
  try {
    id = assertSafeId(req.params.id, 'mediaId');
    // Express 5 hands a wildcard over as an array of decoded segments (an encoded "%2F"
    // stays inside ONE segment). Joined back, it is the same string resolveWithin has
    // always checked; anything that is not an array throws and is refused below.
    filePath = resolveWithin(path.join(config.cacheDir, id), req.params.path.join('/'));
  } catch {
    return res.status(400).send('invalid path');
  }
  // A room's token gives access to the episodes of ITS room, never to another media.
  const token = req.get('x-room-token') || req.query.token;
  if (!roomManager.roomAllowsMedia(token, id, viewerKeyOf(req))) {
    return res.status(403).send('invalid token for this media');
  }
  const ext = path.extname(filePath).toLowerCase();
  if (CONTENT_TYPES[ext]) res.type(CONTENT_TYPES[ext]);
  // An episode's segments, fonts, subtitles and sheets do not change during the life of
  // a room (re-encoding or deleting a media used by a room is refused). One hour of cache
  // avoids a revalidation request per segment on every jump; "private" because the URL
  // carries the room token.
  sendFileAt(res, filePath, { cacheControl: false, headers: { 'Cache-Control': 'private, max-age=3600' } }, (err) => {
    if (err && !res.headersSent) res.status(404).send('file not found');
  });
});

// Series posters. The image served is always the verified copy in the cache (magic
// bytes, bounded size), never a file read at random from the disk; the id in the URL is
// a hash of the series, never a path.
const POSTER_HASH = /^[0-9a-f]{16}$/;

function sendPoster(res, hash) {
  const poster = POSTER_HASH.test(hash) ? posters.getByHash(hash) : null;
  if (!poster) return res.status(404).send('poster not found');
  res.type(poster.contentType);
  // "private": a room's URL carries its token.
  sendFileAt(res, poster.file, { cacheControl: false, headers: { 'Cache-Control': 'private, max-age=3600' } }, (err) => {
    if (err && !res.headersSent) res.status(404).send('poster not found');
  });
}

// Console (host password in the header: the page fetches the image with fetch).
app.get('/api/admin/posters/:hash', requireHostPassword, asyncHandler(async (req, res) => {
  await posters.ensureFresh();
  sendPoster(res, req.params.hash);
}));

// Room page: the token gives access to the posters of the series of ITS room, no other.
app.get('/poster/:hash', asyncHandler(async (req, res) => {
  const hash = req.params.hash;
  if (!POSTER_HASH.test(hash)) return res.status(400).send('invalid identifier');
  const room = roomManager.findRoomByToken(req.get('x-room-token') || req.query.token);
  const allowed = room?.items.some((item) => {
    const { seriesKey } = parseEpisodeName(item.title);
    return seriesKey && posterHash(seriesKey) === hash;
  });
  if (!allowed) return res.status(403).send('invalid token for this poster');
  if (!roomManager.admission(room.roomId, viewerKeyOf(req)).ok) return res.status(403).send('access denied');
  await posters.ensureFresh();
  sendPoster(res, hash);
}));

// Last safety net of the routes: an error (invalid JSON, handler exception) answers
// with a generic JSON. Without it, Express sends its default page with the full call
// stack (disk paths included) to the visitor, authenticated or not. The log keeps the
// detail, never the full URL (the room token appears in it as a parameter).
app.use((err, req, res, _next) => {
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
  console.error(`[error] ${req.method} ${req.path}: ${err.message}`);
  if (res.headersSent) return;
  res.status(status).json({ error: status === 500 ? 'internal error' : 'invalid request' });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD_BYTES });
attachRoomWebSocket(wss, roomManager, { onLog: console.log });
server.on('upgrade', (request, socket, head) => handleUpgrade(wss, roomManager, request, socket, head));

const transcodeQueue = createTranscodeQueue({
  mediaDir: config.mediaDir,
  cacheDir: config.cacheDir,
  onLog: console.log,
});

// A room that reaches 90 % of an episode marks it "watched" in the library.
startWatchedTracker({
  listRooms: () => roomManager.listRooms(),
  getDurationSeconds: async (mediaId) => (await getMediaManifest(config.cacheDir, mediaId)).durationSeconds || 0,
  markWatched: (mediaId) => libraryState.setWatched([mediaId], true, 'auto') > 0,
  onMarked: (mediaId) => {
    libraryState.setProgress(mediaId, null);
    console.log(`[library] episode marked watched (90% reached in a room): ${mediaId}`);
  },
  // Position remembered every 30 s during playback: an abrupt server stop does not lose
  // the place we were at.
  onProgress: ({ mediaId, positionSeconds, durationSeconds }) => {
    const resume = resumePosition(positionSeconds, durationSeconds);
    if (resume !== null) libraryState.setProgress(mediaId, resume);
  },
});

// During playback, the position advances without any message being sent: it is saved
// every 15 s so that a restart resumes at the right place.
setInterval(() => {
  if (roomManager.listRooms().some((room) => !room.paused)) saveRooms();
}, 15_000).unref();

// Writes the pending changes before quitting (clean shutdown).
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    Promise.all([libraryState.flush(), roomStore.flush(() => roomManager.snapshotAll())]).finally(() => process.exit(0));
  });
}

server.listen(config.port, config.host, () => {
  console.log(`Sofacrew listening on http://${config.host}:${config.port}`);
  console.log(`Watched folder: ${config.mediaDir}`);
  console.log(`Transcoding cache: ${config.cacheDir}`);
});
