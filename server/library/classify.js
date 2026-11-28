// State of a file in the library, deduced without storing anything.

// A file dropped less than 3 days ago and not yet watched is "new".
export const NEW_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

// createdAt: date the file was dropped into media/ (creation date on disk, not
// modification date: a copy keeps the original modification date but not the creation
// date). null for a media whose source has disappeared.
export function isNewFile({ createdAt, watched, now = Date.now(), windowMs = NEW_WINDOW_MS }) {
  if (watched || !Number.isFinite(createdAt) || createdAt <= 0) return false;
  const age = now - createdAt;
  return age >= 0 && age < windowMs;
}

// An episode counts as watched when a room has reached 90 % of its duration.
export const WATCHED_RATIO = 0.9;

// A started episode is resumed where it was left if it was watched for at least 30 s
// (below that threshold it is only a trial) and not to the end (beyond 90 % it counts
// as watched, we do not resume the credits).
export const MIN_RESUME_SECONDS = 30;

// Resume position to remember (whole seconds), or null if there is none.
export function resumePosition(positionSeconds, durationSeconds) {
  if (!Number.isFinite(positionSeconds) || positionSeconds < MIN_RESUME_SECONDS) return null;
  if (hasReachedEnd(positionSeconds, durationSeconds)) return null;
  return Math.floor(positionSeconds);
}

export function hasReachedEnd(positionSeconds, durationSeconds, ratio = WATCHED_RATIO) {
  return Number.isFinite(positionSeconds)
    && Number.isFinite(durationSeconds)
    && durationSeconds > 0
    && positionSeconds >= durationSeconds * ratio;
}
