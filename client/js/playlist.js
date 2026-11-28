// Console Playlist mode: ready episodes from several series are ticked and the order
// in which the room chains them is chosen. Pure logic (no access to the page): the
// order is a plain array of media ids, and each function returns a NEW array.

// Same limit as the server (roomManager.MAX_PLAYLIST_LENGTH): beyond it, creating
// the room would be refused.
export const MAX_PLAYLIST = 200;

// Ticks or unticks an episode: added at the END of the order, or removed. An episode
// is never present twice (the server refuses duplicates).
export function toggleEpisode(order, id, max = MAX_PLAYLIST) {
  if (order.includes(id)) return order.filter((x) => x !== id);
  if (order.length >= max) return order;
  return [...order, id];
}

// Ticks (or unticks) several episodes at once, for example a whole series. If all of
// them are already ticked, they are unticked; otherwise the missing ones are added at
// the end, in the given order.
export function toggleMany(order, ids, max = MAX_PLAYLIST) {
  const unique = [...new Set(ids)];
  if (unique.length > 0 && unique.every((id) => order.includes(id))) {
    const remove = new Set(unique);
    return order.filter((id) => !remove.has(id));
  }
  const next = [...order];
  for (const id of unique) {
    if (next.length >= max) break;
    if (!next.includes(id)) next.push(id);
  }
  return next;
}

export const removeEpisode = (order, id) => order.filter((x) => x !== id);

// Moves an episode by `delta` places (-1: earlier, +1: later), never going outside the
// list. An unknown id leaves the order unchanged.
export function moveEpisode(order, id, delta) {
  const from = order.indexOf(id);
  if (from < 0 || !Number.isInteger(delta) || delta === 0) return order;
  const to = Math.min(order.length - 1, Math.max(0, from + delta));
  if (to === from) return order;
  const next = [...order];
  next.splice(from, 1);
  next.splice(to, 0, id);
  return next;
}

// Keeps only the episodes that are still ready (a cache deleted or re-encoded while
// the dialog is open must not make creating the room fail).
export function pruneUnavailable(order, availableIds) {
  const available = availableIds instanceof Set ? availableIds : new Set(availableIds);
  return order.filter((id) => available.has(id));
}

// The first READY, not yet watched episode of each series, in the console's group
// order. groups: [{ key, mediaIds }] with mediaIds already in playing order;
// filesById: Map mediaId -> { encoded, watched }.
// Files without a recognised series ("Other files") are ignored: there is no "next"
// for them.
export function nextUnwatchedPerSeries(groups, filesById, othersKey = '__others__') {
  const picked = [];
  for (const group of groups) {
    if (group.key === othersKey) continue;
    const next = group.mediaIds.find((id) => {
      const file = filesById.get(id);
      return file?.encoded && !file.watched;
    });
    if (next) picked.push(next);
  }
  return picked;
}

// Total duration in seconds of the chosen order (episodes without a duration count 0).
export function playlistDuration(order, filesById) {
  return order.reduce((sum, id) => {
    const seconds = Number(filesById.get(id)?.manifest?.durationSeconds);
    return sum + (Number.isFinite(seconds) && seconds > 0 ? seconds : 0);
  }, 0);
}

// Number of distinct series in the chosen order (a file without a series counts as one).
export function seriesCount(order, filesById) {
  return new Set(order.map((id) => filesById.get(id)?.seriesKey ?? `?${id}`)).size;
}

// "1 h 58", "23 min", "45 s": readable duration for the playlist summary.
export function formatTotal(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (total < 60) return `${total} s`;
  const minutes = Math.round(total / 60);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${String(m).padStart(2, '0')}`;
}
