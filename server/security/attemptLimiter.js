// Failure limiter per key (here: the source IP) over a sliding window. Pure logic: the
// clock is injected, so testable without waiting. Used for the host password: the port
// is open to the internet, a password with no attempt limit would be open to brute
// force.

export function createAttemptLimiter({ limit = 10, windowMs = 10 * 60 * 1000, now = Date.now } = {}) {
  const attempts = new Map();

  // Failures still in the window for this key; purged on the way.
  function recent(key) {
    const t = now();
    const list = (attempts.get(key) || []).filter((at) => t - at < windowMs);
    if (list.length === 0) attempts.delete(key);
    else attempts.set(key, list);
    return list;
  }

  return {
    isLocked: (key) => recent(key).length >= limit,

    // Records a failure and returns the number of recent failures (this one included).
    registerFailure(key) {
      const list = recent(key);
      list.push(now());
      attempts.set(key, list);
      return list.length;
    },

    clear: (key) => { attempts.delete(key); },

    // Keys never seen again are only purged by a sweep: without it, an attack from many
    // different IPs would make the table grow.
    sweep() {
      for (const key of [...attempts.keys()]) recent(key);
    },

    size: () => attempts.size,
  };
}
