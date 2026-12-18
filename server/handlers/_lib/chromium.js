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
// needed for DOM/PDF rendering and burns memory and /tmp).
const SERVERLESS_EXTRA_ARGS = ["--disable-dev-shm-usage", "--disable-gpu"];

// Chromium launches can fail transiently under concurrency: @sparticuz/chromium
// writes /tmp/chromium, and a second launch on the same instance can exec it
// mid-write (ETXTBSY) or while it is briefly locked (EBUSY/EAGAIN). These are
// retryable — the writer finishes and the exec succeeds.
const RETRYABLE_LAUNCH_CODES = ["ETXTBSY", "EBUSY", "EAGAIN"];
const LAUNCH_RETRY_ATTEMPTS = 4;
const LAUNCH_RETRY_BASE_DELAY_MS = 250;

function isRetryableLaunchError(error) {
  const code = error?.code || error?.errno;
  if (code && RETRYABLE_LAUNCH_CODES.includes(code)) return true;
  const message = String(error?.message || "");
  return RETRYABLE_LAUNCH_CODES.some((candidate) => message.includes(candidate));
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function settleWithin(promise, ms) {
  return Promise.race([
    promise,
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      if (typeof timer?.unref === "function") timer.unref();
    }),
  ]);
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
    // Disable the graphics stack before executable extraction/launch: avoids
    // the SwiftShader extraction and WebGL memory overhead on serverless.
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
 * Kept for callers that want an isolated browser (WHT certificate render).
 * PDF renders should use getSharedChromiumBrowser() below.
 */
export async function launchChromium() {
  const options = await getChromiumLaunchOptions();
  return launchWithRetry(options);
}

// --- shared warm browser (PDF renders) -----------------------------------

let sharedBrowserPromise = null;
let currentBrowserProcess = null;
let exitHookInstalled = false;

function ensureExitHook() {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  // Synchronous best-effort cleanup if the Node process exits normally
  // (dev server shutdown / tests). Without it a warm Chromium child could
  // outlive a short-lived local API process.
  process.once("exit", () => {
    try {
      if (currentBrowserProcess && currentBrowserProcess.exitCode == null) {
        currentBrowserProcess.kill("SIGKILL");
      }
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
    currentBrowserProcess = browser.process?.() || null;
    ensureExitHook();
    browser.on("disconnected", () => {
      if (sharedBrowserPromise === promise) sharedBrowserPromise = null;
      if (currentBrowserProcess && currentBrowserProcess.exitCode != null) {
        currentBrowserProcess = null;
      }
    });
    return browser;
  })();

  sharedBrowserPromise = promise;
  promise.then(
    (browser) => {
      // A reset/relaunch happened while this launch was in flight: close the
      // orphan so no browser process leaks.
      if (sharedBrowserPromise !== promise) {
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
  if (browser?.isConnected?.()) return browser;

  if (sharedBrowserPromise) sharedBrowserPromise = null;
  browser = await startSharedBrowser();
  if (!browser?.isConnected?.()) {
    throw new Error("Chromium browser is not connected");
  }
  return browser;
}

/**
 * Drop the shared browser (after a crash/disconnect or before retrying a
 * transient render failure). Safe to call concurrently: the memo is cleared
 * synchronously so new callers launch fresh, and the old browser is closed.
 */
export async function resetSharedChromiumBrowser() {
  const pending = sharedBrowserPromise;
  sharedBrowserPromise = null;
  const child = currentBrowserProcess;
  currentBrowserProcess = null;

  if (pending) {
    let browser;
    try {
      browser = await settleWithin(pending, 1500);
    } catch {
      browser = null;
    }
    if (browser?.close) {
      try {
        await settleWithin(browser.close(), 2000);
      } catch {
        // ignore — killed below if still alive
      }
    }
  }
  try {
    if (child && child.exitCode == null) child.kill("SIGKILL");
  } catch {
    // ignore
  }
}

export async function closeSharedChromiumBrowser() {
  await resetSharedChromiumBrowser();
}
