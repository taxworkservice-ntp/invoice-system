// A bounded, serial (one-at-a-time) async queue.
//
// The serverless Chromium binary runs single-process: launching parallel pages
// in it exhausts memory and crashes the function (ERR_INSUFFICIENT_RESOURCES).
// Renders on one function instance therefore run strictly one at a time, while
// extra requests wait in a bounded FIFO queue. Queue wait is bounded:
// - a full queue rejects immediately with RenderQueueSaturatedError (clear 503),
// - a waiter whose deadline passes rejects with RenderDeadlineError (clear 504)
//   instead of holding the request until the platform kills it.

export class RenderQueueSaturatedError extends Error {
  constructor(maxPending) {
    super(`PDF render queue is full (${maxPending} waiting)`);
    this.name = "RenderQueueSaturatedError";
    this.code = "RENDER_QUEUE_SATURATED";
    this.maxPending = maxPending;
  }
}

export class RenderDeadlineError extends Error {
  constructor(message = "Render deadline exceeded") {
    super(message);
    this.name = "RenderDeadlineError";
    this.code = "RENDER_DEADLINE_EXCEEDED";
  }
}

export function createSerialQueue({ maxPending = 4 } = {}) {
  let active = false;
  let activeEntry = null;
  const pending = [];

  function stats() {
    return { active, pending: pending.length, maxPending };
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

  function drain() {
    if (active) return;
    while (pending.length > 0) {
      const entry = pending.shift();
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      if (entry.settled) continue;
      if (entry.deadline && Date.now() >= entry.deadline) {
        entry.settled = true;
        entry.reject(new RenderDeadlineError("Render deadline exceeded while queued"));
        continue;
      }
      start(entry);
      return;
    }
  }

  function run(task, { deadline } = {}) {
    return new Promise((resolve, reject) => {
      if (deadline && Date.now() >= deadline) {
        reject(new RenderDeadlineError("Render deadline exceeded before queueing"));
        return;
      }

      const entry = {
        task,
        deadline,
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

      if (active) {
        if (pending.length >= maxPending) {
          reject(new RenderQueueSaturatedError(maxPending));
          return;
        }
        pending.push(entry);
        if (deadline) {
          const waitMs = Math.max(0, deadline - Date.now());
          entry.timer = setTimeout(() => {
            if (entry.settled) return;
            const index = pending.indexOf(entry);
            if (index >= 0) pending.splice(index, 1);
            entry.timer = null;
            entry.settled = true;
            reject(new RenderDeadlineError("Render deadline exceeded while queued"));
          }, waitMs);
          if (typeof entry.timer?.unref === "function") entry.timer.unref();
        }
        return;
      }

      start(entry);
    });
  }

  return { run, stats };
}
