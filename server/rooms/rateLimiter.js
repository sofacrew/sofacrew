// Sliding-window rate limiter, one instance per WebSocket connection. Pure logic,
// injected clock. A legitimate client sends a few messages per second at most (play,
// pause, seek): a much higher rate is a bug or an abuse, not a usage.

export function createRateLimiter({ limit = 100, windowMs = 10_000, now = Date.now } = {}) {
  const hits = [];

  return {
    // true if the message is accepted, false if it exceeds the allowed rate.
    hit() {
      const t = now();
      while (hits.length > 0 && t - hits[0] >= windowMs) hits.shift();
      if (hits.length >= limit) return false;
      hits.push(t);
      return true;
    },
  };
}
