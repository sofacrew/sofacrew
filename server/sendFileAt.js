import path from 'node:path';

// Sends one file whose absolute path the server has already validated (a media folder
// checked by resolveWithin, a poster from the store, a page of the client).
//
// Why not `res.sendFile(absolutePath)`: Express 5 answers 404 for an absolute path that has
// a hidden folder ANYWHERE in it (a cache in `~/.cache/sofacrew`, an install under
// `~/.local/share`), so no segment, subtitle or poster would be served; Express 4 only
// looked at the name of the file itself. Giving the folder as `root` and only the file name
// as the path keeps the old rule: a file whose own name starts with a dot is never served,
// the folders above it do not matter.
export function sendFileAt(res, filePath, options, done) {
  res.sendFile(path.basename(filePath), { ...options, root: path.dirname(filePath) }, done);
}
