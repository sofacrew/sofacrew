import { describe, it, expect } from 'vitest';
import {
  createRemoteSeekTracker,
  REMOTE_SEEK_WINDOW_MS,
  REMOTE_SEEK_TOLERANCE_SECONDS,
} from '../client/js/remoteSeek.js';

describe('remoteSeek: recognising the jump applied for the room', () => {
  it("recognises the arrival of a jump received from the room, only once", () => {
    const t = createRemoteSeekTracker();
    t.expect(145, 1000);
    expect(t.consume(145, 1050)).toBe(true);
    expect(t.consume(145, 1060)).toBe(false); // the next one is a viewer gesture
  });

  it("recognises a jump that ends very long after (target slow to load): the original defect", () => {
    // The 300 ms anti-echo guard expired before the end of the jump: the page sent the jump
    // back under the viewer's name. Here, 5 s of loading change nothing.
    const t = createRemoteSeekTracker();
    t.expect(145, 1000);
    expect(t.consume(145.2, 6000)).toBe(true);
  });

  it("accepts an arrival close to the target (keyframe, segment) and refuses an arrival elsewhere", () => {
    const t = createRemoteSeekTracker();
    t.expect(100, 0);
    expect(t.consume(100 + REMOTE_SEEK_TOLERANCE_SECONDS, 10)).toBe(true);

    t.expect(100, 0);
    expect(t.consume(100 + REMOTE_SEEK_TOLERANCE_SECONDS + 0.5, 10)).toBe(false);
  });

  it("a viewer gesture elsewhere is not swallowed, and settles the wait", () => {
    const t = createRemoteSeekTracker();
    t.expect(145, 0);
    // The viewer jumps elsewhere themself while the room's jump is loading.
    expect(t.consume(600, 500)).toBe(false);
    // Later, a gesture towards the original target remains a viewer gesture.
    expect(t.consume(145, 900)).toBe(false);
  });

  it("gives up waiting past the window, so as not to swallow a real gesture much later", () => {
    const t = createRemoteSeekTracker();
    t.expect(145, 0);
    expect(t.consume(145, REMOTE_SEEK_WINDOW_MS + 1)).toBe(false);
  });

  it("keeps the last destination when two jumps of the room follow each other", () => {
    const t = createRemoteSeekTracker();
    t.expect(300, 0);
    t.expect(145, 100);
    expect(t.consume(145, 400)).toBe(true);
  });

  it("recognises nothing without a wait, nor with an invalid target or position", () => {
    const t = createRemoteSeekTracker();
    expect(t.consume(10, 0)).toBe(false);
    t.expect(Number.NaN, 0);
    expect(t.consume(10, 1)).toBe(false);
    t.expect(10, 0);
    expect(t.consume(Number.NaN, 1)).toBe(false);
  });
});
