import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sendFileAt } from '../server/sendFileAt.js';

// A real Express app serving files from inside a HIDDEN folder (a name that starts with a
// dot), which is where a cache in `~/.cache/sofacrew` lives on Linux. Express 5 answers 404
// for every file there when it is given the absolute path (checked: that is what
// res.sendFile does), Express 4 served them.

let tmp;
let server;
let base;
const errors = [];

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sofacrew-sendfile-'));
  const hidden = path.join(tmp, '.cache', 'sofacrew', 'media');
  await fs.mkdir(hidden, { recursive: true });
  await fs.writeFile(path.join(hidden, 'seg_0.m4s'), 'SEGMENT');
  await fs.writeFile(path.join(hidden, '.secret'), 'DOTFILE');
  await fs.writeFile(path.join(hidden, 'Noto Sans é.ttf'), 'FONT');

  const app = express();
  const serve = (name) => (_req, res) => sendFileAt(
    res,
    path.join(hidden, name),
    { cacheControl: false, headers: { 'Cache-Control': 'private, max-age=3600' } },
    (err) => {
      if (err) errors.push(name);
      if (err && !res.headersSent) res.status(404).send('file not found');
    },
  );
  app.get('/segment', serve('seg_0.m4s'));
  app.get('/dotfile', serve('.secret'));
  app.get('/missing', serve('absent.bin'));
  app.get('/accents', serve('Noto Sans é.ttf'));
  app.get('/plain', (_req, res) => sendFileAt(res, path.join(hidden, 'seg_0.m4s')));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await fs.rm(tmp, { recursive: true, force: true });
});

describe('sendFileAt', () => {
  it('serves a file that sits inside a hidden folder, with the options it was given', async () => {
    const res = await fetch(`${base}/segment`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('SEGMENT');
    expect(res.headers.get('cache-control')).toBe('private, max-age=3600');
  });

  it('works without options and without a callback', async () => {
    const res = await fetch(`${base}/plain`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('SEGMENT');
  });

  it('serves a name with spaces and accents unchanged', async () => {
    const res = await fetch(`${base}/accents`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('FONT');
  });

  it('still refuses a file whose own name starts with a dot', async () => {
    const res = await fetch(`${base}/dotfile`);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('DOTFILE');
    expect(errors).toContain('.secret');
  });

  it('reports a missing file to the callback', async () => {
    const res = await fetch(`${base}/missing`);
    expect(res.status).toBe(404);
    expect(errors).toContain('absent.bin');
  });
});
