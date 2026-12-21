import { describe, expect, it, vi } from "vitest";

const chromiumLaunch = vi.hoisted(() => vi.fn());
vi.mock("playwright-core", () => ({
  default: { chromium: { launch: chromiumLaunch } },
}));

import {
  createSerialQueue,
  RenderDeadlineError,
  RenderQueueSaturatedError,
  RenderQueueSkippedError,
} from "../../server/handlers/_lib/renderQueue.js";
import { createSingleFlight, renderFlightKey } from "../../server/handlers/_lib/singleFlight.js";
import {
  boundedTimeout,
  canMaintainSharedBrowser,
  isTransientRenderError,
  raceHardDeadline,
  remainingMs,
  RenderHardDeadlineError,
  retryResetDelayMs,
  shouldRetryRender,
} from "../../server/handlers/_lib/renderRetry.js";
import {
  MAX_SHARED_BROWSER_RENDERS,
  getSharedChromiumBrowser,
  mergeChromiumArgs,
  recycleSharedChromiumBrowserAfterRender,
  resetSharedChromiumBrowser,
} from "../../server/handlers/_lib/chromium.js";
import { parseCopyTypesParam, parsePrintExportTarget } from "../../src/lib/printExportRoute";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("render queue", () => {
  it("runs tasks strictly serialized so a single-process browser never runs parallel pages", async () => {
    const queue = createSerialQueue({ maxPending: 2 });
    const gate1 = deferred<string>();
    const order: string[] = [];
    let concurrent = 0;
    let maxConcurrent = 0;

    const runTask = (name: string, gate?: Promise<string>) => () => {
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      order.push(`start:${name}`);
      return (gate ?? Promise.resolve(name)).then((value) => {
        concurrent -= 1;
        order.push(`end:${name}`);
        return value;
      });
    };

    const first = queue.run(runTask("a", gate1.promise));
    const second = queue.run(runTask("b"));
    const third = queue.run(runTask("c"));
    expect(queue.stats()).toEqual({
      active: true,
      activePriority: "normal",
      pending: 2,
      pendingLow: 0,
      maxPending: 2,
    });
    await Promise.resolve();
    expect(order).toEqual(["start:a"]);

    gate1.resolve("a");
    expect(await Promise.all([first, second, third])).toEqual(["a", "b", "c"]);
    expect(maxConcurrent).toBe(1);
    expect(order).toEqual(["start:a", "end:a", "start:b", "end:b", "start:c", "end:c"]);
  });

  it("rejects immediately when the bounded queue is saturated", async () => {
    const queue = createSerialQueue({ maxPending: 1 });
    const gate = deferred<void>();
    const active = queue.run(() => gate.promise);
    const waiting = queue.run(async () => "queued");
    await expect(queue.run(async () => "overflow")).rejects.toBeInstanceOf(
      RenderQueueSaturatedError,
    );
    gate.resolve();
    await active;
    await expect(waiting).resolves.toBe("queued");
  });

  it("fails a queued waiter whose deadline expires while waiting", async () => {
    const queue = createSerialQueue({ maxPending: 2 });
    const gate = deferred<void>();
    const active = queue.run(() => gate.promise);
    const waiting = queue.run(async () => "late", { deadline: Date.now() + 25 });
    await expect(waiting).rejects.toBeInstanceOf(RenderDeadlineError);
    gate.resolve();
    await active;
  });

  it("continues draining after a task rejects", async () => {
    const queue = createSerialQueue({ maxPending: 2 });
    const first = queue.run(async () => {
      throw new Error("boom");
    });
    const second = queue.run(async () => "ok");
    await expect(first).rejects.toThrow("boom");
    await expect(second).resolves.toBe("ok");
  });

  it("skips low-priority warm work when real work is active or waiting", async () => {
    const queue = createSerialQueue({ maxPending: 1, maxPendingLow: 1 });
    const gate = deferred<void>();
    const normal = queue.run(async () => {
      await gate.promise;
      return "download";
    });
    await expect(queue.run(async () => "warm", { priority: "low" })).rejects.toBeInstanceOf(
      RenderQueueSkippedError,
    );
    gate.resolve();
    await expect(normal).resolves.toBe("download");
  });

  it("accepts four low-priority warm jobs (one active + three waiting) and skips a fifth", async () => {
    // maxPendingLow defaults to 3; normal capacity stays independent and small
    // so the test also proves the low backlog cannot consume normal slots.
    const queue = createSerialQueue({ maxPending: 1 });
    const gate = deferred<void>();
    const order: string[] = [];
    const runLow = (name: string, gated = false) =>
      queue.run(
        async () => {
          order.push(name);
          if (gated) await gate.promise;
          return name;
        },
        { priority: "low" },
      );

    const warm1 = runLow("warm-1", true);
    const warm2 = runLow("warm-2");
    const warm3 = runLow("warm-3");
    const warm4 = runLow("warm-4");
    expect(queue.stats()).toEqual({
      active: true,
      activePriority: "low",
      pending: 0,
      pendingLow: 3,
      maxPending: 1,
    });
    await expect(runLow("warm-5")).rejects.toBeInstanceOf(RenderQueueSkippedError);

    // A real download still gets its independent normal slot while the low
    // queue is full; a second normal job is bounded by maxPending alone.
    const download = queue.run(async () => {
      order.push("download");
      return "download";
    });
    expect(queue.stats().pending).toBe(1);
    await expect(queue.run(async () => "download-2")).rejects.toBeInstanceOf(
      RenderQueueSaturatedError,
    );

    gate.resolve();
    await expect(Promise.all([warm1, warm2, warm3, warm4, download])).resolves.toEqual([
      "warm-1",
      "warm-2",
      "warm-3",
      "warm-4",
      "download",
    ]);
    expect(order).toEqual(["warm-1", "download", "warm-2", "warm-3", "warm-4"]);
  });

  it("runs real work before queued warm work and never counts warm waiters against normal capacity", async () => {
    const queue = createSerialQueue({ maxPending: 1, maxPendingLow: 1 });
    const gate = deferred<void>();
    const order: string[] = [];

    // One active warm job, one queued warm job.
    const warmActive = queue.run(async () => {
      order.push("warm-active");
      await gate.promise;
      return "warm-active";
    }, { priority: "low" });
    const warmQueued = queue.run(async () => {
      order.push("warm-queued");
      return "warm-queued";
    }, { priority: "low" });
    // A second low job while active low + one pending low is skipped.
    await expect(
      queue.run(async () => "warm-skip", { priority: "low" }),
    ).rejects.toBeInstanceOf(RenderQueueSkippedError);

    // A real download arrives while warm is active; it queues in normal slots
    // (not blocked by the low waiter) and runs before the queued warm job.
    const normal = queue.run(async () => {
      order.push("download");
      return "download";
    });
    // Normal capacity is independent of pendingLow: one normal pending is full,
    // a second normal would get saturated, but the first was not rejected.
    await expect(queue.run(async () => "download2")).rejects.toBeInstanceOf(
      RenderQueueSaturatedError,
    );

    gate.resolve();
    await expect(Promise.all([warmActive, warmQueued, normal])).resolves.toEqual([
      "warm-active",
      "warm-queued",
      "download",
    ]);
    expect(order).toEqual(["warm-active", "download", "warm-queued"]);
  });
});

describe("single flight", () => {
  it("shares one in-flight task for the same key and clears after settle", async () => {
    const flights = createSingleFlight();
    const gate = deferred<string>();
    let calls = 0;
    const task = () => {
      calls += 1;
      return gate.promise;
    };
    const a = flights.run("doc:original", task);
    const b = flights.run("doc:original", task);
    expect(a).toBe(b);
    await Promise.resolve();
    expect(calls).toBe(1);
    expect(flights.has("doc:original")).toBe(true);

    gate.resolve("pdf");
    expect(await Promise.all([a, b])).toEqual(["pdf", "pdf"]);
    expect(flights.has("doc:original")).toBe(false);

    await flights.run("doc:original", async () => "fresh");
    expect(calls).toBe(1);
  });

  it("removes failed flights so the next request can retry", async () => {
    const flights = createSingleFlight();
    await expect(
      flights.run("key", async () => {
        throw new Error("fail");
      }),
    ).rejects.toThrow("fail");
    expect(flights.has("key")).toBe(false);
    await expect(flights.run("key", async () => "ok")).resolves.toBe("ok");
  });

  it("keys render flights by cache key + document render version (B1)", async () => {
    const cacheKey = "pdfs/u/doc/original-v5-abc.pdf";
    const v1 = renderFlightKey(cacheKey, "2026-12-18T10:00:00.000000+00:00");
    const v1Again = renderFlightKey(cacheKey, "2026-12-18T10:00:00.000000+00:00");
    const v2 = renderFlightKey(cacheKey, "2026-12-18T10:00:05.123456+00:00");

    expect(v1).toBe(v1Again);
    expect(v1).not.toBe(v2);

    const flights = createSingleFlight();
    const gate1 = deferred<string>();
    const gate2 = deferred<string>();
    const a = flights.run(v1, () => gate1.promise);
    const b = flights.run(v1Again, () => gate2.promise);
    expect(a).toBe(b);

    const postEdit = flights.run(v2, () => gate2.promise);
    expect(postEdit).not.toBe(a);

    gate1.resolve("pre-edit");
    gate2.resolve("post-edit");
    expect(await a).toBe("pre-edit");
    expect(await postEdit).toBe("post-edit");
  });
});

describe("render retry + deadlines", () => {
  it("recognises transient browser/page failures", () => {
    expect(isTransientRenderError(new Error("net::ERR_INSUFFICIENT_RESOURCES at page.goto"))).toBe(
      true,
    );
    expect(isTransientRenderError(new Error("Creating print page timed out"))).toBe(true);
    expect(isTransientRenderError(new Error("Target closed"))).toBe(true);
    expect(isTransientRenderError(new Error("browser has disconnected"))).toBe(true);
    expect(isTransientRenderError(new Error("Page crashed!"))).toBe(true);
    expect(isTransientRenderError(new Error("Chromium launch timed out"))).toBe(true);
    expect(isTransientRenderError(new Error("Chromium browser is not connected"))).toBe(true);
    expect(isTransientRenderError({ code: "RENDER_QUEUE_SKIPPED", message: "busy" })).toBe(false);
    expect(isTransientRenderError(new Error("PDF render failed (stage=selector)"))).toBe(false);
    expect(isTransientRenderError({ code: "RENDER_QUEUE_SATURATED", message: "Target closed" })).toBe(
      false,
    );
  });

  it("classifies transient console/page errors from renderInfo even with a generic error message", () => {
    const consoleFailure = Object.assign(new Error("page.waitForSelector timed out"), {
      renderInfo: {
        consoleErrors: ["Failed to load resource: net::ERR_INSUFFICIENT_RESOURCES"],
        pageErrors: [],
      },
    });
    expect(isTransientRenderError(consoleFailure)).toBe(true);

    const pageFailure = Object.assign(new Error("Protocol error"), {
      renderInfo: {
        consoleErrors: [],
        pageErrors: ["Target crashed"],
      },
    });
    expect(isTransientRenderError(pageFailure)).toBe(true);

    const contentFailure = Object.assign(new Error("page.waitForSelector timed out"), {
      renderInfo: {
        consoleErrors: ["Uncaught TypeError: cannot read properties of undefined"],
        pageErrors: [],
      },
    });
    expect(isTransientRenderError(contentFailure)).toBe(false);

    const queueFailure = Object.assign(new Error("busy"), {
      code: "RENDER_QUEUE_SATURATED",
      renderInfo: { consoleErrors: ["net::ERR_INSUFFICIENT_RESOURCES"] },
    });
    expect(isTransientRenderError(queueFailure)).toBe(false);
  });

  it("classifies the production selector failure from console errors", () => {
    const productionFailure = Object.assign(
      new Error("page.waitForSelector: Target page, context or browser has been closed"),
      {
        renderInfo: {
          stage: "selector",
          elapsed: 1855,
          consoleErrors: ["Failed to load resource: net::ERR_INSUFFICIENT_RESOURCES"],
          pageErrors: [],
        },
      },
    );
    expect(isTransientRenderError(productionFailure)).toBe(true);
    expect(
      shouldRetryRender({
        error: productionFailure,
        attempt: 0,
        deadline: 100_000,
        now: 50_000,
        minRemainingMs: 15_000,
      }),
    ).toBe(true);
  });

  it("caps the post-reset retry pause by the remaining deadline", () => {
    expect(retryResetDelayMs(100_000, 50_000)).toBe(600);
    expect(retryResetDelayMs(50_300, 50_000)).toBe(300);
    expect(retryResetDelayMs(50_000, 50_000)).toBe(0);
    expect(retryResetDelayMs(49_000, 50_000)).toBe(0);
    expect(retryResetDelayMs(Infinity, 0, 500)).toBe(500);
  });

  it("allows shared-browser maintenance only before the render deadline", () => {
    expect(canMaintainSharedBrowser(100_000, 50_000)).toBe(true);
    expect(canMaintainSharedBrowser(100_000, 100_000)).toBe(false);
    expect(canMaintainSharedBrowser(100_000, 100_001)).toBe(false);
    expect(canMaintainSharedBrowser(Infinity, 50_000)).toBe(true);
    expect(canMaintainSharedBrowser(undefined, 50_000)).toBe(true);
  });

  it("retries once only when transient and enough time remains", () => {
    const transient = new Error("net::ERR_INSUFFICIENT_RESOURCES");
    expect(
      shouldRetryRender({
        error: transient,
        attempt: 0,
        deadline: 100_000,
        now: 50_000,
        minRemainingMs: 15_000,
      }),
    ).toBe(true);
    expect(
      shouldRetryRender({
        error: transient,
        attempt: 1,
        deadline: 100_000,
        now: 50_000,
        minRemainingMs: 15_000,
      }),
    ).toBe(false);
    expect(
      shouldRetryRender({
        error: transient,
        attempt: 0,
        deadline: 60_000,
        now: 50_000,
        minRemainingMs: 15_000,
      }),
    ).toBe(false);
    expect(
      shouldRetryRender({
        error: new Error("selector timeout"),
        attempt: 0,
        deadline: 100_000,
        now: 50_000,
      }),
    ).toBe(false);
  });

  it("bounds stage timeouts by the remaining deadline and never returns a negative wait", () => {
    expect(boundedTimeout(30_000, 100_000, 50_000)).toBe(30_000);
    expect(boundedTimeout(30_000, 60_000, 50_000)).toBe(10_000);
    expect(boundedTimeout(30_000, 40_000, 50_000)).toBe(0);
    expect(remainingMs(40_000, 50_000)).toBe(0);
  });

  it("races a wedged render against the hard deadline", async () => {
    const hung = new Promise(() => undefined);
    await expect(raceHardDeadline(hung, Date.now() + 20)).rejects.toBeInstanceOf(
      RenderHardDeadlineError,
    );
    await expect(raceHardDeadline(hung, Date.now() - 1)).rejects.toMatchObject({
      code: "RENDER_HARD_DEADLINE",
    });
    await expect(raceHardDeadline(Promise.resolve("ok"), Date.now() + 5000)).resolves.toBe("ok");
  });

  it("merges serverless flags into chromium args without duplicates", () => {
    expect(
      mergeChromiumArgs(["--single-process", "--no-sandbox"], [
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--disable-gpu",
      ]),
    ).toEqual([
      "--single-process",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
    ]);
  });
});

describe("shared browser recycling", () => {
  it("recycles the shared browser after the render budget and launches a fresh one", async () => {
    const previousExecutable = process.env.CHROME_EXECUTABLE_PATH;
    process.env.CHROME_EXECUTABLE_PATH = "C:/fake/chrome.exe";
    const browsers: Array<{ close: ReturnType<typeof vi.fn>; isConnected: () => boolean }> = [];
    chromiumLaunch.mockImplementation(async () => {
      let connected = true;
      const browser = {
        isConnected: () => connected,
        on: vi.fn(),
        close: vi.fn(async () => {
          connected = false;
        }),
      };
      browsers.push(browser);
      return browser;
    });

    try {
      await resetSharedChromiumBrowser();
      const first = await getSharedChromiumBrowser();
      expect(chromiumLaunch).toHaveBeenCalledTimes(1);
      expect(MAX_SHARED_BROWSER_RENDERS).toBeGreaterThanOrEqual(8);
      expect(MAX_SHARED_BROWSER_RENDERS).toBeLessThanOrEqual(12);

      for (let i = 0; i < MAX_SHARED_BROWSER_RENDERS - 1; i++) {
        await expect(recycleSharedChromiumBrowserAfterRender(first)).resolves.toBe(false);
      }
      expect(browsers[0].close).not.toHaveBeenCalled();
      await expect(recycleSharedChromiumBrowserAfterRender(first)).resolves.toBe(true);
      expect(browsers[0].close).toHaveBeenCalledTimes(1);

      const second = await getSharedChromiumBrowser();
      expect(second).not.toBe(first);
      expect(chromiumLaunch).toHaveBeenCalledTimes(2);
      await resetSharedChromiumBrowser();
      expect(browsers[1].close).toHaveBeenCalledTimes(1);
    } finally {
      await resetSharedChromiumBrowser().catch(() => undefined);
      if (previousExecutable === undefined) delete process.env.CHROME_EXECUTABLE_PATH;
      else process.env.CHROME_EXECUTABLE_PATH = previousExecutable;
    }
  });

  it("ignores stale late recycle/reset calls after the shared browser was replaced", async () => {
    const previousExecutable = process.env.CHROME_EXECUTABLE_PATH;
    process.env.CHROME_EXECUTABLE_PATH = "C:/fake/chrome.exe";
    chromiumLaunch.mockReset();
    const browsers: Array<{ close: ReturnType<typeof vi.fn>; isConnected: () => boolean }> = [];
    chromiumLaunch.mockImplementation(async () => {
      let connected = true;
      const browser = {
        isConnected: () => connected,
        on: vi.fn(),
        close: vi.fn(async () => {
          connected = false;
        }),
      };
      browsers.push(browser);
      return browser;
    });

    try {
      await resetSharedChromiumBrowser();
      const first = await getSharedChromiumBrowser();
      await expect(resetSharedChromiumBrowser()).resolves.toBe(true);
      const second = await getSharedChromiumBrowser();
      expect(second).not.toBe(first);
      expect(chromiumLaunch).toHaveBeenCalledTimes(2);
      expect(browsers[1].close).not.toHaveBeenCalled();

      // A late continuation from the old render cannot recycle or reset the
      // newer browser, and its stale credits do not count toward the new cap.
      for (let i = 0; i < MAX_SHARED_BROWSER_RENDERS + 2; i++) {
        await expect(recycleSharedChromiumBrowserAfterRender(first)).resolves.toBe(false);
      }
      await expect(resetSharedChromiumBrowser(first)).resolves.toBe(false);
      expect(browsers[1].close).not.toHaveBeenCalled();
      expect(await getSharedChromiumBrowser()).toBe(second);
      await expect(recycleSharedChromiumBrowserAfterRender(second)).resolves.toBe(false);
      expect(browsers[1].close).not.toHaveBeenCalled();
    } finally {
      await resetSharedChromiumBrowser().catch(() => undefined);
      if (previousExecutable === undefined) delete process.env.CHROME_EXECUTABLE_PATH;
      else process.env.CHROME_EXECUTABLE_PATH = previousExecutable;
    }
  });
});

describe("print export route detection", () => {
  it("matches the export route and parses copy types + interleave", () => {
    expect(
      parsePrintExportTarget(
        "/documents/doc-1/print",
        "?export=pdf&copyTypes=original,copy&interleave=0",
      ),
    ).toEqual({ documentId: "doc-1", copyTypes: ["original", "copy"], interleave: false });
    expect(
      parsePrintExportTarget("/documents/a%2Fb/print", "?export=pdf&copyTypes=copy,original"),
    ).toEqual({ documentId: "a/b", copyTypes: ["copy", "original"], interleave: true });
    expect(parsePrintExportTarget("/documents/doc-1/print", "?export=pdf&copyType=copy")).toEqual({
      documentId: "doc-1",
      copyTypes: ["copy"],
      interleave: true,
    });
  });

  it("parses single copyTypes values instead of falling back to original", () => {
    expect(
      parsePrintExportTarget("/documents/doc-1/print", "?export=pdf&copyTypes=copy"),
    ).toEqual({
      documentId: "doc-1",
      copyTypes: ["copy"],
      interleave: true,
    });
    expect(
      parsePrintExportTarget("/documents/doc-1/print", "?export=pdf&copyTypes=original"),
    ).toEqual({
      documentId: "doc-1",
      copyTypes: ["original"],
      interleave: true,
    });
    expect(
      parsePrintExportTarget(
        "/documents/doc-1/print",
        "?export=pdf&copyTypes=garbage&copyType=copy",
      ),
    ).toEqual({
      documentId: "doc-1",
      copyTypes: ["copy"],
      interleave: true,
    });
    expect(parseCopyTypesParam(new URLSearchParams("copyTypes=copy"))).toEqual(["copy"]);
    expect(parseCopyTypesParam(new URLSearchParams("copyTypes=original"))).toEqual(["original"]);
    expect(parseCopyTypesParam(new URLSearchParams("copyTypes=copy,original"))).toEqual([
      "copy",
      "original",
    ]);
    expect(parseCopyTypesParam(new URLSearchParams("copyTypes=original,copy"))).toEqual([
      "original",
      "copy",
    ]);
    expect(parseCopyTypesParam(new URLSearchParams("copyType=copy"))).toEqual(["copy"]);
    expect(parseCopyTypesParam(new URLSearchParams(""))).toEqual(["original"]);
  });

  it("round-trips server render payload copyTypes through the export URL parser", () => {
    for (const copyTypes of [["original"], ["copy"], ["original", "copy"], ["copy", "original"]]) {
      const params = new URLSearchParams({ export: "pdf" });
      params.set("copyTypes", copyTypes.join(","));
      params.set("interleave", "1");
      const target = parsePrintExportTarget("/documents/doc-1/print", `?${params.toString()}`);
      expect(target).toEqual({ documentId: "doc-1", copyTypes, interleave: true });
    }
  });

  it("ignores normal preview pages and unrelated routes", () => {
    expect(parsePrintExportTarget("/documents/doc-1/print", "")).toBeNull();
    expect(parsePrintExportTarget("/documents/doc-1/print", "?export=other")).toBeNull();
    expect(parsePrintExportTarget("/documents/doc-1", "?export=pdf")).toBeNull();
    expect(parsePrintExportTarget("/documents/doc-1/print/extra", "?export=pdf")).toBeNull();
  });
});
