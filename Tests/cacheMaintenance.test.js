import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { repairCacheAtStartup } from '../server/cacheMaintenance.js';

let cacheDir;
const logs = [];
const log = (m) => logs.push(m);

const ID_A = 'a'.repeat(16);
const ID_B = 'b'.repeat(16);
const ID_C = 'c'.repeat(16);

async function writeManifest(id, manifest) {
  await fs.mkdir(path.join(cacheDir, id), { recursive: true });
  await fs.writeFile(path.join(cacheDir, id, 'manifest.json'), JSON.stringify(manifest));
}
const exists = (p) => fs.stat(p).then(() => true, () => false);
const readManifest = async (id) => JSON.parse(await fs.readFile(path.join(cacheDir, id, 'manifest.json'), 'utf8'));

beforeEach(async () => {
  cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sofacrew-cache-'));
  logs.length = 0;
});
afterEach(async () => {
  await fs.rm(cacheDir, { recursive: true, force: true });
});

describe('repairCacheAtStartup', () => {
  it('turns an interrupted encoding into an error, which gives the Encode button back', async () => {
    await writeManifest(ID_A, { id: ID_A, title: 'Episode 1', status: 'processing' });
    const report = await repairCacheAtStartup(cacheDir, { log });
    expect(report.interrupted).toEqual([ID_A]);
    const m = await readManifest(ID_A);
    expect(m.status).toBe('error');
    expect(m.error).toMatch(/interrupted/i);
    expect(m.title).toBe('Episode 1'); // the rest of the manifest is kept
  });

  it('touches neither a ready media nor one already in error', async () => {
    await writeManifest(ID_A, { id: ID_A, status: 'ready', hlsMasterPlaylist: 'hls/master.m3u8' });
    await writeManifest(ID_B, { id: ID_B, status: 'error', error: 'autre' });
    const report = await repairCacheAtStartup(cacheDir, { log });
    expect(report.interrupted).toEqual([]);
    expect((await readManifest(ID_A)).status).toBe('ready');
    expect((await readManifest(ID_B)).error).toBe('autre');
  });

  it('deletes an id folder without a manifest and logs it', async () => {
    await fs.mkdir(path.join(cacheDir, ID_C, 'hls', 'v0'), { recursive: true });
    await fs.writeFile(path.join(cacheDir, ID_C, 'hls', 'v0', 'seg_0.m4s'), 'x');
    const report = await repairCacheAtStartup(cacheDir, { log });
    expect(report.orphans).toEqual([ID_C]);
    expect(await exists(path.join(cacheDir, ID_C))).toBe(false);
    expect(logs.some((l) => l.includes(ID_C) && /orphan/.test(l))).toBe(true);
  });

  it('never touches a folder whose name is not a media id (e.g. _probe)', async () => {
    await fs.mkdir(path.join(cacheDir, '_probe'), { recursive: true });
    await fs.mkdir(path.join(cacheDir, 'mes-notes'), { recursive: true });
    await fs.mkdir(path.join(cacheDir, 'A'.repeat(16)), { recursive: true }); // capitals: not an id
    await repairCacheAtStartup(cacheDir, { log });
    expect(await exists(path.join(cacheDir, '_probe'))).toBe(true);
    expect(await exists(path.join(cacheDir, 'mes-notes'))).toBe(true);
    expect(await exists(path.join(cacheDir, 'A'.repeat(16)))).toBe(true);
  });

  it('deletes nothing when the manifest is unreadable (doubt = we keep)', async () => {
    await fs.mkdir(path.join(cacheDir, ID_A), { recursive: true });
    await fs.writeFile(path.join(cacheDir, ID_A, 'manifest.json'), '{ not json');
    const report = await repairCacheAtStartup(cacheDir, { log });
    expect(report.orphans).toEqual([]);
    expect(await exists(path.join(cacheDir, ID_A, 'manifest.json'))).toBe(true);
  });

  it('deletes a leftover thumbs.next without touching the previews in place', async () => {
    await writeManifest(ID_A, { id: ID_A, status: 'ready' });
    await fs.mkdir(path.join(cacheDir, ID_A, 'thumbs.next'), { recursive: true });
    await fs.mkdir(path.join(cacheDir, ID_A, 'thumbs'), { recursive: true });
    await fs.writeFile(path.join(cacheDir, ID_A, 'thumbs', 'sheet_0.jpg'), 'x');
    const report = await repairCacheAtStartup(cacheDir, { log });
    expect(report.leftovers).toEqual([ID_A]);
    expect(await exists(path.join(cacheDir, ID_A, 'thumbs.next'))).toBe(false);
    expect(await exists(path.join(cacheDir, ID_A, 'thumbs', 'sheet_0.jpg'))).toBe(true);
  });

  it('copes with a missing cache folder', async () => {
    const report = await repairCacheAtStartup(path.join(cacheDir, 'inexistant'), { log });
    expect(report).toEqual({ interrupted: [], orphans: [], leftovers: [] });
  });
});
