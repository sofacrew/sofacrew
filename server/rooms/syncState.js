// Pure room-sync logic - no I/O here, testable in Vitest without a server or a
// WebSocket. The choice of audio/subtitle track is a personal choice per viewer: only
// play/pause/seek are synchronised between the clients of a room.

export function createRoomState(mediaId, nowMs = Date.now()) {
  return { mediaId, paused: true, positionSeconds: 0, updatedAtMs: nowMs };
}

// Current playback position deduced from the state + the time elapsed since the last
// action (no need to send a continuous ping).
export function currentPosition(state, nowMs = Date.now()) {
  if (state.paused) return state.positionSeconds;
  return state.positionSeconds + Math.max(0, nowMs - state.updatedAtMs) / 1000;
}

const ACTION_TYPES = new Set(['play', 'pause', 'seek']);

export function applyAction(state, action, nowMs = Date.now()) {
  if (!ACTION_TYPES.has(action.type)) {
    throw new Error(`Unknown sync action: ${action.type}`);
  }
  if (typeof action.positionSeconds !== 'number' || !Number.isFinite(action.positionSeconds) || action.positionSeconds < 0) {
    throw new Error('invalid positionSeconds');
  }
  if (action.type === 'play') {
    return { ...state, paused: false, positionSeconds: action.positionSeconds, updatedAtMs: nowMs };
  }
  if (action.type === 'pause') {
    return { ...state, paused: true, positionSeconds: action.positionSeconds, updatedAtMs: nowMs };
  }
  // seek: does not change the play/pause state, only the reference position
  return { ...state, positionSeconds: action.positionSeconds, updatedAtMs: nowMs };
}
