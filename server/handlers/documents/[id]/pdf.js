import { requireUser } from "../../_lib/auth.js";
import {
  getChromiumLaunchOptions,
  launchChromium,
} from "../../_lib/chromium.js";
import { ApiError, readJsonBody, sendError, sendJson } from "../../_lib/http.js";
import { getR2ObjectBytes, putR2Object } from "../../_lib/r2.js";
import { supabaseAdmin } from "../../_lib/supabase.js";
import { printSignature } from "../../_lib/printSignature.js";
import { getEnv } from "../../_lib/env.js";
import { documentPdfFilename } from "../../_lib/filename.js";
import {
  createSerialQueue,
  RenderDeadlineError,
  RenderQueueSaturatedError,
  RenderQueueSkippedError,
} from "../../_lib/renderQueue.js";
import { createSingleFlight, renderFlightKey } from "../../_lib/singleFlight.js";
import {
  boundedTimeout,
  isTransientRenderError,
  raceHardDeadline,
  retryResetDelayMs,
  shouldRetryRender,
} from "../../_lib/renderRetry.js";

function documentId(req) {
  const id = req.query.id;
  return Array.isArray(id) ? id[0] : id;
}

function normalizeCopyTypes(value) {
  if (!Array.isArray(value) || value.length === 0) return ["original"];
  const copyTypes = value.filter((item) => item === "original" || item === "copy");
  if (copyTypes.length === 0) return ["original"];
  return copyTypes.slice(0, 2);
}

// Cache variant per render configuration. Single-copy downloads share one
// key; two-copy downloads vary by order/interleave, so each used combination
// gets its own bounded key (≤4 per document).
function pdfVariant(copyTypes, interleave) {
  if (copyTypes.length === 1) return copyTypes[0];
  return `both-${copyTypes.join("-")}-il${interleave}`;
}

// The print signature is part of the key: a change to the print output —
// the code (layout version) or the workspace's print settings — invalidates
// the cached renders instead of serving the old ones.
function pdfCacheKey(userId, documentId, variant, signature) {
  return `pdfs/${userId}/${documentId}/${variant}-${signature}.pdf`;
}

function originFromRequest(req) {
  // Local dev API (npm run dev:api) only serves /api routes — the app itself
  // runs on Vite (5173). Non-/api paths would otherwise hit the prod-forward
  // fallback, so render from the Vite origin in dev. Vercel (NODE_ENV=
  // production) serves app + API on one origin and keeps request-origin logic.
  if (process.env.NODE_ENV !== "production") {
    return process.env.DEV_APP_ORIGIN || "http://localhost:5173";
  }
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const proto = req.headers["x-forwarded-proto"] || "https";
  if (!host) throw new ApiError(400, "Missing request host");
  return `${proto}://${host}`;
}

function supabaseStorageKey() {
  const supabaseUrl = getEnv("SUPABASE_URL", "VITE_SUPABASE_URL");
  const projectRef = new URL(supabaseUrl).hostname.split(".")[0];
  return `sb-${projectRef}-auth-token`;
}

function renderSession(token, user) {
  const expiresAt = Math.floor(Date.now() / 1000) + 60 * 30;
  return {
    access_token: token,
    token_type: "bearer",
    expires_in: 60 * 30,
    expires_at: expiresAt,
    refresh_token: "server-pdf-render",
    user,
  };
}

function sendPdf(res, buffer, filename) {
  const asciiFallback = filename.replace(/[^\x20-\x7E]/g, "_");
  const encodedFilename = encodeURIComponent(filename);
  res.status(200);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedFilename}`);
  res.setHeader("Cache-Control", "no-store");
  res.send(buffer);
}

// Freshness mirrors src/lib/storageApi.ts getCachedPdfFile: the cached bytes
// are valid while the files row is at least as new as the document's RENDER
// version. Every render input bumps documents.render_updated_at via
// touch-triggers (supabase/migrations/20260915120000_pdf_render_version.sql),
// so a hit can never serve bytes rendered from older content. The user-facing
// documents.updated_at is deliberately NOT used here — profile/customer edits
// bump the render version in bulk but must not move "last edited".
async function lookupFreshCache(document, variant, signature) {
  const key = pdfCacheKey(document.user_id, document.id, variant, signature);
  const { data: file, error } = await supabaseAdmin
    .from("files")
    .select("r2_key, updated_at")
    .eq("r2_key", key)
    .maybeSingle();
  if (error || !file) return null;
  if (new Date(file.updated_at).getTime() < new Date(document.render_updated_at).getTime()) return null;
  return file;
}

async function backfillPdfCache({ key, documentId, userId, filename, buffer, expectedRenderUpdatedAt }) {
  try {
    // Race guard: a render takes seconds, and the document may have been
    // edited (or a newer render may have already backfilled) while it ran.
    // Backfilling older bytes under a fresh timestamp would freeze stale
    // content in the cache permanently — so verify before writing. A skipped
    // backfill only costs one more render on the next download.
    const { data: current, error: currentError } = await supabaseAdmin
      .from("documents")
      .select("render_updated_at")
      .eq("id", documentId)
      .single();
    if (currentError || !current) return "skipped";
    if (new Date(current.render_updated_at).getTime() !== new Date(expectedRenderUpdatedAt).getTime()) return "skipped";

    await putR2Object(key, buffer, "application/pdf");
    const { error } = await supabaseAdmin.from("files").upsert(
      {
        user_id: userId,
        document_id: documentId,
        r2_key: key,
        purpose: "pdfs",
        filename,
        content_type: "application/pdf",
        size_bytes: buffer.length,
      },
      { onConflict: "r2_key" }
    );
    if (error) throw error;
    return "stored";
  } catch (error) {
    // Cache is best-effort: the freshly rendered bytes are still served.
    console.warn("[pdf-cache] backfill failed", key, error?.message || error);
    return "failed";
  }
}

// Backfill must never hold the response indefinitely (DB select + R2 PUT +
// files upsert): race it against a short budget, letting a late result finish
// in the background without blocking the PDF response.
async function backfillPdfCacheWithBudget(args, budgetMs = BACKFILL_BUDGET_MS) {
  const task = backfillPdfCache(args);
  task.catch(() => undefined);
  try {
    return await withTimeout(task, budgetMs, "PDF cache backfill timed out");
  } catch (error) {
    console.warn("[pdf-cache] backfill timed out", args.key, error?.message || error);
    return "timed_out";
  }
}

// Stage budgets for the headless render. Kept here (not inline) so the timing
// log and the actual waits can never drift apart.
//
// vercel.json: maxDuration 300 (Hobby max) + fluid compute. The render budget
// is measured from request start (preflight + queue + render) and stays well
// below the platform cap so a slow/failed render returns a clear JSON error
// instead of an opaque platform 504/function kill. Backfill has its own short
// budget; client timeout (160s) sits above worst-case server response (~130s)
// and below the 300s platform cap.
const RENDER_BUDGET_MS = 120_000;
const BACKFILL_BUDGET_MS = 10_000;
const QUEUE_MAX_PENDING = 4;
const MIN_RETRY_REMAINING_MS = 15_000;
// Short bounded pause after dropping a failed browser so the old Chromium
// process has time to release memory before the single retry launches fresh.
const RETRY_RESET_DELAY_MS = 600;
const RENDER_TIMEOUTS = {
  // Cold executable extraction happens once per instance and is separately
  // bounded so launch retries never re-extract (launch options are memoized).
  extractMs: 90_000,
  launchMs: 20_000,
  pageMs: 15_000,
  operationMs: 10_000,
  gotoMs: 30_000,
  selectorMs: 60_000,
  assetsMs: 10_000,
  pdfMs: 30_000,
  cleanupMs: 2_000,
};

// One serial queue per function instance: the single-process Chromium binary
// must not run parallel pages. Bounded pending queue + deadline-aware waits;
// warm jobs are low priority so a warm backlog can never crowd out a real
// download (normal work drains first and has its own pending capacity).
const renderQueue = createSerialQueue({ maxPending: QUEUE_MAX_PENDING });
// Single-flight per cache key + document render version: concurrent
// downloads/warms for the same content await one render; a post-edit request
// never joins a pre-edit flight.
const renderFlights = createSingleFlight();

function truncateText(value, max = 240) {
  if (typeof value !== "string") return "";
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length > max ? `${normalized.slice(0, max)}…` : normalized;
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), Math.max(1, ms));
  });
  // If the timeout wins, attach a handler so a late rejection from the raced
  // promise can never surface as an unhandled rejection.
  Promise.resolve(promise).catch(() => undefined);
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// A dedicated Chromium is launched for every PDF render (never reused across
// requests): the single-process serverless binary retains renderer memory
// after a page closes, and a warmed instance eventually fails newPage/goto
// with ERR_INSUFFICIENT_RESOURCES or a wedged target. One process at a time is
// guaranteed by the serial render queue; this points at the current attempt so
// the hard-deadline path can still close a wedged browser.
let activeRenderBrowser = null;

async function closeRenderBrowser(browser) {
  if (!browser) return;
  if (activeRenderBrowser === browser) activeRenderBrowser = null;
  try {
    await withTimeout(
      browser.close().catch(() => undefined),
      RENDER_TIMEOUTS.cleanupMs,
      "Chromium close timed out",
    );
  } catch {
    // best effort — a timed-out close cannot be awaited further
  }
}

class StageDeadlineError extends Error {
  constructor(stage) {
    super(`Render deadline exceeded at stage=${stage}`);
    this.name = "RenderDeadlineError";
    this.code = "RENDER_DEADLINE_EXCEEDED";
    this.stage = stage;
  }
}

function assertStageTime(stage, deadline) {
  if (Date.now() >= deadline) throw new StageDeadlineError(stage);
}

function stageTimeout(stage, budgetMs, deadline) {
  assertStageTime(stage, deadline);
  const timeout = boundedTimeout(budgetMs, deadline);
  if (timeout <= 0) throw new StageDeadlineError(stage);
  return timeout;
}

// Snapshot of what the headless page actually showed when a stage failed. The
// difference between the error card, the spinner, and a login redirect is the
// difference between a data bug and a slow/expired render — without it every
// failure is an opaque "Internal server error".
async function describeRenderPage(page) {
  try {
    return await page.evaluate(() => ({
      path: `${window.location.pathname}${window.location.search}`,
      title: document.title,
      sheets: document.querySelectorAll(".print-sheet").length,
      text: (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 200),
    }));
  } catch {
    return null;
  }
}

function makeRenderError(error, info) {
  const original = error instanceof Error ? error : new Error(String(error));
  const wrapped = new Error(original.message);
  wrapped.name = original.name || "Error";
  if (original.code !== undefined) wrapped.code = original.code;
  wrapped.cause = original;
  wrapped.renderInfo = info;
  return wrapped;
}

async function renderPdfAttempt({
  origin,
  storageKey,
  session,
  id,
  normalizedCopyTypes,
  interleave,
  attempt,
  deadline,
}) {
  let page;
  let browser;
  let stage = "launch";
  const startedAt = Date.now();
  const timings = { extract: 0, launch: 0, goto: 0, selector: 0, assets: 0, pdf: 0 };
  const pageErrors = [];
  const consoleErrors = [];

  try {
    const exportUrl = new URL(`/documents/${encodeURIComponent(id)}/print`, origin);
    exportUrl.searchParams.set("export", "pdf");
    exportUrl.searchParams.set("copyTypes", normalizedCopyTypes.join(","));
    exportUrl.searchParams.set("interleave", interleave);

    const launchStart = Date.now();
    // First-call executable extraction is memoized across browser resets and
    // bounded separately, so a cold extraction isn't mistaken for a hung
    // browser launch (and launch retries never re-extract).
    const extractStart = Date.now();
    const extractTimeout = stageTimeout(stage, RENDER_TIMEOUTS.extractMs, deadline);
    await withTimeout(
      getChromiumLaunchOptions(),
      extractTimeout,
      "Chromium executable preparation timed out",
    );
    timings.extract = Date.now() - extractStart;
    const launchTimeout = stageTimeout(stage, RENDER_TIMEOUTS.launchMs, deadline);
    browser = await withTimeout(
      launchChromium(),
      launchTimeout,
      "Chromium launch timed out",
    );
    activeRenderBrowser = browser;
    timings.launch = Date.now() - launchStart;
    if (!browser?.isConnected?.()) {
      throw new Error("Chromium browser is not connected");
    }

    stage = "page";
    const pageTimeout = stageTimeout(stage, RENDER_TIMEOUTS.pageMs, deadline);
    page = await withTimeout(
      browser.newPage({
        viewport: { width: 794, height: 1123 },
        deviceScaleFactor: 1,
      }),
      pageTimeout,
      "Creating print page timed out",
    );
    // The print SPA runs its own auth/data bootstrap inside this page; surface
    // its errors so a blank render is diagnosable instead of an opaque timeout.
    page.on("pageerror", (error) => {
      if (pageErrors.length < 5) pageErrors.push(truncateText(error?.message || String(error), 160));
    });
    page.on("console", (message) => {
      if (message.type() === "error" && consoleErrors.length < 5) {
        consoleErrors.push(truncateText(message.text(), 160));
      }
    });
    const pageSetupTimeout = stageTimeout(stage, RENDER_TIMEOUTS.operationMs, deadline);
    await withTimeout(page.emulateMedia({ media: "screen" }), pageSetupTimeout, "emulateMedia timed out");

    await withTimeout(
      page.addInitScript(
        ({ key, sess }) => {
          window.localStorage.setItem(key, JSON.stringify(sess));
        },
        {
          key: storageKey,
          sess: session,
        },
      ),
      pageSetupTimeout,
      "addInitScript timed out",
    );

    // domcontentloaded + explicit readiness beats networkidle: idle never
    // fires while any connection lingers and always costs the full tail.
    stage = "goto";
    const gotoStart = Date.now();
    const gotoTimeout = stageTimeout(stage, RENDER_TIMEOUTS.gotoMs, deadline);
    await page.goto(exportUrl.toString(), {
      waitUntil: "domcontentloaded",
      timeout: gotoTimeout,
    });
    timings.goto = Date.now() - gotoStart;

    stage = "selector";
    const selectorStart = Date.now();
    const selectorTimeout = stageTimeout(stage, RENDER_TIMEOUTS.selectorMs, deadline);
    await page.waitForSelector(".print-sheet", {
      timeout: selectorTimeout,
    });
    timings.selector = Date.now() - selectorStart;

    stage = "assets";
    const assetsStart = Date.now();
    const assetsTimeout = stageTimeout(stage, RENDER_TIMEOUTS.assetsMs, deadline);
    await withTimeout(
      page.evaluate(async (capMs) => {
        // The export root sets data-print-ready once fonts + images have
        // settled; wait for that signal when present, else fall back to the
        // legacy direct wait (unchanged behaviour for any page without it).
        // Only wait on the observer when the marker attribute is present: a
        // stale pre-marker bundle falls straight through to the legacy wait.
        const hasReadySignal = () =>
          document.documentElement.dataset.printReady === "true";
        let gotSignal = hasReadySignal();
        if (!gotSignal && document.querySelector('.print-export-stack[data-print-export="true"]')) {
          gotSignal = await new Promise((resolve) => {
            let done = false;
            const root = document.documentElement;
            const finish = (value) => {
              if (done) return;
              done = true;
              observer.disconnect();
              clearTimeout(timer);
              resolve(value);
            };
            const observer = new MutationObserver(() => {
              if (hasReadySignal()) finish(true);
            });
            observer.observe(root, { attributes: true, attributeFilter: ["data-print-ready"] });
            const timer = setTimeout(() => finish(hasReadySignal()), capMs);
          });
        }
        if (gotSignal) return;

        // Cap fonts too: a never-settling fonts.ready must not hold the page
        // evaluate past the stage budget.
        if (document.fonts?.ready) {
          await Promise.race([
            document.fonts.ready.then(() => undefined),
            new Promise((resolve) => setTimeout(resolve, capMs)),
          ]);
        }
        // Logos load via the image proxy — never freeze them out of a cached
        // PDF, but cap the wait so one slow asset can't stall the render.
        const pending = Array.from(document.images).filter((img) => !img.complete);
        if (pending.length > 0) {
          await Promise.race([
            Promise.all(
              pending.map(
                (img) =>
                  new Promise((resolve) => {
                    img.addEventListener("load", resolve, { once: true });
                    img.addEventListener("error", resolve, { once: true });
                  }),
              ),
            ),
            new Promise((resolve) => setTimeout(resolve, capMs)),
          ]);
        }
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }, assetsTimeout),
      assetsTimeout + 1500,
      "Asset readiness wait timed out",
    );
    timings.assets = Date.now() - assetsStart;

    stage = "pdf";
    assertStageTime(stage, deadline);
    // Never render a silently clipped PDF: if any planned sheet is taller than
    // A4 (e.g. the fixed footer/terms/note alone cannot fit at a large custom
    // scale), block the export with a clear error instead of clipping the
    // signature/payment band. Matches the preview's overflow gate.
    const overflowTimeout = stageTimeout(stage, RENDER_TIMEOUTS.operationMs, deadline);
    const overflowingPages = await withTimeout(
      page.evaluate(() => {
        const limitMm = 297.2;
        const mmPerPx = 25.4 / 96;
        return Array.from(document.querySelectorAll(".print-sheet"))
          .map((sheet, index) => ({
            page: index + 1,
            heightMm: sheet.offsetHeight * mmPerPx,
          }))
          .filter((sheet) => sheet.heightMm > limitMm)
          .map((sheet) => ({
            page: sheet.page,
            heightMm: Math.round(sheet.heightMm * 100) / 100,
          }));
      }),
      overflowTimeout,
      "Overflow check timed out",
    );
    if (overflowingPages.length > 0) {
      const detail = overflowingPages
        .map((sheet) => `หน้า ${sheet.page} (${sheet.heightMm} มม.)`)
        .join(", ");
      throw new ApiError(
        422,
        `ไม่สามารถสร้าง PDF ได้: ${detail} เกินขนาดกระดาษ A4 กรุณาลดขนาดตัวอักษร ลดเงื่อนไขท้ายเอกสาร หรือแบ่งรายการออกเป็นหลายหน้า`,
      );
    }
    const styleTimeout = stageTimeout(stage, RENDER_TIMEOUTS.operationMs, deadline);
    await withTimeout(
      page.addStyleTag({ content: "@page { margin: 0 !important; }" }),
      styleTimeout,
      "addStyleTag timed out",
    );

    const useExplicitPageSize = process.env.PDF_USE_EXPLICIT_PAGE_SIZE !== "false";
    const pdfOptions = {
      printBackground: true,
      preferCSSPageSize: false,
      margin: { top: "0", right: "0", bottom: "0", left: "0" },
    };
    if (useExplicitPageSize) {
      pdfOptions.width = "210mm";
      pdfOptions.height = "297mm";
    } else {
      pdfOptions.format = "A4";
    }

    const pdfStart = Date.now();
    const pdfTimeout = stageTimeout(stage, RENDER_TIMEOUTS.pdfMs, deadline);
    const pdfPromise = page.pdf(pdfOptions);
    // If the deadline wins the race the page is closed in finally below;
    // swallow the late rejection so it never surfaces as unhandled.
    pdfPromise.catch(() => undefined);
    const buffer = await withTimeout(
      pdfPromise,
      pdfTimeout,
      `PDF generation exceeded ${pdfTimeout}ms`,
    );
    timings.pdf = Date.now() - pdfStart;
    return { buffer, timings, pageErrors, consoleErrors, stage, attempt };
  } catch (error) {
    // An explicit overflow block (422) is a clear user-facing refusal, not a
    // transient render failure: do not wrap it into a generic 502.
    if (error instanceof ApiError && error.status === 422) throw error;
    const pageState = page
      ? await withTimeout(
          describeRenderPage(page),
          RENDER_TIMEOUTS.cleanupMs,
          "describeRenderPage timed out",
        ).catch(() => null)
      : null;
    const info = {
      stage,
      timings,
      pageState,
      pageErrors,
      consoleErrors,
      elapsed: Date.now() - startedAt,
      attempt,
    };
    throw makeRenderError(error, info);
  } finally {
    if (page) {
      try {
        await withTimeout(
          page.close().catch(() => undefined),
          RENDER_TIMEOUTS.cleanupMs,
          "page close timed out",
        );
      } catch {
        // The browser is dedicated to this attempt and is closed below.
      }
    }
    if (browser) {
      await closeRenderBrowser(browser);
    }
  }
}

async function renderPdfWithRetry(params, { deadline }) {
  let attempt = 0;
  let lastError;
  const totalStartedAt = Date.now();

  while (attempt <= 1) {
    if (Date.now() >= deadline) {
      if (attempt === 0) throw new ApiError(504, "PDF render timed out before starting.");
      break;
    }
    try {
      const result = await renderPdfAttempt({ ...params, attempt, deadline });
      console.log(
        "[pdf-render]",
        JSON.stringify({
          id: params.id,
          ok: true,
          attempt,
          stage: result.stage,
          timings: { ...result.timings, total: Date.now() - totalStartedAt },
          pageErrors: result.pageErrors.length,
          consoleErrors: result.consoleErrors.length,
        }),
      );
      return { buffer: result.buffer, attempt };
    } catch (error) {
      if (error instanceof ApiError && error.status === 422) throw error;
      lastError = error;
      const info = error?.renderInfo || {};
      const now = Date.now();
      const willRetry = shouldRetryRender({
        error,
        attempt,
        deadline,
        now,
        minRemainingMs: MIN_RETRY_REMAINING_MS,
      });
      console.error(
        "[pdf-render] attempt failed",
        JSON.stringify({
          id: params.id,
          attempt,
          stage: info.stage,
          elapsed: info.elapsed,
          timings: info.timings,
          willRetry,
          pageState: info.pageState,
          pageErrors: info.pageErrors,
          consoleErrors: info.consoleErrors,
          reason: truncateText(error?.message || String(error), 200),
        }),
      );
      if (!willRetry) break;
      attempt += 1;
      // The failed attempt already closed its dedicated browser in `finally`;
      // pause briefly (bounded by the deadline) so the process can release
      // memory before the retry launches a fresh Chromium.
      const retryDelayMs = retryResetDelayMs(deadline, Date.now(), RETRY_RESET_DELAY_MS);
      if (retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
  }

  const info = lastError?.renderInfo || {};
  const totalElapsed = Date.now() - totalStartedAt;
  const deadlineExceeded =
    lastError?.code === "RENDER_DEADLINE_EXCEEDED" ||
    Date.now() >= deadline - 5 ||
    Boolean(info.stage && /deadline/i.test(String(lastError?.message || "")));
  const parts = [
    `stage=${info.stage || "unknown"}`,
    `elapsed=${totalElapsed}ms`,
    `reason=${truncateText(lastError?.message || String(lastError), 200)}`,
  ];
  if (info.pageState) {
    parts.push(`url=${info.pageState.path}`, `sheets=${info.pageState.sheets}`);
    if (info.pageState.text) parts.push(`text="${truncateText(info.pageState.text, 160)}"`);
  }
  if (info.pageErrors?.length > 0) parts.push(`pageerror="${info.pageErrors[0]}"`);
  if (info.consoleErrors?.length > 0) parts.push(`console="${info.consoleErrors[0]}"`);

  console.error(
    "[pdf-render] failed",
    JSON.stringify({
      id: params.id,
      attempt,
      stage: info.stage,
      timings: { ...(info.timings || {}), total: totalElapsed },
      pageState: info.pageState,
      pageErrors: info.pageErrors,
      consoleErrors: info.consoleErrors,
      deadlineExceeded,
      reason: truncateText(lastError?.message || String(lastError), 200),
    }),
  );

  // 504 for a deadline timeout, 502 for any other render failure. Both carry
  // a clear message that is safe to surface to the client.
  throw new ApiError(
    deadlineExceeded ? 504 : 502,
    `PDF render failed (${parts.join(" ")})`,
  );
}

async function renderPdfQueued(params, deadline, { priority = "normal" } = {}) {
  const task = async () => {
    try {
      return await raceHardDeadline(renderPdfWithRetry(params, { deadline }), deadline);
    } catch (error) {
      if (error?.code === "RENDER_HARD_DEADLINE") {
        // A wedged Playwright await must not keep the dedicated browser (or
        // the serial queue slot) occupied: close it before releasing.
        const wedgedBrowser = activeRenderBrowser;
        await closeRenderBrowser(wedgedBrowser);
        throw new ApiError(504, "PDF render exceeded the hard render deadline.");
      }
      throw error;
    }
  };

  try {
    return await renderQueue.run(task, { deadline, priority });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof RenderQueueSaturatedError) {
      throw new ApiError(503, "PDF renderer is busy, please try again in a moment.");
    }
    if (error instanceof RenderQueueSkippedError) {
      throw new ApiError(503, "PDF renderer is busy, please try again in a moment.");
    }
    if (error instanceof RenderDeadlineError) {
      throw new ApiError(504, "PDF render timed out while waiting in the render queue.");
    }
    throw error;
  }
}

export default async function handler(req, res) {
  const requestStartedAt = Date.now();
  try {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      throw new ApiError(405, "Method not allowed");
    }

    const id = documentId(req);
    if (!id) throw new ApiError(400, "Missing document id");

    const authHeader = req.headers.authorization || req.headers.Authorization;
    const token = authHeader?.startsWith("Bearer ") ? authHeader.slice("Bearer ".length).trim() : "";
    const user = await requireUser(req);
    const body = readJsonBody(req);
    const { copyTypes } = body;
    const normalizedCopyTypes = normalizeCopyTypes(copyTypes);
    // Two-copy page order: interleave pages (default) or print each copy
    // complete first (?interleave=0). Always forwarded explicitly.
    const interleave = body.interleave === 0 ? "0" : "1";
    // Warm mode (background pre-render after finalize): render + backfill
    // the cache, then reply with JSON instead of shipping PDF bytes to a
    // caller that would discard them.
    const warm = body.warm === true;

    const { data: profile, error: profileError } = await supabaseAdmin
      .from("profiles")
      .select("id, role")
      .eq("id", user.id)
      .single();

    if (profileError || !profile) throw new ApiError(403, "Profile not found");

    const { data: document, error: documentError } = await supabaseAdmin
      .from("documents")
      .select("id, user_id, doc_type, doc_number, issue_date, customer_id, updated_at, render_updated_at")
      .eq("id", id)
      .single();

    if (documentError || !document) throw new ApiError(404, "Document not found");
    // The client sends the layout version it rendered with; the settings
    // fingerprint is added here, so the warm (which knows no settings) and
    // the download land on the same key.
    const signature = await printSignature(document.user_id, body.layoutVersion);
    if (profile.role !== "admin" && document.user_id !== user.id) {
      throw new ApiError(403, "Forbidden");
    }

    const { data: customer } = document.customer_id
      ? await supabaseAdmin
          .from("customers")
          .select("code, name")
          .eq("id", document.customer_id)
          .maybeSingle()
      : { data: null };

    const nameVariant =
      normalizedCopyTypes.length > 1
        ? "both"
        : normalizedCopyTypes[0] === "copy"
          ? "copy"
          : "original";
    const filename = documentPdfFilename({
      docNumber: document.doc_number,
      issueDate: document.issue_date,
      customerCode: customer?.code,
      customerName: customer?.name,
      variant: nameVariant,
    });
    const variant = pdfVariant(normalizedCopyTypes, interleave);
    const cacheKey = pdfCacheKey(document.user_id, document.id, variant, signature);

    // Fast path: serve cached bytes rendered from identical content.
    const cached = await lookupFreshCache(document, variant, signature);
    if (cached) {
      try {
        const { bytes } = await getR2ObjectBytes(cached.r2_key);
        res.setHeader("X-PDF-Cache", "hit");
        console.log(
          "[pdf-cache]",
          JSON.stringify({
            id,
            variant,
            version: document.render_updated_at,
            cache: "hit",
            warm,
            ms: Date.now() - requestStartedAt,
          }),
        );
        if (warm) return sendJson(res, 200, { success: true, cached: true });
        return sendPdf(res, Buffer.from(bytes), filename);
      } catch (error) {
        // Orphan row (object gone) or transient storage error: fall through
        // to a fresh render, which also repairs the cache.
        console.warn("[pdf-cache] serve failed, re-rendering", cacheKey, error?.message || error);
      }
    }

    // Slow path (first download, or content changed since last render).
    // Single-flight per cache key + document render version: concurrent
    // requests for the same content await one render; a post-edit request uses
    // a distinct flight and can never inherit stale pre-edit bytes.
    const flightKey = renderFlightKey(cacheKey, document.render_updated_at);
    const renderDeadline = requestStartedAt + RENDER_BUDGET_MS;
    const result = await renderFlights.run(flightKey, async () => {
      // Re-check inside the flight: another render may have backfilled the
      // cache between our initial lookup and entering the single-flight.
      const fresh = await lookupFreshCache(document, variant, signature);
      if (fresh) {
        try {
          const { bytes } = await getR2ObjectBytes(fresh.r2_key);
          return { buffer: Buffer.from(bytes), cacheStatus: "hit", attempt: 0, backfill: "skipped" };
        } catch (error) {
          console.warn("[pdf-cache] serve failed, re-rendering", cacheKey, error?.message || error);
        }
      }

      const rendered = await renderPdfQueued(
        {
          origin: originFromRequest(req),
          storageKey: supabaseStorageKey(),
          session: renderSession(token, user),
          id,
          normalizedCopyTypes,
          interleave,
        },
        renderDeadline,
        { priority: warm ? "low" : "normal" },
      );
      const backfill = await backfillPdfCacheWithBudget({
        key: cacheKey,
        documentId: document.id,
        userId: document.user_id,
        filename,
        buffer: rendered.buffer,
        expectedRenderUpdatedAt: document.render_updated_at,
      });
      return {
        buffer: rendered.buffer,
        cacheStatus: "miss",
        attempt: rendered.attempt,
        backfill,
      };
    });

    res.setHeader("X-PDF-Cache", result.cacheStatus);
    console.log(
      "[pdf-cache]",
      JSON.stringify({
        id,
        variant,
        version: document.render_updated_at,
        cache: result.cacheStatus,
        warm,
        attempt: result.attempt,
        backfill: result.backfill,
        ms: Date.now() - requestStartedAt,
      }),
    );
    if (warm) return sendJson(res, 200, { success: true, cached: result.cacheStatus === "hit" });
    return sendPdf(res, result.buffer, filename);
  } catch (error) {
    return sendError(res, error);
  }
}
