// =============================================================================
//  Layer 3 Helper: rate-limit veřejných endpointů podle IP (klouzavé okno v paměti)
// =============================================================================

/**
 * Creates an in-memory sliding-window limiter. Expired keys are evicted at most once per window.
 * @param {{ windowMs: number, max: number }} options
 * @returns {{ hit: (key: string) => boolean, isLimited: (key: string) => boolean, size: () => number }}
 *   `hit` counts a request and says whether it is over the limit, `isLimited` only asks
 */
export function createRateLimiter({ windowMs, max } = {}) {
  const hits = new Map();
  let lastSweep = Date.now();
  const recent = (key, now) => (hits.get(key) ?? []).filter((t) => now - t < windowMs);

  function sweep(now) {
    if (now - lastSweep < windowMs) return;
    lastSweep = now;
    for (const [key, list] of hits) {
      if (now - list[list.length - 1] >= windowMs) hits.delete(key);
    }
  }

  return {
    hit(key) {
      const now = Date.now();
      sweep(now);
      const list = recent(key, now);
      const isOver = list.length >= max;
      if (isOver) list.shift(); // seznam neroste nad limit, ale vytrvalý klient zůstává omezený
      list.push(now);
      hits.set(key, list);
      return isOver;
    },
    isLimited: (key) => recent(key, Date.now()).length >= max,
    size: () => hits.size,
  };
}
