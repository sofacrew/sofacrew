import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { createRoomManager } from '../server/rooms/roomManager.js';
import { attachRoomWebSocket, handleUpgrade, WS_MAX_PAYLOAD_BYTES } from '../server/rooms/wsHandler.js';
import { makeJpeg } from './helpers/jpeg.js';

// Integration test of the REAL WebSocket handler (real http server on a free loopback
// port, real ws clients). It keeps in place the fix for the crash: a malformed frame
// coming from a client with a valid token stopped the whole server.

const open = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (predicate, timeoutMs = 2000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true;
    await sleep(10);
  }
  return predicate();
};

async function startServer(options = {}, { managerOptions = {}, items = 'media-test' } = {}) {
  const roomManager = createRoomManager(managerOptions);
  const room = roomManager.createRoom(items);
  const logs = [];
  const server = http.createServer();
  const wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD_BYTES });
  const handler = attachRoomWebSocket(wss, roomManager, { onLog: (m) => logs.push(m), ...options });
  server.on('upgrade', (req, socket, head) => handleUpgrade(wss, roomManager, req, socket, head));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const ctx = { roomManager, room, logs, port: server.address().port, server, wss, handler };
  open.push(ctx);
  return ctx;
}

async function connect(ctx, { token = ctx.room.token, clientOptions, viewerKey } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${ctx.port}/ws/${ctx.room.roomId}?token=${token}${viewerKey ? `&vk=${viewerKey}` : ''}`, clientOptions);
  const messages = [];
  const state = { closeCode: null };
  ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
  ws.on('close', (code) => { state.closeCode = code; });
  ws.on('error', () => {});
  await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); });
  open.push({ ws });
  return { ws, messages, state };
}

afterEach(async () => {
  for (const item of open.splice(0)) {
    if (item.ws) item.ws.terminate();
    if (item.handler) item.handler.stop();
    if (item.wss) item.wss.close();
    if (item.server) item.server.close();
  }
});

describe('wsHandler: robustness', () => {
  it("survives an invalid UTF-8 text frame (before: the whole server stopped)", async () => {
    const ctx = await startServer();
    const bad = await connect(ctx);
    bad.ws.send(Buffer.from([0xff, 0xfe, 0xfd]), { binary: false });
    expect(await waitFor(() => bad.state.closeCode !== null)).toBe(true);

    // The server is still running: another viewer can connect and receive the state.
    const good = await connect(ctx);
    expect(await waitFor(() => good.messages.some((m) => m.type === 'state'))).toBe(true);
    expect(ctx.logs.some((l) => l.includes('connection error'))).toBe(true);
  });

  it('closes (1009) a message bigger than the limit without processing it', async () => {
    const ctx = await startServer();
    const client = await connect(ctx);
    client.ws.send('x'.repeat(WS_MAX_PAYLOAD_BYTES + 1));
    expect(await waitFor(() => client.state.closeCode !== null)).toBe(true);
    expect(client.state.closeCode).toBe(1009);
    const other = await connect(ctx);
    expect(await waitFor(() => other.messages.length > 0)).toBe(true);
  });

  it('refuses the connection with a wrong token', async () => {
    const ctx = await startServer();
    await expect(connect(ctx, { token: 'faux-token' })).rejects.toBeDefined();
    expect(ctx.roomManager.countClients(ctx.room.roomId)).toBe(0);
  });

  it('ignores an invalid JSON without cutting the connection', async () => {
    const ctx = await startServer();
    const client = await connect(ctx);
    client.ws.send('{ not json');
    await sleep(150);
    expect(client.state.closeCode).toBeNull();
    client.ws.send(JSON.stringify({ type: 'play', positionSeconds: 5 }));
    expect(await waitFor(() => client.messages.some((m) => m.type === 'state' && m.paused === false))).toBe(true);
  });

  it('broadcasts play/pause/seek to all the viewers of the room', async () => {
    const ctx = await startServer();
    const a = await connect(ctx);
    const b = await connect(ctx);
    a.ws.send(JSON.stringify({ type: 'seek', positionSeconds: 42 }));
    expect(await waitFor(() => b.messages.some((m) => m.type === 'state' && m.positionSeconds === 42))).toBe(true);
  });
});

describe('wsHandler: ghost connections', () => {
  it("cuts a client that no longer answers pings and fixes the viewer counter", async () => {
    const ctx = await startServer({ heartbeatIntervalMs: 40 });
    const normal = await connect(ctx);
    const ghost = await connect(ctx, { clientOptions: { autoPong: false } });
    expect(ctx.roomManager.countClients(ctx.room.roomId)).toBe(2);

    expect(await waitFor(() => ghost.state.closeCode !== null, 1500)).toBe(true);
    expect(await waitFor(() => ctx.roomManager.countClients(ctx.room.roomId) === 1)).toBe(true);
    expect(normal.state.closeCode).toBeNull(); // the normal client stays connected
  });
});

describe('wsHandler: rate limit', () => {
  it('closes (1008) a connection that exceeds the allowed rate', async () => {
    const ctx = await startServer({ rateLimit: { limit: 5, windowMs: 5000 } });
    const spam = await connect(ctx);
    for (let i = 0; i < 12; i += 1) spam.ws.send(JSON.stringify({ type: 'seek', positionSeconds: i }));
    expect(await waitFor(() => spam.state.closeCode !== null)).toBe(true);
    expect(spam.state.closeCode).toBe(1008);
  });

  it('lets normal use through', async () => {
    const ctx = await startServer({ rateLimit: { limit: 5, windowMs: 5000 } });
    const client = await connect(ctx);
    for (let i = 0; i < 4; i += 1) client.ws.send(JSON.stringify({ type: 'seek', positionSeconds: i }));
    await sleep(150);
    expect(client.state.closeCode).toBeNull();
  });
});

describe('wsHandler: reference position (resync)', () => {
  it('sends a tick during playback and nothing when the room is paused', async () => {
    const ctx = await startServer({ tickIntervalMs: 30 });
    const client = await connect(ctx);

    client.ws.send(JSON.stringify({ type: 'play', positionSeconds: 10 }));
    expect(await waitFor(() => client.messages.some((m) => m.type === 'tick'))).toBe(true);
    const tick = client.messages.find((m) => m.type === 'tick');
    expect(tick.positionSeconds).toBeGreaterThanOrEqual(10);

    client.ws.send(JSON.stringify({ type: 'pause', positionSeconds: 20 }));
    await waitFor(() => client.messages.some((m) => m.type === 'state' && m.paused === true));
    const before = client.messages.filter((m) => m.type === 'tick').length;
    await sleep(200);
    expect(client.messages.filter((m) => m.type === 'tick').length).toBe(before);
  });

  it('sends no tick to a room without viewers', async () => {
    const ctx = await startServer({ tickIntervalMs: 20 });
    let sent = 0;
    const original = ctx.roomManager.broadcast;
    ctx.roomManager.broadcast = (...args) => { if (args[1]?.type === 'tick') sent += 1; return original(...args); };
    ctx.roomManager.applyRoomAction(ctx.room.roomId, { type: 'play', positionSeconds: 0 });
    await sleep(150);
    expect(sent).toBe(0);
  });
});

describe('wsHandler: profiles (colour and icon)', () => {
  const hello = (client, extra) => client.ws.send(JSON.stringify({ type: 'hello', name: 'Sam', ...extra }));
  const lastViewers = (client) => client.messages.filter((m) => m.type === 'viewers').pop()?.viewers;
  const events = (client) => client.messages.filter((m) => m.type === 'event').map((m) => m.event);

  it('broadcasts the chosen profile to all viewers', async () => {
    const ctx = await startServer();
    const a = await connect(ctx);
    const b = await connect(ctx);
    hello(a, { color: 'lilac', icon: 'ninja' });
    expect(await waitFor(() => lastViewers(b)?.some((v) => v.name === 'Sam'))).toBe(true);
    expect(lastViewers(b).find((v) => v.name === 'Sam')).toEqual({ name: 'Sam', color: 'lilac', icon: 'ninja', avatar: null });
  });

  it('without a profile: default colour drawn from the name, two letters', async () => {
    const ctx = await startServer();
    const a = await connect(ctx);
    hello(a, {});
    expect(await waitFor(() => lastViewers(a)?.some((v) => v.name === 'Sam'))).toBe(true);
    const sam = lastViewers(a).find((v) => v.name === 'Sam');
    expect(sam.icon).toBeNull();
    expect(sam.color).toMatch(/^[a-z]+$/);
  });

  it('a colour or an icon outside the list never leaves the server', async () => {
    const ctx = await startServer();
    const a = await connect(ctx);
    const b = await connect(ctx);
    hello(a, { color: '#ff0000', icon: '<script>alert(1)</script>' });
    expect(await waitFor(() => lastViewers(b)?.some((v) => v.name === 'Sam'))).toBe(true);
    const sam = lastViewers(b).find((v) => v.name === 'Sam');
    expect(sam.icon).toBeNull();
    expect(sam.color).not.toContain('#');
    const everything = JSON.stringify(b.messages);
    expect(everything).not.toContain('<script>');
    expect(everything).not.toContain('#ff0000');
  });

  it('the log events carry the colour of their author', async () => {
    const ctx = await startServer();
    const a = await connect(ctx);
    hello(a, { color: 'pink' });
    expect(await waitFor(() => events(a).some((e) => e.kind === 'join' && e.color === 'pink'))).toBe(true);
    a.ws.send(JSON.stringify({ type: 'play', positionSeconds: 3 }));
    expect(await waitFor(() => events(a).some((e) => e.kind === 'play' && e.color === 'pink'))).toBe(true);
  });

  it('changing only the colour updates the badges without a log line', async () => {
    const ctx = await startServer();
    const a = await connect(ctx);
    hello(a, { color: 'pink' });
    await waitFor(() => events(a).some((e) => e.kind === 'join'));
    await waitFor(() => lastViewers(a)?.some((v) => v.name === 'Sam'));
    const before = events(a).length;
    hello(a, { color: 'cyan', icon: 'robot' });
    expect(await waitFor(() => lastViewers(a)?.some((v) => v.color === 'cyan' && v.icon === 'robot'))).toBe(true);
    expect(events(a).length).toBe(before);
  });

  it('still always sends the list of names (player opened before the update)', async () => {
    const ctx = await startServer();
    const a = await connect(ctx);
    hello(a, { color: 'pink' });
    expect(await waitFor(() => a.messages.some((m) => m.type === 'viewers' && Array.isArray(m.names) && m.names.includes('Sam')))).toBe(true);
  });
});

describe('wsHandler: locked room and kicked viewers', () => {
  const KEY_A = 'a'.repeat(32);
  const KEY_B = 'b'.repeat(32);
  const hello = (client, name) => client.ws.send(JSON.stringify({ type: 'hello', name }));
  const events = (client) => client.messages.filter((m) => m.type === 'event').map((m) => m.event);

  it('a locked room refuses a new browser: reason, code 4403, nothing recorded', async () => {
    const ctx = await startServer();
    const sam = await connect(ctx, { viewerKey: KEY_A });
    hello(sam, 'Sam');
    await waitFor(() => events(sam).some((e) => e.kind === 'join'));
    ctx.roomManager.setLocked(ctx.room.roomId, true);

    const stranger = await connect(ctx, { viewerKey: KEY_B });
    expect(await waitFor(() => stranger.state.closeCode !== null)).toBe(true);
    expect(stranger.state.closeCode).toBe(4403);
    expect(stranger.messages.find((m) => m.type === 'refused')).toEqual({ type: 'refused', reason: 'locked' });
    expect(stranger.messages.some((m) => m.type === 'state')).toBe(false); // it received nothing from the room
    expect(ctx.roomManager.countClients(ctx.room.roomId)).toBe(1);
    expect(events(sam).some((e) => e.name === 'Guest')).toBe(false); // no arrival in the log
  });

  it('a browser without a key, or with a malformed key, is refused in a locked room', async () => {
    const ctx = await startServer();
    ctx.roomManager.setLocked(ctx.room.roomId, true);
    for (const viewerKey of [undefined, 'pas-une-cle', 'A'.repeat(32), `${'a'.repeat(31)}%0A`]) {
      const c = await connect(ctx, { viewerKey });
      expect(await waitFor(() => c.state.closeCode !== null)).toBe(true);
      expect(c.state.closeCode).toBe(4403);
    }
    expect(ctx.roomManager.countClients(ctx.room.roomId)).toBe(0);
  });

  it('the one who was there can come back after a drop', async () => {
    const ctx = await startServer();
    const sam = await connect(ctx, { viewerKey: KEY_A });
    await waitFor(() => sam.messages.some((m) => m.type === 'state'));
    ctx.roomManager.setLocked(ctx.room.roomId, true);
    sam.ws.terminate();
    await waitFor(() => ctx.roomManager.countClients(ctx.room.roomId) === 0);

    const back = await connect(ctx, { viewerKey: KEY_A });
    expect(await waitFor(() => back.messages.some((m) => m.type === 'state'))).toBe(true);
    expect(back.state.closeCode).toBeNull();
  });

  it('reopening the room lets people in again', async () => {
    const ctx = await startServer();
    ctx.roomManager.setLocked(ctx.room.roomId, true);
    ctx.roomManager.setLocked(ctx.room.roomId, false);
    const c = await connect(ctx, { viewerKey: KEY_B });
    expect(await waitFor(() => c.messages.some((m) => m.type === 'state'))).toBe(true);
  });

  it('a kicked viewer receives "kicked", is cut (4401) and the others see it in the log', async () => {
    const ctx = await startServer();
    const sam = await connect(ctx, { viewerKey: KEY_A });
    const lou = await connect(ctx, { viewerKey: KEY_B });
    hello(sam, 'Sam');
    hello(lou, 'Lou');
    await waitFor(() => events(lou).filter((e) => e.kind === 'join').length === 2);

    const viewerId = ctx.roomManager.listRooms()[0].viewerList.find((v) => v.name === 'Sam').viewerId;
    expect(ctx.roomManager.kickViewer(ctx.room.roomId, viewerId)).toEqual({ ok: true, name: 'Sam' });

    expect(await waitFor(() => sam.state.closeCode !== null)).toBe(true);
    expect(sam.state.closeCode).toBe(4401);
    expect(sam.messages.some((m) => m.type === 'kicked')).toBe(true);
    expect(await waitFor(() => events(lou).some((e) => e.kind === 'kick' && e.name === 'Sam'))).toBe(true);
    expect(await waitFor(() => ctx.roomManager.countClients(ctx.room.roomId) === 1)).toBe(true);
  });

  it('closing the room warns each viewer ("closed") then cuts them (4410), with no other message after', async () => {
    const ctx = await startServer();
    const sam = await connect(ctx, { viewerKey: KEY_A });
    const lou = await connect(ctx, { viewerKey: KEY_B });
    await waitFor(() => sam.messages.some((m) => m.type === 'state') && lou.messages.some((m) => m.type === 'state'));

    expect(ctx.roomManager.closeRoom(ctx.room.roomId)).toBe(true);

    for (const viewer of [sam, lou]) {
      expect(await waitFor(() => viewer.state.closeCode !== null)).toBe(true);
      expect(viewer.state.closeCode).toBe(4410);
      expect(viewer.messages.at(-1)).toEqual({ type: 'closed' }); // the last message is the announcement
    }
  });

  it('a kicked viewer who comes back is refused (4401), even if the room is open', async () => {
    const ctx = await startServer();
    const sam = await connect(ctx, { viewerKey: KEY_A });
    await waitFor(() => sam.messages.some((m) => m.type === 'state'));
    const viewerId = ctx.roomManager.listRooms()[0].viewerList[0].viewerId;
    ctx.roomManager.kickViewer(ctx.room.roomId, viewerId);
    await waitFor(() => sam.state.closeCode !== null);

    const again = await connect(ctx, { viewerKey: KEY_A });
    expect(await waitFor(() => again.state.closeCode !== null)).toBe(true);
    expect(again.state.closeCode).toBe(4401);
    expect(again.messages.find((m) => m.type === 'refused')).toEqual({ type: 'refused', reason: 'kicked' });
  });
});

describe('wsHandler: profile image', () => {
  const hello = (client, extra) => client.ws.send(JSON.stringify({ type: 'hello', name: 'Sam', ...extra }));
  const lastViewers = (client) => client.messages.filter((m) => m.type === 'viewers').pop()?.viewers;

  it('an image identifier of the room is broadcast to the viewers', async () => {
    const ctx = await startServer();
    const { id } = ctx.roomManager.addAvatar(ctx.room.roomId, makeJpeg(96, 96, { payload: 300 }));
    const a = await connect(ctx);
    const b = await connect(ctx);
    hello(a, { avatar: id });
    expect(await waitFor(() => lastViewers(b)?.some((v) => v.name === 'Sam' && v.avatar === id))).toBe(true);
  });

  it('an unknown, malformed or other-room identifier becomes null', async () => {
    const ctx = await startServer();
    const other = ctx.roomManager.createRoom('media-autre');
    const foreign = ctx.roomManager.addAvatar(other.roomId, makeJpeg(96, 96, { payload: 500 })).id;
    const a = await connect(ctx);
    const viewersCount = () => a.messages.filter((m) => m.type === 'viewers').length;
    for (const avatar of ['0123456789abcdef', foreign, '../../etc/passwd', '<img src=x>', 42, {}, ['x'], '', null]) {
      const before = viewersCount();
      hello(a, { avatar });
      expect(await waitFor(() => viewersCount() > before)).toBe(true);
      // After EACH message (not only the last one): the refused identifier never gets out.
      expect(lastViewers(a).find((v) => v.name === 'Sam').avatar).toBeNull();
    }
    expect(JSON.stringify(a.messages)).not.toContain('<img');
  });

  it('removing the image (avatar: null) removes it for everyone', async () => {
    const ctx = await startServer();
    const { id } = ctx.roomManager.addAvatar(ctx.room.roomId, makeJpeg(96, 96, { payload: 300 }));
    const a = await connect(ctx);
    hello(a, { avatar: id });
    await waitFor(() => lastViewers(a)?.some((v) => v.avatar === id));
    hello(a, { avatar: null });
    expect(await waitFor(() => lastViewers(a)?.every((v) => v.avatar === null))).toBe(true);
  });
});

describe('wsHandler: names and log', () => {
  const hello = (client, name) => client.ws.send(JSON.stringify({ type: 'hello', name }));
  const events = (client) => client.messages.filter((m) => m.type === 'event').map((m) => m.event);

  it("announces the arrival, with the cleaned name, to all the viewers", async () => {
    const ctx = await startServer();
    const a = await connect(ctx);
    hello(a, 'Alex');
    expect(await waitFor(() => events(a).some((e) => e.kind === 'join' && e.name === 'Alex'))).toBe(true);

    const b = await connect(ctx);
    hello(b, '  Sam\u202e  ');
    expect(await waitFor(() => events(a).some((e) => e.kind === 'join' && e.name === 'Sam'))).toBe(true);
  });

  it('gives the default name to an empty or invalid name', async () => {
    const ctx = await startServer();
    const a = await connect(ctx);
    hello(a, '\u200b\u200b');
    expect(await waitFor(() => events(a).some((e) => e.kind === 'join' && e.name === 'Guest'))).toBe(true);
  });

  it('logs pause, play and jump with the name of whoever acts', async () => {
    const ctx = await startServer();
    const alex = await connect(ctx);
    const sam = await connect(ctx);
    hello(alex, 'Alex');
    hello(sam, 'Sam');
    await waitFor(() => events(alex).filter((e) => e.kind === 'join').length === 2);

    sam.ws.send(JSON.stringify({ type: 'play', positionSeconds: 10 }));
    await waitFor(() => events(alex).some((e) => e.kind === 'play'));
    sam.ws.send(JSON.stringify({ type: 'pause', positionSeconds: 277 }));
    await waitFor(() => events(alex).some((e) => e.kind === 'pause'));
    const pause = events(alex).find((e) => e.kind === 'pause');
    expect(pause).toMatchObject({ name: 'Sam', positionSeconds: 277 });
    expect(pause).not.toHaveProperty('viewerId');

    alex.ws.send(JSON.stringify({ type: 'seek', positionSeconds: 600 }));
    await waitFor(() => events(sam).some((e) => e.kind === 'seek'));
    expect(events(sam).find((e) => e.kind === 'seek')).toMatchObject({ name: 'Alex', positionSeconds: 600, fromSeconds: 277 });
  });

  it("does not record a play on a room already playing nor a pause on a room already paused", async () => {
    const ctx = await startServer();
    const a = await connect(ctx);
    hello(a, 'Alex');
    await waitFor(() => events(a).some((e) => e.kind === 'join'));
    a.ws.send(JSON.stringify({ type: 'pause', positionSeconds: 0 })); // already paused
    a.ws.send(JSON.stringify({ type: 'play', positionSeconds: 5 }));
    a.ws.send(JSON.stringify({ type: 'play', positionSeconds: 6 })); // already playing
    await sleep(200);
    expect(events(a).filter((e) => e.kind === 'pause')).toHaveLength(0);
    expect(events(a).filter((e) => e.kind === 'play')).toHaveLength(1);
  });

  it('a burst of jumps makes a single log line', async () => {
    const ctx = await startServer();
    const a = await connect(ctx);
    hello(a, 'Alex');
    await waitFor(() => events(a).some((e) => e.kind === 'join'));
    for (let i = 1; i <= 8; i += 1) a.ws.send(JSON.stringify({ type: 'seek', positionSeconds: i * 10 }));
    await sleep(250);
    const seeks = events(a).filter((e) => e.kind === 'seek');
    const ids = new Set(seeks.map((e) => e.id));
    expect(ids.size).toBe(1); // same line, updated
    expect(seeks.at(-1).positionSeconds).toBe(80);
  });

  it("does not record a jump that does not move the room: a slow browser's echo is not a gesture", async () => {
    // Reported defect: after "Alex skipped the intro", each friend appeared in the log with
    // "jumped to 2:25" although they had touched nothing. Their browser was sending back the
    // jump it received (the target not being loaded, the anti-echo guard had expired).
    const ctx = await startServer();
    const alex = await connect(ctx);
    const alice = await connect(ctx);
    hello(alex, 'Alex');
    hello(alice, 'Alice');
    await waitFor(() => events(alex).filter((e) => e.kind === 'join').length === 2);

    alex.ws.send(JSON.stringify({ type: 'seek', positionSeconds: 145, via: 'skip-intro' }));
    await waitFor(() => events(alice).some((e) => e.kind === 'seek'));
    const statesBefore = alice.messages.filter((m) => m.type === 'state').length;

    // Alice's echo: the position is the room's, to within a few tenths.
    alice.ws.send(JSON.stringify({ type: 'seek', positionSeconds: 145.3 }));
    await waitFor(() => alice.messages.filter((m) => m.type === 'state').length > statesBefore);
    await sleep(200);

    const seekEvents = events(alex).filter((e) => e.kind === 'seek');
    expect(seekEvents.map((e) => e.name)).toEqual(['Alex']);
    expect(seekEvents[0].via).toBe('skip-intro');
  });

  it("still records a real viewer jump, even a short one (at least one second)", async () => {
    const ctx = await startServer();
    const alex = await connect(ctx);
    const sam = await connect(ctx);
    hello(alex, 'Alex');
    hello(sam, 'Sam');
    await waitFor(() => events(alex).filter((e) => e.kind === 'join').length === 2);

    alex.ws.send(JSON.stringify({ type: 'seek', positionSeconds: 100 }));
    await waitFor(() => events(sam).some((e) => e.kind === 'seek' && e.name === 'Alex'));
    await sleep(3200); // outside the window for merging the same viewer's jumps
    sam.ws.send(JSON.stringify({ type: 'seek', positionSeconds: 105 }));
    expect(await waitFor(() => events(alex).some((e) => e.kind === 'seek' && e.name === 'Sam'))).toBe(true);
  }, 10000);

  it("only accepts the known jump reasons (skipping the intro)", async () => {
    const ctx = await startServer();
    const a = await connect(ctx);
    hello(a, 'Alex');
    await waitFor(() => events(a).some((e) => e.kind === 'join'));
    a.ws.send(JSON.stringify({ type: 'seek', positionSeconds: 184, via: 'skip-intro' }));
    await waitFor(() => events(a).some((e) => e.kind === 'seek'));
    expect(events(a).find((e) => e.kind === 'seek').via).toBe('skip-intro');

    const b = await connect(ctx);
    hello(b, 'Sam');
    await sleep(3200); // outside the merge window
    b.ws.send(JSON.stringify({ type: 'seek', positionSeconds: 300, via: '<script>' }));
    await waitFor(() => events(b).some((e) => e.kind === 'seek' && e.name === 'Sam'));
    expect(events(b).find((e) => e.kind === 'seek' && e.name === 'Sam')).not.toHaveProperty('via');
  }, 10000);

  it("sends the recent history to the newcomer, and their own arrival to everyone", async () => {
    const ctx = await startServer();
    const a = await connect(ctx);
    hello(a, 'Alex');
    await waitFor(() => events(a).some((e) => e.kind === 'join'));
    a.ws.send(JSON.stringify({ type: 'play', positionSeconds: 12 }));
    await waitFor(() => events(a).some((e) => e.kind === 'play'));

    const late = await connect(ctx);
    hello(late, 'Léa');
    expect(await waitFor(() => late.messages.some((m) => m.type === 'history'))).toBe(true);
    const history = late.messages.find((m) => m.type === 'history').events;
    expect(history.map((e) => e.kind)).toEqual(['join', 'play']); // what it missed, without its own arrival
    expect(await waitFor(() => events(late).some((e) => e.kind === 'join' && e.name === 'Léa'))).toBe(true);
  });

  it('announces the departure, and a name change', async () => {
    const ctx = await startServer();
    const a = await connect(ctx);
    const b = await connect(ctx);
    hello(a, 'Alex');
    hello(b, 'Sam');
    await waitFor(() => events(a).filter((e) => e.kind === 'join').length === 2);
    hello(b, 'Samuel');
    expect(await waitFor(() => events(a).some((e) => e.kind === 'rename' && e.name === 'Samuel' && e.previousName === 'Sam'))).toBe(true);
    b.ws.close();
    expect(await waitFor(() => events(a).some((e) => e.kind === 'leave' && e.name === 'Samuel'))).toBe(true);
  });

  it('lists the names of the connected viewers', async () => {
    const ctx = await startServer();
    const a = await connect(ctx);
    const b = await connect(ctx);
    hello(a, 'Alex');
    hello(b, 'Sam');
    expect(await waitFor(() => a.messages.some((m) => m.type === 'viewers' && m.names?.includes('Alex') && m.names.includes('Sam')))).toBe(true);
  });

  it("a viewer without a name is not announced on arrival (old client), but their actions are", async () => {
    const ctx = await startServer();
    const watcher = await connect(ctx);
    hello(watcher, 'Alex');
    const anonymous = await connect(ctx);
    await waitFor(() => events(watcher).some((e) => e.kind === 'join'));
    anonymous.ws.send(JSON.stringify({ type: 'play', positionSeconds: 3 }));
    await waitFor(() => events(watcher).some((e) => e.kind === 'play'));
    expect(events(watcher).find((e) => e.kind === 'play').name).toBe('Guest');
  });
});

describe('wsHandler: episodes of a room', () => {
  const EPISODES = [
    { mediaId: 'ep1', title: 'Moonfall S01E03' },
    { mediaId: 'ep2', title: 'Moonfall S01E04' },
    { mediaId: 'ep3', title: 'Moonfall S01E05' },
  ];
  const setup = () => startServer({}, { managerOptions: { countdownMs: 60 }, items: EPISODES });
  const of = (client, type) => client.messages.filter((m) => m.type === type);

  it('sends the current episode and the size of the list as soon as it connects', async () => {
    const ctx = await setup();
    const a = await connect(ctx);
    expect(await waitFor(() => of(a, 'state').length > 0)).toBe(true);
    expect(of(a, 'state')[0]).toMatchObject({ mediaId: 'ep1', index: 0, total: 3 });
  });

  it('goto changes the episode for everyone, playing from zero', async () => {
    const ctx = await setup();
    const a = await connect(ctx);
    const b = await connect(ctx);
    a.ws.send(JSON.stringify({ type: 'hello', name: 'Alex' }));
    a.ws.send(JSON.stringify({ type: 'goto', index: 2 }));
    expect(await waitFor(() => of(b, 'media').length === 1)).toBe(true);
    expect(of(b, 'media')[0]).toMatchObject({ index: 2, mediaId: 'ep3', title: 'Moonfall S01E05' });
    expect(of(b, 'state').at(-1)).toMatchObject({ index: 2, paused: false, positionSeconds: 0 });
    expect(of(b, 'event').map((m) => m.event).find((e) => e.kind === 'episode')).toMatchObject({ name: 'Alex', auto: false });
  });

  it('refuses an invalid index without changing anything or cutting the connection', async () => {
    const ctx = await setup();
    const a = await connect(ctx);
    for (const index of [-1, 3, 1.5, 'x', null]) a.ws.send(JSON.stringify({ type: 'goto', index }));
    await sleep(200);
    expect(of(a, 'media')).toHaveLength(0);
    expect(a.state.closeCode).toBeNull();
    expect(ctx.room.index).toBe(0);
  });

  it('the end of the episode starts a countdown then moves on to the next one, only once', async () => {
    const ctx = await setup();
    const a = await connect(ctx);
    const b = await connect(ctx);
    a.ws.send(JSON.stringify({ type: 'ended', index: 0 }));
    b.ws.send(JSON.stringify({ type: 'ended', index: 0 })); // the other viewer reports it too
    expect(await waitFor(() => of(a, 'countdown').length >= 1)).toBe(true);
    expect(await waitFor(() => of(a, 'media').length >= 1)).toBe(true);
    await sleep(150);
    expect(of(a, 'countdown')).toHaveLength(1);
    expect(of(a, 'media')).toHaveLength(1);
    expect(ctx.room.index).toBe(1);
    expect(of(a, 'event').map((m) => m.event).find((e) => e.kind === 'episode').auto).toBe(true);
  });

  it('cancelling during the countdown keeps the current episode', async () => {
    const ctx = await startServer({}, { managerOptions: { countdownMs: 300 }, items: EPISODES });
    const a = await connect(ctx);
    a.ws.send(JSON.stringify({ type: 'hello', name: 'Sam' }));
    a.ws.send(JSON.stringify({ type: 'ended', index: 0 }));
    await waitFor(() => of(a, 'countdown').length === 1);
    a.ws.send(JSON.stringify({ type: 'cancel-next' }));
    expect(await waitFor(() => of(a, 'countdown-cancel').length === 1)).toBe(true);
    await sleep(400);
    expect(ctx.room.index).toBe(0);
    expect(of(a, 'event').map((m) => m.event).some((e) => e.kind === 'next-cancel' && e.name === 'Sam')).toBe(true);
  });

  it('an end of episode announced with a wrong index is ignored', async () => {
    const ctx = await setup();
    const a = await connect(ctx);
    a.ws.send(JSON.stringify({ type: 'ended', index: 2 }));
    a.ws.send(JSON.stringify({ type: 'ended', index: 'x' }));
    await sleep(200);
    expect(of(a, 'countdown')).toHaveLength(0);
  });
});
