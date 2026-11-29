import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getMediaManifest, deleteMedia, listAllMedia, listReadyMedia } from '../server/mediaLibrary.js';

let tmp;
let cache;
let victim;

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sofacrew-medialib-'));
  cache = path.join(tmp, 'cache');
  victim = path.join(tmp, 'victim');
  await fs.mkdir(path.join(cache, 'aaaa1111bbbb2222'), { recursive: true });
  await fs.writeFile(path.join(cache, 'aaaa1111bbbb2222', 'manifest.json'), JSON.stringify({ id: 'aaaa1111bbbb2222', title: 'Moonfall S01E01', status: 'ready', durationSeconds: 60 }));
  // A folder NEXT to the cache with a manifest of its own: what a crafted id would reach.
  await fs.mkdir(victim, { recursive: true });
  await fs.writeFile(path.join(victim, 'manifest.json'), JSON.stringify({ id: 'victim', title: 'must stay private' }));
  await fs.writeFile(path.join(victim, 'precious.txt'), 'do not delete');
});

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

const exists = (p) => fs.access(p).then(() => true, () => false);

describe('mediaLibrary refuses ids that are not plain ids', () => {
  it('deleteMedia never removes anything outside its own media folder', async () => {
    // What a route could hand over if its own check were missing.
    const ids =['../victim', '..', '.', '', 'a/b', '..\\victim', path.join(tmp, 'victim'), 'ok id', null, undefined, 42, ['aaaa1111bbbb2222']];
    for (const id of ids) {
      await expect(deleteMedia(cache, id), String(id)).rejects.toThrow(/invalid mediaId/);
    }
    expect(await exists(path.join(victim, 'precious.txt'))).toBe(true);
    expect(await exists(cache)).toBe(true);
    expect(await exists(path.join(cache, 'aaaa1111bbbb2222', 'manifest.json'))).toBe(true);
  });

  it('getMediaManifest never reads a manifest outside the cache', async () => {
    for (const id of ['../victim', '..', '', 'a/b', path.join(tmp, 'victim')]) {
      await expect(getMediaManifest(cache, id), String(id)).rejects.toThrow(/invalid mediaId/);
    }
  });

});

describe('mediaLibrary still works for real ids', () => {
  it('reads the manifest of a media', async () => {
    expect(await getMediaManifest(cache, 'aaaa1111bbbb2222')).toMatchObject({ title: 'Moonfall S01E01', durationSeconds: 60 });
  });

  it('lists the media of the cache and ignores folders that are not media', async () => {
    await fs.mkdir(path.join(cache, 'not a media id'), { recursive: true });
    await fs.writeFile(path.join(cache, 'not a media id', 'manifest.json'), JSON.stringify({ title: 'ignored' }));
    const all = await listAllMedia(cache);
    expect(all.map((m) => m.title)).toEqual(['Moonfall S01E01']);
    expect((await listReadyMedia(cache)).length).toBe(1);
  });

  it('deleteMedia removes the cache of that media only', async () => {
    await fs.mkdir(path.join(cache, 'cccc3333dddd4444'), { recursive: true });
    await fs.writeFile(path.join(cache, 'cccc3333dddd4444', 'manifest.json'), '{}');
    await deleteMedia(cache, 'aaaa1111bbbb2222');
    expect(await exists(path.join(cache, 'aaaa1111bbbb2222'))).toBe(false);
    expect(await exists(path.join(cache, 'cccc3333dddd4444', 'manifest.json'))).toBe(true);
    expect(await exists(path.join(victim, 'precious.txt'))).toBe(true);
  });
});
