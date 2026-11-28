// Soft resync of playback to the room's position. The server sends the reference
// position every 10 s during playback; a viewer who has drifted (buffering, slow
// network) catches up without anyone having to touch anything. Pure logic: all the
// precautions are here, testable.
//
// Guiding principle: never fight the viewer. A needless or misplaced resync (in the
// middle of buffering, right after a deliberate jump) is worse than no resync, so at
// the slightest doubt we do nothing.

// Below this, the gap is invisible and normal (latency, rounding).
export const DRIFT_THRESHOLD_SECONDS = 2;
// At most one resync every 15 s: leaves time for the jump to settle.
export const MIN_CORRECTION_INTERVAL_MS = 15_000;
// After a deliberate jump by the viewer, their message is still on its way to the
// room: the server's position is stale for them.
export const LOCAL_SEEK_QUIET_MS = 3_000;
// readyState >= 3 (HAVE_FUTURE_DATA): the video can really play; below that it is
// loading.
const CAN_PLAY = 3;

export function shouldCorrectDrift({
  localTime,
  serverTime,
  localPaused,
  seeking,
  readyState,
  now,
  lastCorrectionAt = 0,
  lastLocalSeekAt = 0,
  applyingRemote = false,
}) {
  if (!Number.isFinite(localTime) || !Number.isFinite(serverTime)) return false;
  if (localPaused) return false;                       // paused on their side (or playback blocked): the central play button takes care of it
  if (seeking || readyState < CAN_PLAY) return false;  // it is loading: we wait for it to play
  if (applyingRemote) return false;                    // a room state has just been applied
  if (now - lastLocalSeekAt < LOCAL_SEEK_QUIET_MS) return false;
  if (now - lastCorrectionAt < MIN_CORRECTION_INTERVAL_MS) return false;
  return Math.abs(localTime - serverTime) > DRIFT_THRESHOLD_SECONDS;
}
