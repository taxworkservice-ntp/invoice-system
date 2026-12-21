import fs from "node:fs";
import chromium from "@sparticuz/chromium";
import playwright from "playwright-core";

const LOCAL_CHROME_CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
];

// Serverless/Linux-only flags: avoid /dev/shm (small in Lambda) and disable
// GPU work (Chromium's bundled headless shell has no GPU; SwiftShader is not
// needed for DOM/PDF rendering and burns memory).
const SERVERLESS_EXTRA_ARGS = ["--disable-dev-shm-usage", "--disable-gpu"];

// Chromium launches can fail transiently under concurrency: @sparticuz/chromium
// writes /tmp/chromium, and a second launch on the same instance can exec it
// mid-write (ETXTBSY) or while it is briefly locked (EBUSY/EAGAIN). These are
// retryable — the writer finishes and the exec succeeds.
const RETRYABLE_LAUNCH_CODES = ["ETXTBSY", "EBUSY", "EAGAIN"];
const LAUNCH_RETRY_ATTEMPTS = 4;
const LAUNCH_RETRY_BASE_DELAY_MS = 250;

const RESET_PENDING_MS = 1500;
const RESET_CLOSE_MS = 2000;

function isRetryableLaunchError(error) {
  const code = error?.code || error?.errno;
  if (code && RETRYABLE_LAUNCH_CODES.includes(code)) return true;
  const message = String(error?.message || "");
  return RETRYABLE_LAUNCH_CODES.some((candidate) => message.includes(candidate));
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Race a promise against a timeout, always clearing the timer on settle. */
function raceTimeout(promise, ms) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve({ timedOut: true, value: undefined, error: undefined });
    }, Math.max(1, ms));
    if (typeof timer?.unref === "function") timer.unref();

    Promise.resolve(promise).then(
      (value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ timedOut: false, value, error: undefined });
      },
      (error) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ timedOut: false, value: undefined, error });
      },
    );
  });
}

export function mergeChromiumArgs(baseArgs = [], extraArgs = []) {
  const merged = [];
  const seen = new Set();
  for (const arg of [...baseArgs, ...extraArgs]) {
    if (typeof arg !== "string" || !arg) continue;
    if (seen.has(arg)) continue;
    seen.add(arg);
    merged.push(arg);
  }
  return merged;
}

async function findLocalChromium() {
  for (const candidate of LOCAL_CHROME_CANDIDATES) {
    try {
      await fs.promises.access(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return undefined;
}

export async function getChromiumExecutablePath() {
  if (process.platform === "linux") {
    // Disable the graphics stack before launch: this removes the WebGL/ANGLE/
    // SwiftShader flags from chromium.args and avoids GPU memory overhead.
    // (Note: @sparticuz/chromium v149's executablePath() still extracts the
    // swiftshader archive, but it is never used when graphics are disabled.)
    chromium.setGraphicsMode = false;
  }
  if (process.env.CHROME_EXECUTABLE_PATH) return process.env.CHROME_EXECUTABLE_PATH;
  if (process.platform === "linux") return chromium.executablePath();
  const local = await findLocalChromium();
  if (!local) {
    throw new Error(
      `@sparticuz/chromium ships a Linux binary and cannot run on ${process.platform}. Install Google Chrome or set CHROME_EXECUTABLE_PATH to a Chrome/Edge executable.`,
    );
  }
  return local;
}

async function buildChromiumLaunchOptions() {
  const executablePath = await getChromiumExecutablePath();
  if (process.platform === "linux") {
    return {
      executablePath,
      args: mergeChromiumArgs(chromium.args, SERVERLESS_EXTRA_ARGS),
      headless: chromium.headless,
    };
  }
  return {
    executablePath,
    args: [],
    headless: true,
  };
}

// Memoized so concurrent renders share a single executablePath() extraction
// instead of racing to write /tmp/chromium — the root of the ETXTBSY failures.
// Survives browser resets: retrying a launch never re-extracts the binary.
// Reset on failure so a later request can retry the extraction.
let launchOptionsPromise;

/**
 * Launch options for playwright.chromium.launch().
 *
 * @sparticuz/chromium's args (--single-process, --no-zygote, headless shell)
 * are tuned for its bundled AWS Lambda binary — system Chrome on macOS hangs
 * in newPage() with them, so local/dev launches use plain headless Chrome.
 * Linux (production) keeps the bundled binary + its args unchanged, plus the
 * serverless-safe memory flags.
 */
export function getChromiumLaunchOptions() {
  if (!launchOptionsPromise) {
    launchOptionsPromise = buildChromiumLaunchOptions().catch((error) => {
      launchOptionsPromise = undefined;
      throw error;
    });
  }
  return launchOptionsPromise;
}

async function launchWithRetry(options) {
  let lastError;
  for (let attempt = 0; attempt < LAUNCH_RETRY_ATTEMPTS; attempt++) {
    try {
      return await playwright.chromium.launch(options);
    } catch (error) {
      lastError = error;
      if (!isRetryableLaunchError(error) || attempt === LAUNCH_RETRY_ATTEMPTS - 1) throw error;
      const waitMs = LAUNCH_RETRY_BASE_DELAY_MS * (attempt + 1);
      console.warn("[chromium] launch retry", {
        attempt: attempt + 1,
        waitMs,
        reason: String(error?.message || error),
      });
      await delay(waitMs);
    }
  }
  throw lastError;
}

/**
 * Launch a fresh headless Chromium. Retries the transient spawn races that
 * concurrent PDF renders hit on a shared serverless instance. Each attempt
 * reuses the memoized executable path, so retries never re-extract the binary.
 *
 * The PDF render handler intentionally launches one browser per render and
 * closes it in `finally` (reusing a single-process serverless browser across
 * renders leaked renderer memory until newPage/goto failed with
 * ERR_INSUFFICIENT_RESOURCES); the shared-browser helpers below remain for
 * explicit reuse outside that path.
 */
export async function launchChromium() {
  const options = await getChromiumLaunchOptions();
  return launchWithRetry(options);
}

// --- shared warm browser (PDF renders) -----------------------------------

// A warm browser on a long-lived serverless instance can accumulate renderer
// memory/processes across renders; recycle it after a bounded number of
// successful renders so the next render starts from a fresh Chromium.
export const MAX_SHARED_BROWSER_RENDERS = 10;

let sharedBrowserPromise = null;
let sharedBrowser = null;
let sharedBrowserRenderCount = 0;
let exitHookInstalled = false;

function ensureExitHook() {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  // Best-effort only: Playwright's Browser exposes no child-process handle,
  // and the browser normally exits when its pipe closes with this process.
  // Asking it to close on exit is harmless and helps when the event loop is
  // still draining; it is not guaranteed to complete before process exit.
  process.once("exit", () => {
    const browser = sharedBrowser;
    if (!browser) return;
    try {
      void browser.close().catch(() => undefined);
    } catch {
      // ignore
    }
  });
}

function startSharedBrowser() {
  if (sharedBrowserPromise) return sharedBrowserPromise;

  const promise = (async () => {
    const options = await getChromiumLaunchOptions();
    const browser = await launchWithRetry(options);
    ensureExitHook();
    browser.on("disconnected", () => {
      if (sharedBrowserPromise === promise) sharedBrowserPromise = null;
      if (sharedBrowser === browser) {
        sharedBrowser = null;
        sharedBrowserRenderCount = 0;
      }
    });
    return browser;
  })();

  sharedBrowserPromise = promise;
  promise.then(
    (browser) => {
      // A reset/relaunch happened while this launch was in flight: close the
      // orphan so no browser instance leaks.
      if (sharedBrowserPromise === promise) {
        sharedBrowser = browser;
        sharedBrowserRenderCount = 0;
      } else {
        browser.close().catch(() => undefined);
      }
    },
    () => {
      if (sharedBrowserPromise === promise) sharedBrowserPromise = null;
    },
  );
  return promise;
}

/**
 * Return one warm, connected browser for this function instance. The browser
 * is launched once and reused across renders; a disconnected/crashed browser
 * is discarded and relaunched on the next call.
 */
export async function getSharedChromiumBrowser() {
  let browser = await startSharedBrowser();
  if (browser?.isConnected?.()) {
    if (sharedBrowser !== browser) sharedBrowser = browser;
    ensureExitHook();
    return browser;
  }

  if (sharedBrowserPromise) sharedBrowserPromise = null;
  if (sharedBrowser === browser) sharedBrowser = null;
  browser = await startSharedBrowser();
  if (!browser?.isConnected?.()) {
    throw new Error("Chromium browser is not connected");
  }
  sharedBrowser = browser;
  return browser;
}

/**
 * Drop the shared browser (after a crash/disconnect, a hard render deadline,
 * or before retrying a transient render failure). The memo is cleared
 * synchronously so new callers launch fresh; the old browser is closed with a
 * bounded wait so a hung close cannot wedge the caller. Any launch that was
 * still in flight when reset ran closes itself when it eventually resolves.
 *
 * When `expectedBrowser` is given, the reset only runs while that exact
 * browser is still the shared instance — a late continuation from an
 * abandoned request can never reset a newer browser. Returns whether it acted.
 *
 * Launch options (`launchOptionsPromise`) deliberately survive: a reset must
 * not re-extract the Chromium binary.
 */
export async function resetSharedChromiumBrowser(expectedBrowser) {
  if (expectedBrowser !== undefined && sharedBrowser !== expectedBrowser) return false;
  const pending = sharedBrowserPromise;
  const known = sharedBrowser;
  sharedBrowserPromise = null;
  sharedBrowser = null;
  sharedBrowserRenderCount = 0;

  let browser = known;
  if (!browser && pending) {
    const pendingResult = await raceTimeout(pending, RESET_PENDING_MS);
    if (!pendingResult.timedOut && pendingResult.value) {
      browser = pendingResult.value;
    }
  }
  if (browser?.close) {
    try {
      await raceTimeout(browser.close(), RESET_CLOSE_MS);
    } catch {
      // ignore — best effort; a timed-out close cannot be awaited further
    }
  }
  return true;
}

/**
 * Count a completed render and recycle the shared browser once it reaches its
 * render budget. The memo is cleared by resetSharedChromiumBrowser so the next
 * render launches a fresh browser. Returns true when a recycle happened.
 *
 * `expectedBrowser` ties the credit/reset to the browser that rendered this
 * document: if the shared browser has already been replaced (hard-deadline
 * reset), the late credit is ignored and the newer browser is untouched.
 */
export async function recycleSharedChromiumBrowserAfterRender(
  expectedBrowser,
  limit = MAX_SHARED_BROWSER_RENDERS,
) {
  if (expectedBrowser !== undefined && sharedBrowser !== expectedBrowser) return false;
  if (!Number.isFinite(limit) || limit < 1) return false;
  sharedBrowserRenderCount += 1;
  if (sharedBrowserRenderCount < limit) return false;
  console.log(
    "[chromium] recycling shared browser",
    JSON.stringify({ renders: sharedBrowserRenderCount, limit }),
  );
  await resetSharedChromiumBrowser(expectedBrowser);
  return true;
}

export async function closeSharedChromiumBrowser() {
  await resetSharedChromiumBrowser();
}
