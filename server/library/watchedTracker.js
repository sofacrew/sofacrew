import { hasReachedEnd } from './classify.js';

// Automatically marks an episode "watched" when a room has played it up to 90 %. The
// server knows each room's position (state + elapsed time), so it needs no message from
// the client: we look at it at regular intervals.
//
// listRooms()           -> [{ mediaId, positionSeconds }]
// getDurationSeconds(id)-> Promise<number> (0 if unknown)
// markWatched(id)       -> true if the episode has just been marked (already watched: false)
export function startWatchedTracker({
  listRooms,
  getDurationSeconds,
  markWatched,
  onMarked = () => {},
  onProgress = () => {}, // ({ mediaId, positionSeconds, durationSeconds }): on each check, for each room
  intervalMs = 30_000,
}) {
  let running = false;

  async function tick() {
    if (running) return; // a slow check must not overlap with the next one
    running = true;
    try {
      for (const room of listRooms()) {
        const duration = await getDurationSeconds(room.mediaId).catch(() => 0);
        onProgress({ mediaId: room.mediaId, positionSeconds: room.positionSeconds, durationSeconds: duration });
        if (hasReachedEnd(room.positionSeconds, duration) && markWatched(room.mediaId)) {
          onMarked(room.mediaId);
        }
      }
    } finally {
      running = false;
    }
  }

  const timer = setInterval(() => { tick(); }, intervalMs);
  timer.unref();
  return { stop: () => clearInterval(timer), tick };
}
