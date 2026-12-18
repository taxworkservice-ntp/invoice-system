/**
 * Cross-device blob download helper for print-page downloads.
 *
 * - Mobile Safari/Chrome: try the native share sheet first (when files are
 *   shareable AND the click's user activation is still valid), otherwise fall
 *   back to an anchor download + delayed tab open for Safari builds that
 *   ignore `download` on blob URLs.
 * - Desktop: plain anchor download.
 * - Object URLs are created lazily (only when a browser download is actually
 *   needed) and kept alive long enough for the navigation/download to start.
 * - Share is bounded by the caller's cancel signal and a safety timeout so a
 *   stuck native sheet can never leave the UI spinning forever.
 */

const MOBILE_UA_RE = /Mobi|Android|iPhone|iPad|iPod/i;
const SHARE_TIMEOUT_MS = 30_000;

export function isMobileBrowser(
  userAgent: string = typeof navigator !== "undefined" ? navigator.userAgent : "",
  width: number = typeof window !== "undefined" ? window.innerWidth : 1024,
): boolean {
  return width < 768 || MOBILE_UA_RE.test(userAgent);
}

export interface SaveBlobOptions {
  mimeType?: string;
  /** Override the mobile-detection for tests/embedding. */
  mobile?: boolean;
  /** User-cancel signal (aborts a pending share sheet). */
  signal?: AbortSignal;
}

type ShareOutcome = "shared" | "dismissed" | "fallback";

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

function runShare(
  sharePromise: Promise<void>,
  signal?: AbortSignal,
  timeoutMs: number = SHARE_TIMEOUT_MS,
): Promise<ShareOutcome> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new DOMException("Aborted", "AbortError"));
    };
    const cleanup = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      signal?.removeEventListener("abort", onAbort);
    };
    const finish = (outcome: ShareOutcome) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(outcome);
    };

    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => {
      console.warn("Native share did not settle in time; falling back to browser download.");
      finish("fallback");
    }, timeoutMs);

    sharePromise.then(
      () => finish("shared"),
      (error) => {
        if (isAbortError(error)) {
          // User dismissed the share sheet — not an error, do not download.
          finish("dismissed");
        } else {
          console.warn("Native share unavailable; falling back to browser download:", error);
          finish("fallback");
        }
      },
    );
  });
}

export async function saveBlobToDevice(
  blob: Blob,
  filename: string,
  options: SaveBlobOptions = {},
): Promise<"shared" | "downloaded"> {
  const mimeType = options.mimeType || blob.type || "application/pdf";
  const mobile = options.mobile ?? isMobileBrowser();

  if (options.signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  if (
    mobile &&
    typeof navigator !== "undefined" &&
    typeof navigator.share === "function" &&
    typeof File !== "undefined"
  ) {
    // After an async PDF fetch the click's transient activation may have
    // expired (Safari/Chrome then reject share with NotAllowedError). Skip the
    // doomed share attempt when the browser tells us activation is gone.
    const activation = (navigator as Navigator & { userActivation?: { isActive?: boolean } })
      .userActivation;
    const canAttemptShare = activation?.isActive !== false;
    if (canAttemptShare) {
      try {
        const file = new File([blob], filename, { type: mimeType });
        const shareData: ShareData = { files: [file], title: filename };
        const canShare =
          typeof navigator.canShare !== "function" || navigator.canShare(shareData);
        if (canShare) {
          const outcome = await runShare(navigator.share(shareData), options.signal);
          if (outcome !== "fallback") return "shared";
        }
      } catch (err) {
        if (isAbortError(err)) throw err;
        console.warn("Native share unavailable; falling back to browser download:", err);
      }
    }
  }

  const url = URL.createObjectURL(blob);
  let revoked = false;
  const revoke = () => {
    if (revoked) return;
    revoked = true;
    URL.revokeObjectURL(url);
  };

  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);

    if (mobile) {
      // Some mobile Safari versions ignore the download attribute for blob
      // PDFs; open the blob in a tab if the page is still visible (the
      // anchor download already covers browsers that honour it). A blocked
      // popup is harmless — the anchor click was the fallback.
      window.setTimeout(() => {
        try {
          if (!document.hidden) {
            window.open(url, "_blank", "noopener,noreferrer");
          }
        } catch {
          // popup blocked — anchor download remains the fallback
        }
      }, 400);
    }
  } finally {
    // Keep the URL alive long enough for the browser / new tab to consume it.
    window.setTimeout(revoke, 60_000);
  }

  return "downloaded";
}
