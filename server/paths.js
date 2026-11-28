import path from 'node:path';

// Resolves path segments under baseDir and refuses anything that would leave it (path
// traversal via ".." or a crafted id) - security boundary for the routes that serve
// files from a client-supplied id.
export function resolveWithin(baseDir, ...segments) {
  const base = path.resolve(baseDir);
  const target = path.resolve(base, ...segments);
  if (target !== base && !target.startsWith(base + path.sep)) {
    throw new Error(`Path outside the allowed folder: ${segments.join('/')}`);
  }
  return target;
}

// A media/room id must only contain safe characters - never a path separator, never
// "..".
const SAFE_ID = /^[a-zA-Z0-9_-]+$/;

export function assertSafeId(id, label = 'id') {
  if (typeof id !== 'string' || !SAFE_ID.test(id)) {
    throw new Error(`invalid ${label}: ${id}`);
  }
  return id;
}
