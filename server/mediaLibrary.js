import fs from 'node:fs/promises';
import path from 'node:path';

async function readManifest(cacheDir, id) {
  const manifestPath = path.join(cacheDir, id, 'manifest.json');
  return JSON.parse(await fs.readFile(manifestPath, 'utf8'));
}

async function directorySizeBytes(dir) {
  let total = 0;
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += await directorySizeBytes(full);
    else total += await fs.stat(full).then((s) => s.size).catch(() => 0);
  }
  return total;
}

// Lists the cache items whose transcoding is finished ("ready").
export async function listReadyMedia(cacheDir) {
  const all = await listAllMedia(cacheDir);
  return all.filter((m) => m.status === 'ready');
}

// Admin view: all items, whatever their status (processing/ready/error), with the
// space actually taken on disk.
export async function listAllMedia(cacheDir, { withSize = false } = {}) {
  const entries = await fs.readdir(cacheDir, { withFileTypes: true }).catch(() => []);
  const results = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const manifest = await readManifest(cacheDir, entry.name);
      if (withSize) manifest.diskBytes = await directorySizeBytes(path.join(cacheDir, entry.name));
      results.push(manifest);
    } catch {
      // manifest missing/corrupt -> ignored
    }
  }
  return results.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
}

export async function getMediaManifest(cacheDir, mediaId) {
  return readManifest(cacheDir, mediaId);
}

// Destructive action: deletes the whole transcoded cache of a media. The source file in
// media/ is never touched.
export async function deleteMedia(cacheDir, mediaId) {
  await fs.rm(path.join(cacheDir, mediaId), { recursive: true, force: true });
}
