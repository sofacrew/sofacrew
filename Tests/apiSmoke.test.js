import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { makeJpeg } from './helpers/jpeg.js';

// Smoke test of the REAL server: an actual Node process (server/index.js) on temporary
// folders and a free port, never on the user's library or cache (the folders and the
// password come from environment variables, see server/config.js). It keeps in place
// the security guarantees that were checked by hand: authentication, per-IP lock, paths,
// room tokens, errors without a call stack, cleanup at startup, rooms that survive a
// restart.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PASSWORD = 'mot-de-passe-de-test-123';
const MEDIA_A = '0123456789abcdef';
const MEDIA_B = 'fedcba9876543210';

const POSTER_PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exists = (p) => fs.stat(p).then(() => true, () => false);

async function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

let dirs;
let port;
let child;
let base;

async function writeReadyMedia(id, title) {
  const dir = path.join(dirs.cache, id);
  await fs.mkdir(path.join(dir, 'hls'), { recursive: true });
  await fs.writeFile(path.join(dir, 'hls', 'master.m3u8'), '#EXTM3U\n');
  await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify({
    id, title, sourceRelPath: `${title}.mkv`, status: 'ready', durationSeconds: 100,
    hlsMasterPlaylist: 'hls/master.m3u8', audioTracks: [], subtitleTracks: [], fonts: [],
  }));
}

async function startServer() {
  port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      SOFACREW_PORT: String(port),
      SOFACREW_HOST: '127.0.0.1',
      SOFACREW_MEDIA_DIR: dirs.media,
      SOFACREW_CACHE_DIR: dirs.cache,
      SOFACREW_DATA_DIR: dirs.data,
      SOFACREW_POSTERS_DIR: dirs.posters,
      SOFACREW_HOST_PASSWORD: PASSWORD,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const start = Date.now();
  while (!output.includes('Sofacrew listening')) {
    if (child.exitCode !== null) throw new Error(`the server stopped at startup: ${output}`);
    if (Date.now() - start > 15000) throw new Error(`the server did not start: ${output}`);
    await sleep(50);
  }
  child.output = () => output;
}

async function stopServer() {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await new Promise((resolve) => child.once('exit', resolve));
}

async function api(route, { method = 'GET', body, headers = {}, password = PASSWORD, ip } = {}) {
  const res = await fetch(base + route, {
    method,
    headers: {
      ...(password ? { 'x-host-password': password } : {}),
      ...(ip ? { 'X-Forwarded-For': ip } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text, headers: res.headers };
}

beforeAll(async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sofacrew-smoke-'));
  // The cache and the posters live inside a HIDDEN folder, as they do for someone who keeps
  // them in `~/.cache/sofacrew`: Express 5 refuses to send a file by absolute path there
  // (see server/sendFileAt.js), and every media test below would answer 404.
  const hidden = path.join(tmp, '.state');
  dirs = {
    tmp, media: path.join(tmp, 'media'), cache: path.join(hidden, 'cache'), data: path.join(tmp, 'data'),
    posters: path.join(hidden, 'posters'),
  };
  await Promise.all(Object.values(dirs).slice(1).map((d) => fs.mkdir(d, { recursive: true })));
  // A poster placed by hand for the series "Moonfall" (a fake PNG: the magic bytes are
  // enough).
  await fs.writeFile(path.join(dirs.posters, 'Moonfall.png'), POSTER_PNG);
  // A file pretending to be an image: it must be ignored.
  await fs.writeFile(path.join(dirs.posters, 'Intrus.jpg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  await writeReadyMedia(MEDIA_A, 'Moonfall S01E05');
  await writeReadyMedia(MEDIA_B, 'Moonfall S01E06');
  // State left by an abrupt stop: an "in progress" encoding and a folder without a
  // manifest.
  await fs.mkdir(path.join(dirs.cache, 'aaaaaaaaaaaaaaaa'), { recursive: true });
  await fs.writeFile(path.join(dirs.cache, 'aaaaaaaaaaaaaaaa', 'manifest.json'), JSON.stringify({ id: 'aaaaaaaaaaaaaaaa', title: 'Interrupted', sourceRelPath: 'Interrupted.mkv', status: 'processing' }));
  await fs.mkdir(path.join(dirs.cache, 'bbbbbbbbbbbbbbbb', 'hls'), { recursive: true });
  await fs.mkdir(path.join(dirs.cache, '_probe'), { recursive: true });
  await startServer();
}, 30000);

afterAll(async () => {
  await stopServer();
  await fs.rm(dirs.tmp, { recursive: true, force: true });
});

describe('API: authentication', () => {
  it('refuses no password and a wrong password', async () => {
    expect((await api('/api/admin/files', { password: null })).status).toBe(401);
    expect((await api('/api/admin/files', { password: 'faux', ip: '198.51.100.1' })).status).toBe(401);
  });

  it('ignores a password passed in the URL', async () => {
    const res = await api(`/api/admin/files?hostPassword=${PASSWORD}`, { password: null });
    expect(res.status).toBe(401);
  });

  it('accepts the right password', async () => {
    expect((await api('/api/admin/files')).status).toBe(200);
  });

  it('the lock is PER IP: a locked-out stranger does not block the others', async () => {
    const attacker = '203.0.113.50';
    for (let i = 0; i < 10; i += 1) await api('/api/admin/files', { password: 'faux', ip: attacker });
    expect((await api('/api/admin/files', { ip: attacker })).status).toBe(429); // even with the right password
    expect((await api('/api/admin/files', { ip: '198.51.100.77' })).status).toBe(200);
    expect((await api('/api/admin/files')).status).toBe(200);
  });
});

describe('API: errors and headers', () => {
  it('an invalid JSON answers with a generic JSON, with no call stack or disk path', async () => {
    const res = await fetch(`${base}/api/rooms`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{ not json' });
    const text = await res.text();
    expect(res.status).toBe(400);
    expect(JSON.parse(text)).toEqual({ error: 'invalid request' });
    expect(text).not.toMatch(/node_modules|\bat \w|C:\\|\.js:\d+/);
  });

  it('sends the security headers and does not announce the technology', async () => {
    const res = await api('/api/admin/files');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('permissions-policy')).toBe('camera=(), microphone=(), geolocation=()');
    expect(res.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(res.headers.get('x-powered-by')).toBeNull();
  });

  it('the content security policy only covers the console, never the room page', async () => {
    const consolePage = await fetch(`${base}/`);
    expect(consolePage.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(consolePage.headers.get('content-security-policy')).not.toContain('unsafe-eval');
    const roomPage = await fetch(`${base}/room/0123456789abcdef?token=x`);
    expect(roomPage.headers.get('content-security-policy')).toBeNull(); // otherwise the subtitles disappear
  });

  it('loads nothing from another site: the CSP allows no outside source and the fonts are served here', async () => {
    const policy = (await fetch(`${base}/`)).headers.get('content-security-policy');
    expect(policy).not.toMatch(/https?:\/\//);
    expect(policy).toContain("font-src 'self'");
    for (const page of ['/', '/index.html', '/room/0123456789abcdef?token=x']) {
      const html = await (await fetch(`${base}${page}`)).text();
      expect(html).not.toMatch(/googleapis|gstatic|cdn\.|unpkg|jsdelivr/i);
    }
    const css = await (await fetch(`${base}/css/fonts.css`)).text();
    expect(css).not.toMatch(/https?:\/\//);
    const stylesheet = await (await fetch(`${base}/css/styles.css`)).text();
    expect(stylesheet).not.toMatch(/@import|https?:\/\//);
    const font = await fetch(`${base}/vendor/fonts/ibm-plex-sans/ibm-plex-sans-latin-400-normal.woff2`);
    expect(font.status).toBe(200);
    expect(font.headers.get('content-type')).toMatch(/woff2/);
    expect((await font.arrayBuffer()).byteLength).toBeGreaterThan(1000);
    expect((await fetch(`${base}/vendor/fonts/ibm-plex-sans/../../../package.json`)).status).not.toBe(200);
    expect((await fetch(`${base}/vendor/fonts/ibm-plex-sans/nope.woff2`)).status).toBe(404);
  });

  // THIRD_PARTY_NOTICES.md says the licence file of the subtitle renderer is served at this address.
  it('serves the licence file of the subtitle renderer, as the third-party notices promise', async () => {
    const res = await fetch(`${base}/vendor/jassub/COPYRIGHT`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text.length).toBeGreaterThan(1000);
    expect(text).toMatch(/libass|FreeType|HarfBuzz/i);
  });
});

describe('API: paths', () => {
  it('refuses a path that leaves the watched folder', async () => {
    for (const relativePath of ['../../server/index.js', 'a/../../../etc/passwd', '/etc/passwd']) {
      expect((await api('/api/admin/files/encode', { method: 'POST', body: { relativePath } })).status).toBe(400);
    }
    // A backslash separates folders on Windows (so this leaves the folder: refused, 400) but is an
    // ordinary character in a POSIX file name (a file that does not exist inside the folder: 404).
    // Either way nothing outside the watched folder is ever reached.
    const backslashStatus = process.platform === 'win32' ? 400 : 404;
    for (const relativePath of ['..\\..\\config\\config.json', 'C:\\Windows\\win.ini']) {
      expect((await api('/api/admin/files/encode', { method: 'POST', body: { relativePath } })).status).toBe(backslashStatus);
    }
    expect((await api('/api/admin/files/encode', { method: 'POST', body: { relativePath: 'inexistant.mkv' } })).status).toBe(404);
  });

  it('refuses a forged media id', async () => {
    expect((await api('/api/admin/library/watched', { method: 'POST', body: { mediaIds: ['../../etc'], watched: true } })).status).toBe(400);
    expect((await api('/api/admin/media/..%2F..%2Fcache', { method: 'DELETE' })).status).toBe(400);
  });
});

describe('API: rooms, tokens and media access', () => {
  let room;

  it('creates a room on several episodes, refuses duplicates, unknown ones and invalid lists', async () => {
    expect((await api('/api/rooms', { method: 'POST', body: { mediaIds: [MEDIA_A, MEDIA_A] } })).status).toBe(400);
    expect((await api('/api/rooms', { method: 'POST', body: { mediaIds: ['0000000000000000'] } })).status).toBe(400);
    expect((await api('/api/rooms', { method: 'POST', body: { mediaIds: [] } })).status).toBe(400);
    expect((await api('/api/rooms', { method: 'POST', body: { mediaIds: ['../x'] } })).status).toBe(400);
    expect((await api('/api/rooms', { method: 'POST', body: {} })).status).toBe(400);
    const created = await api('/api/rooms', { method: 'POST', body: { mediaIds: [MEDIA_A, MEDIA_B] } });
    expect(created.status).toBe(200);
    room = created.json;
    expect(room.roomId).toMatch(/^[a-f0-9]{16}$/);
    expect(room.token).toMatch(/^[a-f0-9]{32}$/);
  });

  it('requires the right token to read the room, and returns the episode list', async () => {
    expect((await fetch(`${base}/api/rooms/${room.roomId}`)).status).toBe(401);
    expect((await fetch(`${base}/api/rooms/${room.roomId}?token=faux`)).status).toBe(401);
    const info = await (await fetch(`${base}/api/rooms/${room.roomId}?token=${room.token}`)).json();
    expect(info.index).toBe(0);
    expect(info.playlist.map((p) => p.mediaId)).toEqual([MEDIA_A, MEDIA_B]);
    expect(info.playlist[0]).toMatchObject({ season: 1, episode: 5 });
  });

  it('the token opens the episodes of ITS room and no other media', async () => {
    const url = (id, file) => `${base}/media/${id}/${file}?token=${room.token}`;
    const a = await fetch(url(MEDIA_A, 'hls/master.m3u8'));
    expect(a.status).toBe(200);
    expect(a.headers.get('cache-control')).toBe('private, max-age=3600');
    expect((await fetch(url(MEDIA_B, 'hls/master.m3u8'))).status).toBe(200); // 2nd episode of the room
    expect((await fetch(url('aaaaaaaaaaaaaaaa', 'manifest.json'))).status).toBe(403); // media outside the room
    expect((await fetch(`${base}/media/${MEDIA_A}/hls/master.m3u8`)).status).toBe(403); // without a token
    expect((await fetch(`${base}/media/${MEDIA_A}/hls/master.m3u8?token=faux`)).status).toBe(403);
  });

  it('refuses to leave a media\'s folder through the path', async () => {
    // Files that really exist OUTSIDE the folder of MEDIA_A: without them a refusal and a
    // plain "not found" look the same, and the test would pass with no guard at all.
    const inCache = path.join(dirs.cache, 'canary-in-cache.txt');
    const outsideCache = path.join(path.dirname(dirs.cache), 'canary-outside-cache.txt'); // two levels above MEDIA_A's folder
    await fs.writeFile(inCache, 'CANARY-IN-CACHE');
    await fs.writeFile(outsideCache, 'CANARY-OUTSIDE-CACHE');
    // The path of the second file without its drive letter, as a URL path: reached from
    // the media folder by an empty segment ("//"), it is an absolute path.
    const absolute = path.relative(path.parse(outsideCache).root, outsideCache).split(path.sep).join('/');
    // `fetch` would tidy ".." and "%2e%2e" away before sending: raw requests are needed.
    const raw = (rawPath) => new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: `${rawPath}?token=${room.token}` }, (res) => {
        let text = '';
        res.on('data', (d) => { text += d; });
        res.on('end', () => resolve({ status: res.statusCode, text }));
      }).on('error', reject);
    });
    const attempts = [
      `/media/${MEDIA_A}/../canary-in-cache.txt`,
      `/media/${MEDIA_A}/../../canary-outside-cache.txt`,
      `/media/${MEDIA_A}/..%2Fcanary-in-cache.txt`,
      `/media/${MEDIA_A}/..%2f..%2fcanary-outside-cache.txt`,
      `/media/${MEDIA_A}/%2e%2e/%2e%2e/canary-outside-cache.txt`,
      `/media/${MEDIA_A}/%2e%2e%2fcanary-in-cache.txt`,
      `/media/${MEDIA_A}/hls/../../canary-in-cache.txt`,
      `/media/${MEDIA_A}/..%5Ccanary-in-cache.txt`,
      `/media/${MEDIA_A}/${'..%2F'.repeat(8)}${absolute}`,
      `/media/${MEDIA_A}//${absolute}`,
      `/media/${MEDIA_A}/../${MEDIA_B}/hls/master.m3u8`, // another media's file: also out
    ];
    for (const attempt of attempts) {
      const res = await raw(attempt);
      expect([400, 403, 404], attempt).toContain(res.status);
      expect(res.text, attempt).not.toContain('CANARY');
      expect(res.text, attempt).not.toContain('#EXTM3U');
    }
    // The room's other media stays reachable the normal way (the refusals above are not
    // a route that answers nothing).
    expect((await raw(`/media/${MEDIA_B}/hls/master.m3u8`)).status).toBe(200);
    // Nothing after the id: not a file, 404 (no directory listing, no crash).
    expect((await raw(`/media/${MEDIA_A}/`)).status).toBe(404);
    expect((await raw(`/media/${MEDIA_A}`)).status).toBe(404);
  });

  it('serves files whose names hold spaces, accents, "%" and "+" (decoded once, never twice)', async () => {
    // Fonts shipped inside an episode often have such names; the router decodes each
    // segment of the path, and a name must come out exactly as it was written on disk.
    const fontDir = path.join(dirs.cache, MEDIA_A, 'fonts');
    await fs.mkdir(fontDir, { recursive: true });
    const names = ['Noto Sans é.ttf', '100%.ttf', 'a+b.ttf', '%41.ttf'];
    for (const name of names) await fs.writeFile(path.join(fontDir, name), `FONT:${name}`);
    for (const name of names) {
      const res = await fetch(`${base}/media/${MEDIA_A}/fonts/${encodeURIComponent(name)}?token=${room.token}`);
      expect(res.status, name).toBe(200);
      expect(await res.text(), name).toBe(`FONT:${name}`);
    }
  });

  it('posters: the series has its own, served with the room token and to nobody else', async () => {
    const files = (await api('/api/admin/files')).json;
    const group = files.groups.find((g) => g.key === 'moonfall');
    expect(group.poster).toMatch(/^[0-9a-f]{16}$/);
    // The fake image file (a renamed SVG) has no poster.
    expect(files.groups.some((g) => g.key === 'intrus' && g.poster)).toBe(false);

    const info = await (await fetch(`${base}/api/rooms/${room.roomId}?token=${room.token}`)).json();
    expect(info.playlist[0].poster).toBe(group.poster);

    const ok = await fetch(`${base}/poster/${group.poster}?token=${room.token}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toContain('image/png');
    expect(ok.headers.get('cache-control')).toBe('private, max-age=3600');
    expect(Buffer.from(await ok.arrayBuffer()).equals(POSTER_PNG)).toBe(true);

    expect((await fetch(`${base}/poster/${group.poster}`)).status).toBe(403); // without a token
    expect((await fetch(`${base}/poster/${group.poster}?token=faux`)).status).toBe(403);
    expect((await fetch(`${base}/poster/0000000000000000?token=${room.token}`)).status).toBe(403); // not a series of the room
    expect((await fetch(`${base}/poster/..%2F..%2Fconfig%2Fconfig.json?token=${room.token}`)).status).toBe(400);
    expect((await fetch(`${base}/poster/${group.poster}.png?token=${room.token}`)).status).toBe(400);
  });

  it('profile images: upload, read back and per-room isolation', async () => {
    const url = (suffix, token = room.token) => `${base}/api/rooms/${room.roomId}/avatar${suffix}?token=${token}`;
    const post = (body, { type = 'image/jpeg', token } = {}) => fetch(url('', token), { method: 'POST', headers: { 'Content-Type': type }, body });
    const jpeg = makeJpeg(96, 96, { payload: 1500 });

    expect((await post(jpeg, { token: 'faux' })).status).toBe(401); // wrong token: refused before reading the body
    expect((await fetch(`${base}/api/rooms/${room.roomId}/avatar`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: jpeg })).status).toBe(401); // without a token
    expect((await post(jpeg, { type: 'text/html' })).status).toBe(415);
    expect([400, 415]).toContain((await post(jpeg, { type: 'application/json' })).status); // the global JSON reader refuses JPEG bytes
    expect((await post(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).status).toBe(400); // not a JPEG
    expect((await post(makeJpeg(96, 96, { payload: 40_000 }))).status).toBe(413); // more than the body limit
    expect((await post(makeJpeg(4000, 4000))).status).toBe(400); // dimensions refused
    expect((await post(Buffer.alloc(0))).status).toBe(400);

    const ok = await post(jpeg);
    expect(ok.status).toBe(200);
    const { id } = await ok.json();
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    expect((await (await post(jpeg)).json()).id).toBe(id); // same image: same identifier

    const got = await fetch(url(`/${id}`));
    expect(got.status).toBe(200);
    expect(got.headers.get('content-type')).toBe('image/jpeg');
    expect(got.headers.get('cache-control')).toBe('private, max-age=3600');
    expect(got.headers.get('content-security-policy')).toContain('sandbox');
    expect(got.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await got.arrayBuffer()).equals(jpeg)).toBe(true);

    expect((await fetch(url(`/${id}`, 'faux'))).status).toBe(401);
    expect((await fetch(url('/0000000000000000'))).status).toBe(404);
    expect((await fetch(url('/..%2F..%2Fconfig%2Fconfig.json'))).status).toBe(404);
    expect((await fetch(url('/not-an-id'))).status).toBe(404);

    // Another room (another token) does not see this image.
    const other = (await api('/api/rooms', { method: 'POST', body: { mediaId: MEDIA_A } })).json;
    const crossRoom = await fetch(`${base}/api/rooms/${other.roomId}/avatar/${id}?token=${other.token}`);
    expect(crossRoom.status).toBe(404);
    const wrongToken = await fetch(`${base}/api/rooms/${other.roomId}/avatar/${id}?token=${room.token}`);
    expect(wrongToken.status).toBe(401);
    await api(`/api/admin/rooms/${other.roomId}`, { method: 'DELETE' });
  });

  it('locking and kicks: the page, the media, the posters and the profile images follow', async () => {
    const KEY_A = 'a'.repeat(32);
    const KEY_B = 'b'.repeat(32);
    const q = (key) => `token=${room.token}${key ? `&vk=${key}` : ''}`;
    const info = (key) => fetch(`${base}/api/rooms/${room.roomId}?${q(key)}`);
    const media = (key, headers = {}) => fetch(`${base}/media/${MEDIA_A}/hls/master.m3u8?${q(key)}`, { headers });
    const lock = (locked, opts = {}) => api(`/api/admin/rooms/${opts.roomId ?? room.roomId}/lock`, { method: 'POST', body: locked, ...opts });
    const openWs = (key) => new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/${room.roomId}?${q(key)}`);
      const result = { ws, messages: [], code: null };
      ws.on('message', (data) => result.messages.push(JSON.parse(data.toString())));
      ws.on('close', (code) => { result.code = code; });
      ws.on('open', () => resolve(result));
      ws.on('error', reject);
    });

    // A is in the room.
    const a = await openWs(KEY_A);
    await sleep(150);
    expect((await info(KEY_B)).status).toBe(200); // open: everyone gets in

    // Validation of the host routes.
    expect((await lock({ locked: true }, { password: null })).status).toBe(401);
    for (const body of [{}, { locked: 'oui' }, { locked: 1 }, { locked: null }]) expect((await lock(body)).status).toBe(400);
    expect((await lock({ locked: true }, { roomId: '..%2Fx' })).status).toBe(400); // %2F: the client does not normalise it
    expect((await lock({ locked: true }, { roomId: 'ffffffffffffffff' })).status).toBe(404);

    // Locking.
    expect((await lock({ locked: true })).json).toEqual({ locked: true });
    const listed = (await api('/api/admin/rooms')).json.find((r) => r.roomId === room.roomId);
    expect(listed.locked).toBe(true);
    expect(listed.viewerList).toHaveLength(1);

    expect((await info(KEY_A)).status).toBe(200);
    const refused = await info(KEY_B);
    expect(refused.status).toBe(403);
    expect((await refused.json()).error).toMatch(/locked/);
    expect((await info(null)).status).toBe(403);

    // The media files: the token alone is no longer enough (as a parameter and as a header).
    expect((await media(KEY_A)).status).toBe(200);
    expect((await media(null, { 'x-viewer-key': KEY_A })).status).toBe(200);
    expect((await media(KEY_B)).status).toBe(403);
    expect((await media(null)).status).toBe(403);

    // Posters and profile images.
    const group = (await api('/api/admin/files')).json.groups.find((g) => g.key === 'moonfall');
    expect((await fetch(`${base}/poster/${group.poster}?${q(KEY_A)}`)).status).toBe(200);
    expect((await fetch(`${base}/poster/${group.poster}?${q(KEY_B)}`)).status).toBe(403);
    const jpeg = makeJpeg(96, 96, { payload: 900 });
    const upload = (key) => fetch(`${base}/api/rooms/${room.roomId}/avatar?${q(key)}`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: jpeg });
    expect((await upload(KEY_B)).status).toBe(403);
    const accepted = await upload(KEY_A);
    expect(accepted.status).toBe(200);
    const { id } = await accepted.json();
    expect((await fetch(`${base}/api/rooms/${room.roomId}/avatar/${id}?${q(KEY_B)}`)).status).toBe(403);
    expect((await fetch(`${base}/api/rooms/${room.roomId}/avatar/${id}?${q(KEY_A)}`)).status).toBe(200);

    // A stranger's WebSocket is refused, with the reason.
    const stranger = await openWs(KEY_B);
    await sleep(200);
    expect(stranger.code).toBe(4403);
    expect(stranger.messages.find((m) => m.type === 'refused')?.reason).toBe('locked');

    // Kick: validation then effect.
    const kick = (body, opts = {}) => api(`/api/admin/rooms/${opts.roomId ?? room.roomId}/kick`, { method: 'POST', body, ...opts });
    expect((await kick({ viewerId: listed.viewerList[0].viewerId }, { password: null })).status).toBe(401);
    for (const body of [{}, { viewerId: 'abc' }, { viewerId: 1.5 }, { viewerId: null }, { viewerId: [1] }]) expect((await kick(body)).status).toBe(400);
    expect((await kick({ viewerId: 999999 })).status).toBe(404);
    expect((await kick({ viewerId: listed.viewerList[0].viewerId }, { roomId: 'ffffffffffffffff' })).status).toBe(404);
    expect((await kick({ viewerId: listed.viewerList[0].viewerId })).json).toMatchObject({ kicked: true });
    await sleep(200);
    expect(a.code).toBe(4401);
    expect(a.messages.some((m) => m.type === 'kicked')).toBe(true);
    const gone = await info(KEY_A);
    expect(gone.status).toBe(403);
    expect((await gone.json()).error).toMatch(/kicked/);

    // Reopen: newcomers get in, the kicked one stays out.
    expect((await lock({ locked: false })).json).toEqual({ locked: false });
    expect((await info(KEY_B)).status).toBe(200);
    expect((await info(KEY_A)).status).toBe(403);
    expect((await media(KEY_A)).status).toBe(403);
  });

  it('adding episodes to a running room: validation, access, live list, cache protection', async () => {
    const MEDIA_C = 'cccccccccccccccc';
    await writeReadyMedia(MEDIA_C, 'Moonfall S01E07');
    const created = await api('/api/rooms', { method: 'POST', body: { mediaId: MEDIA_A } });
    const r = created.json;
    const add = (body, opts = {}) => api(`/api/admin/rooms/${opts.roomId ?? r.roomId}/episodes`, { method: 'POST', body, ...opts });
    const mediaStatus = async (id) => (await fetch(`${base}/media/${id}/hls/master.m3u8?token=${r.token}`)).status;
    const info = async () => (await fetch(`${base}/api/rooms/${r.roomId}?token=${r.token}`)).json();
    const messages = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/${r.roomId}?token=${r.token}`);
    ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
    await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); });
    await sleep(150);
    try {
      // Outside the room, the media is neither readable with this token nor protected.
      expect(await mediaStatus(MEDIA_C)).toBe(403);

      // Reserved for the host, inputs validated.
      expect((await add({ mediaIds: [MEDIA_C] }, { password: null })).status).toBe(401);
      for (const body of [{}, { mediaIds: [] }, { mediaIds: 'x' }, { mediaIds: [MEDIA_C, MEDIA_C] }, { mediaIds: [MEDIA_C], position: 'milieu' }, { mediaIds: ['../x'] }]) {
        expect((await add(body)).status).toBe(400);
      }
      expect((await add({ mediaIds: [MEDIA_C] }, { roomId: '..%2Fx' })).status).toBe(400);
      expect((await add({ mediaIds: [MEDIA_C] }, { roomId: 'ffffffffffffffff' })).status).toBe(404);
      expect((await add({ mediaIds: ['0000000000000000'] })).status).toBe(400); // unknown
      expect((await add({ mediaIds: ['aaaaaaaaaaaaaaaa'] })).status).toBe(400); // interrupted encoding: not ready
      expect((await add({ mediaIds: [MEDIA_A] })).status).toBe(409); // already in the room
      expect(await mediaStatus(MEDIA_C)).toBe(403); // the refusals added nothing

      // Add: B then C, at the end; playback does not move.
      const done = await add({ mediaIds: [MEDIA_B, MEDIA_C] });
      expect(done.status).toBe(200);
      expect(done.json).toEqual({ added: 2, skipped: 0, total: 3 });
      const after = await info();
      expect(after.playlist.map((p) => p.mediaId)).toEqual([MEDIA_A, MEDIA_B, MEDIA_C]);
      expect(after.index).toBe(0);
      expect(after.mediaId).toBe(MEDIA_A);
      expect(await mediaStatus(MEDIA_C)).toBe(200); // the token now opens this media

      // The connected viewer receives the updated list and the log line, without changing
      // episode.
      await sleep(200);
      const update = messages.find((m) => m.type === 'playlist');
      expect(update.playlist.map((p) => p.mediaId)).toEqual([MEDIA_A, MEDIA_B, MEDIA_C]);
      expect(update.index).toBe(0);
      expect(messages.some((m) => m.type === 'event' && m.event.kind === 'add' && m.event.count === 2)).toBe(true);
      expect(messages.some((m) => m.type === 'media')).toBe(false);

      // The console sees the whole set; an added episode protects its cache.
      expect((await api('/api/admin/rooms')).json.find((x) => x.roomId === r.roomId)).toMatchObject({ total: 3, index: 0, mediaIds: [MEDIA_A, MEDIA_B, MEDIA_C] });
      expect((await api(`/api/admin/media/${MEDIA_C}`, { method: 'DELETE' })).status).toBe(409);

      // Nothing more to add: clear refusal.
      const again = await add({ mediaIds: [MEDIA_B, MEDIA_C] });
      expect(again.status).toBe(409);
      expect(again.json.error).toMatch(/already in the room/);
    } finally {
      ws.close();
      await api(`/api/admin/rooms/${r.roomId}`, { method: 'DELETE' });
      await fs.rm(path.join(dirs.cache, MEDIA_C), { recursive: true, force: true });
    }
  });

  it('posters: the console route requires the host password', async () => {
    const group = (await api('/api/admin/files')).json.groups.find((g) => g.key === 'moonfall');
    expect((await api(`/api/admin/posters/${group.poster}`, { password: null })).status).toBe(401);
    const res = await fetch(`${base}/api/admin/posters/${group.poster}`, { headers: { 'x-host-password': PASSWORD } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('image/png');
    expect((await api('/api/admin/posters/not-a-hash')).status).toBe(404);
  });

  it('deleting the cache of a media used by a room is refused, then allowed once the room is closed', async () => {
    expect((await api(`/api/admin/media/${MEDIA_B}`, { method: 'DELETE' })).status).toBe(409); // 2nd episode: blocked too
    expect((await api(`/api/admin/rooms/${room.roomId}`, { method: 'DELETE' })).json).toEqual({ closed: true });
    expect((await api(`/api/admin/media/${MEDIA_B}`, { method: 'DELETE' })).status).toBe(200);
    expect(await exists(path.join(dirs.cache, MEDIA_B))).toBe(false);
    await writeReadyMedia(MEDIA_B, 'Moonfall S01E06'); // put back for what follows
  });
});

describe('Server: robustness', () => {
  it('survives a malformed WebSocket frame sent with a valid token', async () => {
    const { json } = await api('/api/rooms', { method: 'POST', body: { mediaId: MEDIA_A } });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/${json.roomId}?token=${json.token}`);
    ws.on('error', () => {});
    await new Promise((resolve) => ws.on('open', resolve));
    ws.send(Buffer.from([0xff, 0xfe, 0xfd]), { binary: false });
    await sleep(400);
    expect(child.exitCode).toBeNull();
    expect((await api('/api/admin/files')).status).toBe(200);
    await api(`/api/admin/rooms/${json.roomId}`, { method: 'DELETE' });
  });

  it('at startup: an interrupted encoding becomes an error, an orphan folder is deleted, _probe stays', async () => {
    const { json } = await api('/api/admin/files');
    const interrupted = json.files.find((f) => f.mediaId === 'aaaaaaaaaaaaaaaa');
    expect(interrupted.status).toBe('error');
    expect(interrupted.manifest.error).toMatch(/interrupted/i);
    expect(await exists(path.join(dirs.cache, 'bbbbbbbbbbbbbbbb'))).toBe(false);
    expect(await exists(path.join(dirs.cache, '_probe'))).toBe(true);
  });

  it('a route error does not cost the server', async () => {
    expect((await api('/api/admin/files/encode-batch', { method: 'POST', body: { relativePaths: 'not a list' } })).status).toBe(400);
    expect((await api('/api/admin/queue/cancel', { method: 'POST', body: {} })).status).toBe(400);
    expect(child.exitCode).toBeNull();
  });
});

describe('Resuming where you left off', () => {
  it('a room closed mid-episode remembers the position; the next room resumes there', async () => {
    const first = (await api('/api/rooms', { method: 'POST', body: { mediaId: MEDIA_A } })).json;
    expect(first.resumedAt).toBeNull();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/${first.roomId}?token=${first.token}`);
    ws.on('error', () => {});
    await new Promise((resolve) => ws.on('open', resolve));
    ws.send(JSON.stringify({ type: 'pause', positionSeconds: 50 })); // 50 % of 100 s
    await sleep(200);
    ws.close();
    await api(`/api/admin/rooms/${first.roomId}`, { method: 'DELETE' });
    await sleep(500);

    const listed = (await api('/api/admin/files')).json.files.find((f) => f.mediaId === MEDIA_A);
    expect(listed.progressSeconds).toBe(50);

    const second = (await api('/api/rooms', { method: 'POST', body: { mediaId: MEDIA_A } })).json;
    expect(second.resumedAt).toBe(50);
    const room = (await api('/api/admin/rooms')).json.find((r) => r.roomId === second.roomId);
    expect(room).toMatchObject({ paused: true });
    expect(Math.round(room.positionSeconds)).toBe(50);
    await api(`/api/admin/rooms/${second.roomId}`, { method: 'DELETE' });
  });

  it('an episode left after 90% is marked watched and has no resume position any more', async () => {
    const room = (await api('/api/rooms', { method: 'POST', body: { mediaIds: [MEDIA_A, MEDIA_B] } })).json;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/${room.roomId}?token=${room.token}`);
    ws.on('error', () => {});
    await new Promise((resolve) => ws.on('open', resolve));
    ws.send(JSON.stringify({ type: 'pause', positionSeconds: 95 }));
    await sleep(150);
    ws.send(JSON.stringify({ type: 'goto', index: 1 }));
    await sleep(600);
    ws.close();
    const file = (await api('/api/admin/files')).json.files.find((f) => f.mediaId === MEDIA_A);
    expect(file.watched).toBe(true);
    expect(file.watchedHow).toBe('auto');
    expect(file.progressSeconds).toBeNull();
    await api(`/api/admin/rooms/${room.roomId}`, { method: 'DELETE' });
  });
});

describe('Server: rooms survive a restart', () => {
  it('same link, same episode, paused, after an abrupt stop', async () => {
    const created = (await api('/api/rooms', { method: 'POST', body: { mediaIds: [MEDIA_A, MEDIA_B] } })).json;
    const roomsFile = path.join(dirs.data, 'rooms.json');
    for (let i = 0; i < 40 && !(await exists(roomsFile)); i += 1) await sleep(100);
    // A next episode then a pause: the saved state is no longer that of the creation.
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/${created.roomId}?token=${created.token}`);
    ws.on('error', () => {});
    await new Promise((resolve) => ws.on('open', resolve));
    ws.send(JSON.stringify({ type: 'goto', index: 1 }));
    await sleep(200);
    ws.send(JSON.stringify({ type: 'pause', positionSeconds: 42 }));
    await sleep(1600); // write delayed by one second
    ws.close();

    await stopServer(); // abrupt stop: no clean shutdown
    await startServer();

    const info = await fetch(`${base}/api/rooms/${created.roomId}?token=${created.token}`);
    expect(info.status).toBe(200);
    expect((await info.json())).toMatchObject({ index: 1, mediaId: MEDIA_B });
    const listed = (await api('/api/admin/rooms')).json.find((r) => r.roomId === created.roomId);
    expect(listed).toMatchObject({ index: 1, total: 2, paused: true });
    expect(Math.round(listed.positionSeconds)).toBe(42);
    // The earlier token stays valid for the media, a fake one does not.
    expect((await fetch(`${base}/media/${MEDIA_B}/hls/master.m3u8?token=${created.token}`)).status).toBe(200);
    expect((await fetch(`${base}/api/rooms/${created.roomId}?token=faux`)).status).toBe(401);
  }, 30000);

  it('the saved file contains no host password', async () => {
    const saved = await fs.readFile(path.join(dirs.data, 'rooms.json'), 'utf8');
    expect(saved).not.toContain(PASSWORD);
  });

  it('the server log contains neither a password nor a room token', async () => {
    const log = child.output();
    expect(log).not.toContain(PASSWORD);
    expect(log).not.toMatch(/token=[a-f0-9]{16,}/);
    expect(log).not.toMatch(/\b[a-f0-9]{32}\b/);
  });
});
