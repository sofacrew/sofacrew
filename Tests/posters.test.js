import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sniffImage, posterHash, createPosterStore, MAX_POSTER_BYTES } from '../server/library/posters.js';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 2)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBP'), Buffer.alloc(30, 3)]);

describe('sniffImage: the real type from the bytes, not the name', () => {
  it('recognises JPEG, PNG and WebP', () => {
    expect(sniffImage(JPEG)).toBe('image/jpeg');
    expect(sniffImage(PNG)).toBe('image/png');
    expect(sniffImage(WEBP)).toBe('image/webp');
  });

  it('refuses everything else: SVG, HTML, GIF, text, empty', () => {
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(sniffImage(Buffer.from('<!doctype html><script>alert(1)</script>'))).toBeNull();
    expect(sniffImage(Buffer.from('GIF89a' + 'x'.repeat(20)))).toBeNull();
    expect(sniffImage(Buffer.from('just text, not an image'))).toBeNull();
    expect(sniffImage(Buffer.alloc(0))).toBeNull();
    expect(sniffImage(null)).toBeNull();
    expect(sniffImage('texte')).toBeNull();
  });

  it('a RIFF that is not WebP (a WAV) is refused', () => {
    expect(sniffImage(Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WAVE'), Buffer.alloc(20)]))).toBeNull();
  });
});

describe('posterHash', () => {
  it('sixteen hexadecimal characters, stable, different from one series to another', () => {
    expect(posterHash('moonfall')).toMatch(/^[0-9a-f]{16}$/);
    expect(posterHash('moonfall')).toBe(posterHash('moonfall'));
    expect(posterHash('moonfall')).not.toBe(posterHash('harbor'));
  });
});

describe('createPosterStore', () => {
  let tmp;
  let dirs;
  let logs;
  const makeStore = (options = {}) => createPosterStore({
    manualDir: dirs.posters, cacheDir: dirs.cache, onLog: (m) => logs.push(m), ...options,
  });
  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sofacrew-posters-'));
    dirs = { posters: path.join(tmp, 'posters'), cache: path.join(tmp, 'cache') };
    await Promise.all(Object.values(dirs).map((d) => fs.mkdir(d, { recursive: true })));
    logs = [];
  });
  afterEach(async () => { await fs.rm(tmp, { recursive: true, force: true }); });

  it("posters folder: the file name is read as a series name", async () => {
    await fs.writeFile(path.join(dirs.posters, "A Wanderer's Tale.JPG"), JPEG);
    const store = makeStore();
    await store.ensureFresh();
    const hash = store.hashFor('a wanderer s tale');
    expect(hash).toMatch(/^[0-9a-f]{16}$/);
    const poster = store.getByHash(hash);
    expect(poster.contentType).toBe('image/jpeg');
    expect(poster.source).toBe('folder');
    expect(await fs.readFile(poster.file)).toEqual(JPEG); // it is a copy in the cache, not the original file
    expect(poster.file.startsWith(path.join(dirs.cache, '_posters'))).toBe(true);
  });

  it('refuses and logs a fake image file, an SVG, a file that is too big', async () => {
    await fs.writeFile(path.join(dirs.posters, 'faux.jpg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    await fs.writeFile(path.join(dirs.posters, 'gros.png'), Buffer.concat([PNG, Buffer.alloc(MAX_POSTER_BYTES)]));
    await fs.writeFile(path.join(dirs.posters, 'vide.webp'), Buffer.alloc(0));
    await fs.writeFile(path.join(dirs.posters, 'notes.txt'), 'not a poster');
    await fs.writeFile(path.join(dirs.posters, 'bon.webp'), WEBP);
    const store = makeStore();
    await store.ensureFresh();
    expect(store.list().map((p) => p.seriesKey)).toEqual(['bon']);
    expect(logs.filter((l) => l.includes('ignored'))).toHaveLength(3);
  });

  it("a missing or unconfigured posters folder does not crash", async () => {
    await expect(makeStore({ manualDir: path.join(tmp, 'nexiste-pas') }).ensureFresh()).resolves.toBeUndefined();
    const store = makeStore({ manualDir: null });
    await expect(store.ensureFresh()).resolves.toBeUndefined();
    expect(store.list()).toEqual([]);
  });

  it('does not re-read before the delay, re-reads on demand (force) and follows a change', async () => {
    let t = 1_000_000;
    const store = makeStore({ now: () => t, refreshMs: 30_000 });
    await store.ensureFresh();
    expect(store.list()).toEqual([]);

    await fs.writeFile(path.join(dirs.posters, 'nouvelle.png'), PNG);
    await store.ensureFresh();
    expect(store.list()).toEqual([]); // too early: the index has not moved
    t += 31_000;
    await store.ensureFresh();
    expect(store.list().map((p) => p.seriesKey)).toEqual(['nouvelle']);

    await fs.rm(path.join(dirs.posters, 'nouvelle.png'));
    await store.ensureFresh({ force: true });
    expect(store.list()).toEqual([]);
  });

  it('the cache copy takes up a replaced image', async () => {
    const file = path.join(dirs.posters, 'serie.png');
    await fs.writeFile(file, PNG);
    const store = makeStore();
    await store.ensureFresh({ force: true });
    const before = await fs.readFile(store.getByHash(store.hashFor('serie')).file);
    const newer = Buffer.concat([PNG, Buffer.alloc(10, 9)]);
    await fs.writeFile(file, newer);
    await store.ensureFresh({ force: true });
    expect(await fs.readFile(store.getByHash(store.hashFor('serie')).file)).toEqual(newer);
    expect(before).toEqual(PNG);
  });

  it('getByHash only accepts known identifiers', async () => {
    const store = makeStore();
    await store.ensureFresh();
    expect(store.getByHash('../../etc/passwd')).toBeNull();
    expect(store.getByHash('0000000000000000')).toBeNull();
    expect(store.getByHash(undefined)).toBeNull();
  });
});
