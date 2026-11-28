import fs from 'node:fs/promises';
import path from 'node:path';

export const VIDEO_EXTENSIONS = new Set(['.mkv', '.mp4', '.mov', '.avi', '.webm']);

export const isVideoFile = (filePath) => VIDEO_EXTENSIONS.has(path.extname(filePath).toLowerCase());

// Recursive scan of the watched folder: the source of truth for "which files are
// present", independently of what has already been transcoded into the cache.
export async function listSourceFiles(mediaDir) {
  const found = [];

  async function walk(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!isVideoFile(entry.name)) continue;
      const stat = await fs.stat(full).catch(() => null);
      if (!stat) continue;
      found.push({
        relativePath: path.relative(mediaDir, full).split(path.sep).join('/'),
        fileName: entry.name,
        sizeBytes: stat.size,
        modifiedAt: stat.mtimeMs,
        // Drop date: the creation on disk (a copy or a move keeps the original modification
        // date, not the creation date).
        createdAt: stat.birthtimeMs || stat.mtimeMs,
      });
    }
  }

  await walk(mediaDir);
  return found.sort((a, b) => b.modifiedAt - a.modifiedAt);
}
