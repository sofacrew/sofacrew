import { compareEpisodes } from './episodeName.js';

// Arranges the library files by series, in the order the console shows them. Pure logic
// (no I/O): testable without a disk.
//
// files: [{ mediaId, fileName, series, seriesKey, season, episode, createdAt, isNew, watched }]
// Returns [{ key, title, mediaIds }]:
//  - episodes of a group in playing order (season then episode);
//  - groups with something new first, then those that still have episodes to watch,
//    then fully watched series (greyed out and collapsed); at equal rank, the most
//    recent drop first;
//  - files whose name is not recognised form the "Other files" group.

export const OTHERS_KEY = '__others__';

const latestCreatedAt = (files) => Math.max(0, ...files.map((f) => f.createdAt || 0));

function rank(files) {
  if (files.some((f) => f.isNew)) return 0;
  if (files.some((f) => !f.watched)) return 1;
  return 2;
}

export function groupLibrary(files) {
  const bySeries = new Map();
  const others = [];
  for (const file of files) {
    if (!file.seriesKey) {
      others.push(file);
      continue;
    }
    if (!bySeries.has(file.seriesKey)) bySeries.set(file.seriesKey, []);
    bySeries.get(file.seriesKey).push(file);
  }

  const groups = [];
  for (const [key, list] of bySeries) {
    list.sort(compareEpisodes);
    // The displayed name is that of the most recent release (original case).
    const newest = list.reduce((a, b) => ((b.createdAt || 0) > (a.createdAt || 0) ? b : a), list[0]);
    groups.push({ key, title: newest.series, files: list });
  }
  if (others.length > 0) {
    others.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0) || String(a.fileName).localeCompare(String(b.fileName)));
    groups.push({ key: OTHERS_KEY, title: 'Other files', files: others });
  }

  groups.sort((a, b) => rank(a.files) - rank(b.files)
    || latestCreatedAt(b.files) - latestCreatedAt(a.files)
    || a.title.localeCompare(b.title));

  return groups.map((g) => ({ key: g.key, title: g.title, mediaIds: g.files.map((f) => f.mediaId) }));
}
