// What to do when hls.js reports a FATAL error? Pure logic, testable. Without
// recovery, a network outage or a decoding problem left the player frozen, with no
// message. Each family of errors has a retry budget over a sliding window: beyond it,
// we give up cleanly with a message rather than loop forever.

// hls.js already retries each fragment for about ten seconds before raising a fatal
// error: at best two are seen per minute during an outage. A 5-minute window so that
// giving up (and its message) really happens after a lasting outage, without looping
// forever.
const NETWORK_WINDOW_MS = 300_000;
const NETWORK_MAX_RETRIES = 8;
const MEDIA_WINDOW_MS = 30_000;

const prune = (list, now, windowMs) => {
  while (list.length > 0 && now - list[0] >= windowMs) list.shift();
};

export function createRecoveryPlanner({ now = Date.now } = {}) {
  const network = [];
  const media = [];

  return {
    // type: 'network' | 'media' | other. Returns { action, delayMs? }:
    //  - 'restart-load'             : restart loading after delayMs (exponential back-off)
    //  - 'recover-media'            : hls.recoverMediaError()
    //  - 'swap-codec-and-recover'   : hls.swapAudioCodec() then recoverMediaError() (2nd close failure)
    //  - 'fatal'                    : give up, show a message
    next(type) {
      const t = now();
      if (type === 'network') {
        prune(network, t, NETWORK_WINDOW_MS);
        network.push(t);
        if (network.length > NETWORK_MAX_RETRIES) return { action: 'fatal' };
        return { action: 'restart-load', delayMs: Math.min(1000 * 2 ** (network.length - 1), 8000) };
      }
      if (type === 'media') {
        prune(media, t, MEDIA_WINDOW_MS);
        media.push(t);
        if (media.length === 1) return { action: 'recover-media' };
        if (media.length === 2) return { action: 'swap-codec-and-recover' };
        return { action: 'fatal' };
      }
      return { action: 'fatal' };
    },
  };
}
