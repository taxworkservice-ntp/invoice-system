// Pure retry and deadline helpers for the PDF render path.

const TRANSIENT_RENDER_PATTERNS = [
  /ERR_INSUFFICIENT_RESOURCES/i,
  /Creating print page timed out/i,
  /Target closed/i,
  /Target page, context or browser has been closed/i,
  /Browser closed/i,
  /browser has disconnected/i,
  /Page crashed/i,
  /Target crashed/i,
  /Session closed/i,
  /net::ERR_CONNECTION_RESET/i,
  /socket hang up/i,
  // Instance-level launch failures: retry once with a fresh browser while
  // budget remains. Launch options/extraction stay memoized across the reset.
  /Chromium launch timed out/i,
  /Chromium browser is not connected/i,
];

const NON_RETRYABLE_CODES = new Set([
  "RENDER_QUEUE_SATURATED",
  "RENDER_QUEUE_SKIPPED",
  "RENDER_DEADLINE_EXCEEDED",
  "RENDER_HARD_DEADLINE",
]);

export function isTransientRenderError(error) {
  if (!error) return false;
  if (error.code && NON_RETRYABLE_CODES.has(error.code)) return false;
  const info = error.renderInfo || {};
  const parts = [error.code, error.name, error.message];
  // A render can fail with a generic Playwright error while the page itself
  // already logged the real cause (e.g. ERR_INSUFFICIENT_RESOURCES in the
  // console, or a pageerror when the renderer crashed). Classify using those
  // signals too so instance-level resource failures are retried on a fresh
  // browser instead of surfacing as a persistent 502.
  if (Array.isArray(info.consoleErrors)) parts.push(...info.consoleErrors);
  if (Array.isArray(info.pageErrors)) parts.push(...info.pageErrors);
  const text = parts.filter((part) => typeof part === "string" && part).join(" ");
  return TRANSIENT_RENDER_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Decide whether a failed render attempt should be retried once.
 * Only the first attempt is retried, only for transient browser/page/launch
 * failures, and only when enough budget remains for a fresh attempt to be
 * worthwhile.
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

/** Bounded pause between dropping a failed browser and retrying, capped by the deadline. */
export function retryResetDelayMs(deadline, now = Date.now(), delayMs = 600) {
  if (typeof deadline !== "number" || !Number.isFinite(deadline)) return delayMs;
  return Math.max(0, Math.min(delayMs, deadline - now));
}

/**
 * Shared-browser maintenance (recycle/reset) is only safe inside the render
 * deadline. A late continuation after a hard-deadline timeout belongs to an
 * abandoned request and must not mutate the browser a newer request now uses.
 */
export function canMaintainSharedBrowser(deadline, now = Date.now()) {
  if (typeof deadline !== "number" || !Number.isFinite(deadline)) return true;
  return now < deadline;
}

export class RenderHardDeadlineError extends Error {
  constructor() {
    super("PDF render exceeded the hard render deadline.");
    this.name = "RenderDeadlineError";
    this.code = "RENDER_HARD_DEADLINE";
  }
}

/**
 * Hard wall around a whole render attempt/retry loop: no unbounded Playwright
 * await inside it can keep the serial queue slot occupied past the deadline.
 * Attaches a catch to the raced promise so a late rejection after the timeout
 * wins can never surface as an unhandled rejection.
 */
export function raceHardDeadline(promise, deadline, now = Date.now()) {
  const remaining = deadline - now;
  if (remaining <= 0) {
    Promise.resolve(promise).catch(() => undefined);
    return Promise.reject(new RenderHardDeadlineError());
  }
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new RenderHardDeadlineError()), remaining);
  });
  Promise.resolve(promise).catch(() => undefined);
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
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
