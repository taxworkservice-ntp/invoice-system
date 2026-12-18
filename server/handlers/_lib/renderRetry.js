// Pure retry and deadline helpers for the PDF render path.

const TRANSIENT_RENDER_PATTERNS = [
  /ERR_INSUFFICIENT_RESOURCES/i,
  /Target closed/i,
  /Target page, context or browser has been closed/i,
  /Browser closed/i,
  /browser has disconnected/i,
  /Page crashed/i,
  /Target crashed/i,
  /Session closed/i,
  /net::ERR_CONNECTION_RESET/i,
  /socket hang up/i,
];

const NON_RETRYABLE_CODES = new Set([
  "RENDER_QUEUE_SATURATED",
  "RENDER_DEADLINE_EXCEEDED",
]);

export function isTransientRenderError(error) {
  if (!error) return false;
  if (error.code && NON_RETRYABLE_CODES.has(error.code)) return false;
  const text = [error.code, error.name, error.message]
    .filter((part) => typeof part === "string" && part)
    .join(" ");
  return TRANSIENT_RENDER_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Decide whether a failed render attempt should be retried once.
 * Only the first attempt is retried, only for transient browser/page failures,
 * and only when enough budget remains for a fresh attempt to be worthwhile.
 */
export function shouldRetryRender({
  error,
  attempt,
  deadline,
  now = Date.now(),
  minRemainingMs = 15000,
}) {
  if (attempt >= 1) return false;
  if (!isTransientRenderError(error)) return false;
  if (typeof deadline === "number" && deadline - now < minRemainingMs) return false;
  return true;
}

export function remainingMs(deadline, now = Date.now()) {
  return Math.max(0, deadline - now);
}

/**
 * A stage never waits past the render deadline: min(stage budget, time left).
 * Returns 0 when the deadline has already passed so the caller can fail fast.
 */
export function boundedTimeout(stageMs, deadline, now = Date.now()) {
  if (!Number.isFinite(deadline)) return stageMs;
  const left = deadline - now;
  if (left <= 0) return 0;
  return Math.max(1, Math.min(stageMs, left));
}
