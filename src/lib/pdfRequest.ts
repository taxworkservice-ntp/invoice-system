/**
 * Client-side timeout + abort plumbing for PDF API requests.
 *
 * The server keeps its render budget well below the platform limit and
 * returns a clear JSON error; this client timeout is the last line of defence
 * so a stuck request/proxy can never leave the UI spinning forever.
 *
 * The timeout is combined with the caller's cancel signal. `timedOut()`
 * distinguishes a timeout from a user cancel so the UI can show an honest
 * message (timeout) or stay quiet (user canceled).
 */

// Above worst-case server response (120s render budget from request start +
// 10s bounded backfill = ~130s) and below the 300s platform maxDuration.
export const PDF_REQUEST_TIMEOUT_MS = 160_000;

export class PdfRequestTimeoutError extends Error {
  timeoutMs: number;

  constructor(timeoutMs: number = PDF_REQUEST_TIMEOUT_MS) {
    super(`PDF request timed out after ${Math.round(timeoutMs / 1000)}s`);
    this.name = "PdfRequestTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

export interface PdfRequestSignal {
  signal: AbortSignal;
  /** True when the internal timeout fired (not the external signal). */
  timedOut: () => boolean;
  /** Remove listeners and clear the timer. Always call in finally. */
  dispose: () => void;
}

export function createPdfRequestSignal(
  externalSignal?: AbortSignal | null,
  timeoutMs: number = PDF_REQUEST_TIMEOUT_MS,
): PdfRequestSignal {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    if (controller.signal.aborted) return;
    try {
      controller.abort(externalSignal?.reason);
    } catch {
      controller.abort();
    }
  };

  if (externalSignal) {
    if (externalSignal.aborted) onExternalAbort();
    else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
    timer = setTimeout(() => {
      if (controller.signal.aborted) return;
      timedOut = true;
      try {
        controller.abort(new DOMException("PDF request timed out", "TimeoutError"));
      } catch {
        controller.abort();
      }
    }, timeoutMs);
  }

  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose: () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      externalSignal?.removeEventListener("abort", onExternalAbort);
    },
  };
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: unknown }).name;
  return name === "AbortError";
}

export function isTimeoutError(error: unknown): boolean {
  if (error instanceof PdfRequestTimeoutError) return true;
  if (!error || typeof error !== "object") return false;
  return (error as { name?: unknown }).name === "TimeoutError";
}

/** Run one PDF request with the shared timeout + external abort signal. */
export async function withPdfRequestSignal<T>(
  externalSignal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number = PDF_REQUEST_TIMEOUT_MS,
): Promise<T> {
  const request = createPdfRequestSignal(externalSignal, timeoutMs);
  try {
    return await run(request.signal);
  } catch (error) {
    if (request.timedOut()) throw new PdfRequestTimeoutError(timeoutMs);
    throw error;
  } finally {
    request.dispose();
  }
}

/** User-facing Thai message for a failed PDF request. */
export function pdfRequestErrorMessage(error: unknown): string {
  if (isTimeoutError(error)) return "สร้าง PDF ใช้เวลานานเกินไป กรุณาลองใหม่อีกครั้ง";
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === "number") {
    if (status === 503) {
      return "เซิร์ฟเวอร์กำลังสร้าง PDF หลายรายการ กรุณาลองใหม่อีกครั้ง";
    }
    if (status === 422) {
      const message = (error as { message?: unknown } | null)?.message;
      return typeof message === "string" && message.trim()
        ? message
        : "ไม่สามารถสร้าง PDF ได้ เนื่องจากเนื้อหาเอกสารเกินขนาดกระดาษ A4 กรุณาลดขนาดตัวอักษรหรือลดเงื่อนไขท้ายเอกสาร";
    }
    if (status === 504) return "เซิร์ฟเวอร์สร้าง PDF ใช้เวลานานเกินไป กรุณาลองใหม่อีกครั้ง";
    if (status >= 500) return "เซิร์ฟเวอร์สร้าง PDF ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง";
  }
  return "บันทึก PDF ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง";
}
