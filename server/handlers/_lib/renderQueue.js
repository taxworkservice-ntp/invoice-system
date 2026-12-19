// A bounded, serial (one-at-a-time) async queue.
//
// The serverless Chromium binary runs single-process: launching parallel pages
// in it exhausts memory and crashes the function (ERR_INSUFFICIENT_RESOURCES).
// Renders on one function instance therefore run strictly one at a time, while
// extra requests wait in a bounded FIFO queue. Queue wait is bounded:
// - a full normal queue rejects immediately with RenderQueueSaturatedError,
// - a waiter whose deadline passes rejects with RenderDeadlineError (clear 504)
//   instead of holding the request until the platform kills it.
//
// Priority/backpressure: background warm renders use priority "low".
// - Low-priority work is skipped immediately when real (normal) work is active
//   or waiting, and at most `maxPendingLow` low jobs may wait behind an active
//   low-priority job (default 3, so a 4-variant finalize burst fits: one
//   active + three waiting).
// - Low-priority waiters never count toward the normal `maxPending` capacity,
//   and normal work always drains before low-priority waiters — so real
//   downloads can never receive 503 because of a warm backlog.

export class RenderQueueSaturatedError extends Error {
  constructor(maxPending) {
    super(`PDF render queue is full (${maxPending} waiting)`);
    this.name = "RenderQueueSaturatedError";
    this.code = "RENDER_QUEUE_SATURATED";
    this.maxPending = maxPending;
  }
}

export class RenderQueueSkippedError extends Error {
  constructor(message = "Low-priority render skipped because the renderer is busy") {
    super(message);
    this.name = "RenderQueueSkippedError";
    this.code = "RENDER_QUEUE_SKIPPED";
  }
}

export class RenderDeadlineError extends Error {
  constructor(message = "Render deadline exceeded") {
    super(message);
    this.name = "RenderDeadlineError";
    this.code = "RENDER_DEADLINE_EXCEEDED";
  }
}

export function createSerialQueue({ maxPending = 4, maxPendingLow = 3 } = {}) {
  let active = false;
  let activeEntry = null;
  const pending = [];
  const pendingLow = [];

  function stats() {
    return {
      active,
      activePriority: activeEntry?.priority ?? null,
      pending: pending.length,
      pendingLow: pendingLow.length,
      maxPending,
    };
  }

  function start(entry) {
    active = true;
    activeEntry = entry;
    Promise.resolve()
      .then(() => entry.task())
      .then(entry.resolve, entry.reject)
      .finally(() => {
        if (activeEntry === entry) {
          activeEntry = null;
          active = false;
          drain();
        }
      });
  }

  function scheduleDeadline(entry, list) {
    if (!entry.deadline) return;
    const waitMs = Math.max(0, entry.deadline - Date.now());
    entry.timer = setTimeout(() => {
      if (entry.settled) return;
      const index = list.indexOf(entry);
      if (index >= 0) list.splice(index, 1);
      entry.timer = null;
      entry.reject(new RenderDeadlineError("Render deadline exceeded while queued"));
    }, waitMs);
    if (typeof entry.timer?.unref === "function") entry.timer.unref();
  }

  function drain() {
    if (active) return;
    while (pending.length > 0 || pendingLow.length > 0) {
      // Real downloads always run before any queued warm render.
      const list = pending.length > 0 ? pending : pendingLow;
      const entry = list.shift();
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      if (entry.settled) continue;
      if (entry.deadline && Date.now() >= entry.deadline) {
        entry.reject(new RenderDeadlineError("Render deadline exceeded while queued"));
        continue;
      }
      start(entry);
      return;
    }
  }

  function run(task, { deadline, priority = "normal" } = {}) {
    return new Promise((resolve, reject) => {
      if (deadline && Date.now() >= deadline) {
        reject(new RenderDeadlineError("Render deadline exceeded before queueing"));
        return;
      }

      const isLow = priority === "low";
      const entry = {
        task,
        deadline,
        priority: isLow ? "low" : "normal",
        timer: null,
        settled: false,
        resolve: (value) => {
          if (entry.settled) return;
          entry.settled = true;
          resolve(value);
        },
        reject: (error) => {
          if (entry.settled) return;
          entry.settled = true;
          reject(error);
        },
      };

      if (isLow) {
        // Skip background warm work when real requests are active/waiting;
        // allow up to maxPendingLow low jobs to wait behind an active low render.
        if (
          (active && activeEntry?.priority === "normal") ||
          pending.length > 0 ||
          pendingLow.length >= maxPendingLow
        ) {
          reject(new RenderQueueSkippedError());
          return;
        }
        if (!active) {
          start(entry);
          return;
        }
        pendingLow.push(entry);
        scheduleDeadline(entry, pendingLow);
        return;
      }

      if (active) {
        if (pending.length >= maxPending) {
          reject(new RenderQueueSaturatedError(maxPending));
          return;
        }
        pending.push(entry);
        scheduleDeadline(entry, pending);
        return;
      }

      // Idle — normal work starts immediately (ahead of any queued low work).
      start(entry);
    });
  }

  return { run, stats };
}
