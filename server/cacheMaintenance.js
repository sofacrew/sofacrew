import fs from 'node:fs/promises';
import path from 'node:path';

// A media folder in the cache carries a 16-hexadecimal-character id (see
// computeMediaId). Any other name (e.g. _probe, created by the tools) is NOT a media
// and is never touched here.
const MEDIA_ID_DIR = /^[0-9a-f]{16}$/;

const INTERRUPTED_MESSAGE = "interrupted encoding: the server stopped during processing, start it again";

// Brings the cache back to a consistent state at startup. At that moment the
// transcoding queue is empty, so no folder is legitimately "in progress":
//  - a manifest stays at "processing" after a stop in the middle of an encoding
//    (window closed, power cut): it goes to an "interrupted" error, which gives the
//    console its Encode button back instead of an eternal "Transcoding...";
//  - an id folder without a manifest is a leftover (partial deletion, crash before
//    the first write): invisible in the console, it is deleted and the action is
//    logged;
//  - a "thumbs.next" folder is a leftover of an interrupted preview generation.
export async function repairCacheAtStartup(cacheDir, { log = () => {} } = {}) {
  const report = { interrupted: [], orphans: [], leftovers: [] };
  const entries = await fs.readdir(cacheDir, { withFileTypes: true }).catch(() => []);

  for (const entry of entries) {
    if (!entry.isDirectory() || !MEDIA_ID_DIR.test(entry.name)) continue;
    const mediaDir = path.join(cacheDir, entry.name);
    const manifestPath = path.join(mediaDir, 'manifest.json');

    let manifest = null;
    try {
      manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') {
        // Manifest present but unreadable: nothing is deleted on a doubt.
        log(`[maintenance] unreadable manifest in ${entry.name} (${err.message}), folder left as it is`);
        continue;
      }
    }

    if (!manifest) {
      await fs.rm(mediaDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      report.orphans.push(entry.name);
      log(`[maintenance] orphan cache folder deleted (no manifest): ${entry.name}`);
      continue;
    }

    if (manifest.status === 'processing') {
      await fs.writeFile(manifestPath, JSON.stringify({
        ...manifest,
        status: 'error',
        error: INTERRUPTED_MESSAGE,
        updatedAt: new Date().toISOString(),
      }, null, 2));
      report.interrupted.push(entry.name);
      log(`[maintenance] interrupted encoding detected: ${manifest.title || entry.name} (marked as failed)`);
    }

    const leftover = path.join(mediaDir, 'thumbs.next');
    if (await fs.stat(leftover).then(() => true, () => false)) {
      await fs.rm(leftover, { recursive: true, force: true });
      report.leftovers.push(entry.name);
      log(`[maintenance] leftover of an interrupted preview run deleted: ${entry.name}/thumbs.next`);
    }
  }

  return report;
}
