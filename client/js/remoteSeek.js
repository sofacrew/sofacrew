// Recognising the `seeked` of a jump that WE applied for the room.
//
// When the room jumps (someone skips the intro, goes forward, goes back), each
// browser does `video.currentTime = target`. The browser announces the end of the
// jump with a `seeked` event, and the page only sends the viewer's own jumps back to
// the room. The two must therefore be told apart. A fixed delay (the 300 ms anti-echo
// guard) is not enough: if the target is not loaded yet (slow network, jump of several
// minutes), `seeked` arrives AFTER the delay, the page takes it for a gesture of the
// viewer and sends the jump back under THEIR name. The room log then showed
// "Alice jumped to 2:25" right after "Alex skipped the intro", although Alice had
// touched nothing.
//
// So we remember the DESTINATION of the received jump and recognise it on arrival,
// however long loading takes. Pure logic: the delay and the tolerance are here.

// A jump to an unloaded area can take a long time (slow network); beyond this, the
// wait is abandoned rather than risk swallowing a real gesture later.
export const REMOTE_SEEK_WINDOW_MS = 60_000;
// The browser positions itself on a keyframe or a segment: the arrival may differ a
// little from the requested target.
export const REMOTE_SEEK_TOLERANCE_SECONDS = 1.5;

export function createRemoteSeekTracker({
  windowMs = REMOTE_SEEK_WINDOW_MS,
  toleranceSeconds = REMOTE_SEEK_TOLERANCE_SECONDS,
} = {}) {
  let pending = null; // { target, until }

  return {
    // To call just before applying a jump coming from the room.
    expect(target, now = Date.now()) {
      pending = Number.isFinite(target) ? { target, until: now + windowMs } : null;
    },

    // To call on every `seeked`. True: this jump is the one we just applied for the room,
    // it must not go back. False: it is a gesture of the viewer. The wait is settled in
    // all cases: a viewer jump elsewhere, while the room's one was loading, cancels the
    // first (the browser only completes one), and a later jump to the same target must
    // not be swallowed.
    consume(currentTime, now = Date.now()) {
      const waiting = pending;
      pending = null;
      if (!waiting || now > waiting.until || !Number.isFinite(currentTime)) return false;
      return Math.abs(currentTime - waiting.target) <= toleranceSeconds;
    },
  };
}
