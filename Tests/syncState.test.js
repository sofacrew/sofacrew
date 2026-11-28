import { describe, it, expect } from 'vitest';
import { createRoomState, currentPosition, applyAction } from '../server/rooms/syncState.js';

describe('syncState', () => {
  it('starts paused at position 0', () => {
    const state = createRoomState('media1', 1000);
    expect(state.paused).toBe(true);
    expect(currentPosition(state, 1000)).toBe(0);
  });

  it('advances the deduced position during playback', () => {
    let state = createRoomState('media1', 0);
    state = applyAction(state, { type: 'play', positionSeconds: 10 }, 0);
    expect(currentPosition(state, 5000)).toBe(15);
  });

  it('freezes the position on pause', () => {
    let state = createRoomState('media1', 0);
    state = applyAction(state, { type: 'play', positionSeconds: 10 }, 0);
    state = applyAction(state, { type: 'pause', positionSeconds: 15 }, 5000);
    expect(currentPosition(state, 20000)).toBe(15);
  });

  it('seek does not change the play/pause state', () => {
    let state = createRoomState('media1', 0);
    state = applyAction(state, { type: 'play', positionSeconds: 0 }, 0);
    state = applyAction(state, { type: 'seek', positionSeconds: 42 }, 1000);
    expect(state.paused).toBe(false);
    expect(currentPosition(state, 1000)).toBe(42);
  });

  it('rejects an unknown action', () => {
    const state = createRoomState('media1');
    expect(() => applyAction(state, { type: 'nope', positionSeconds: 0 })).toThrow();
  });

  it('rejects a negative or non-numeric position', () => {
    const state = createRoomState('media1');
    expect(() => applyAction(state, { type: 'seek', positionSeconds: -1 })).toThrow();
    expect(() => applyAction(state, { type: 'seek', positionSeconds: 'x' })).toThrow();
  });
});
