// Per-instance single-flight map: concurrent requests for the same key share
// one in-flight promise instead of launching duplicate work (PDF renders).
// The entry is removed as soon as the promise settles (success or failure), so
// a later request retries cleanly rather than inheriting a stale result.

export function createSingleFlight() {
  const inFlight = new Map();

  function run(key, task) {
    const existing = inFlight.get(key);
    if (existing) return existing;

    let promise;
    promise = Promise.resolve()
      .then(task)
      .finally(() => {
        if (inFlight.get(key) === promise) inFlight.delete(key);
      });
    inFlight.set(key, promise);
    return promise;
  }

  function has(key) {
    return inFlight.has(key);
  }

  function size() {
    return inFlight.size;
  }

  return { run, has, size };
}

/**
 * Flight key for a PDF render: the cache path (document + variant + signature)
 * PLUS the document's render version. Two requests for the same cache key but
 * different `render_updated_at` content versions must never share an in-flight
 * render (a post-edit request would otherwise receive pre-edit bytes). The R2 /
 * `files` cache key itself stays versionless and is still guarded by the
 * freshness check + backfill race guard.
 */
export function renderFlightKey(cacheKey, renderUpdatedAt) {
  const version = renderUpdatedAt == null ? "unknown" : String(renderUpdatedAt);
  return `${cacheKey}@${version}`;
}
