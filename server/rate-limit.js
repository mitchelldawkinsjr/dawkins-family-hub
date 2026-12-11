/**
 * In-memory failed-login limiter. Keys are socket peer addresses only; the
 * service never trusts forwarding headers.
 */
export function createAttemptLimiter({
  maxAttempts = 5,
  windowMs = 60_000,
  now = () => Date.now(),
} = {}) {
  const entries = new Map();

  const getEntry = (key) => {
    const current = entries.get(key);
    if (!current || current.resetAt <= now()) {
      const fresh = { count: 0, resetAt: now() + windowMs };
      entries.set(key, fresh);
      return fresh;
    }
    return current;
  };

  return {
    isBlocked(key) {
      return getEntry(key).count >= maxAttempts;
    },
    recordFailure(key) {
      const entry = getEntry(key);
      entry.count += 1;
      return entry.count;
    },
    reset(key) {
      entries.delete(key);
    },
    size() {
      return entries.size;
    },
  };
}
