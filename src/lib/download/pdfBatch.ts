import { PRINT_LAYOUT_VERSION } from "../../constants";
import { ApiRequestError, apiFetchBlob } from "../api";
import {
  PDF_REQUEST_TIMEOUT_MS,
  isAbortError,
  isTimeoutError,
  withPdfRequestSignal,
} from "../pdfRequest";
import { documentPdfFilename, type DocumentCopyVariant } from "./filename";

export type PdfCopyType = "original" | "copy";

export interface PdfSource {
  id: string;
  doc_number?: string | null;
  issue_date?: string | null;
  customer?: { code?: string | null; name?: string | null } | null;
}

export interface PdfBatchResult {
  id: string;
  filename: string;
  ok: boolean;
  blob?: Blob;
  error?: string;
}

export interface PdfBatchOptions {
  copyTypes?: PdfCopyType[];
  /**
   * Parallel server renders. Defaults to 1 (sequential) so one browser tab
   * never triggers multiple concurrent serverless Chromium renders; callers can
   * still opt into more parallelism explicitly.
   */
  concurrency?: number;
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number) => void;
}

// Server-side PDF renders are cold-start heavy and a warm serverless Chromium
// can be momentarily short on memory. A transient 5xx (or a network blip /
// request timeout) is worth two spaced retries before reporting the file as
// failed: 3 total attempts with 1.5s then 3s backoff.
const PDF_RETRY_ATTEMPTS = 3;
const PDF_RETRY_DELAY_MS = 1500;

function isRetryablePdfError(error: unknown): boolean {
  if (isTimeoutError(error)) return true;
  if (error instanceof ApiRequestError) {
    return error.status === 408 || error.status === 429 || error.status >= 500;
  }
  // fetch() network failures surface as TypeError ("Failed to fetch" /
  // "NetworkError when attempting to fetch resource") rather than an HTTP
  // status; those are worth retrying too. A non-network TypeError (programming
  // or malformed-response error) is not retried.
  if (!(error instanceof Error)) return false;
  return /failed to fetch|network\s*error|network request failed|load failed|fetch failed/i.test(
    error.message,
  );
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchPdfWithRetry(
  source: PdfSource,
  copyTypes: readonly PdfCopyType[],
  signal?: AbortSignal,
): Promise<Blob> {
  let lastError: unknown;
  for (let attempt = 0; attempt < PDF_RETRY_ATTEMPTS; attempt++) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    try {
      // apiFetchBlob refreshes near-expiry sessions and retries 401s;
      // withPdfRequestSignal adds the shared request timeout and combines it
      // with the batch's cancel signal.
      return await withPdfRequestSignal(
        signal,
        (requestSignal) =>
          apiFetchBlob(`/api/documents/${encodeURIComponent(source.id)}/pdf`, {
            method: "POST",
            signal: requestSignal,
            body: JSON.stringify({
              copyTypes,
              interleave: 1,
              layoutVersion: PRINT_LAYOUT_VERSION,
            }),
          }),
        PDF_REQUEST_TIMEOUT_MS,
      );
    } catch (error) {
      lastError = error;
      if (signal?.aborted || isAbortError(error)) {
        throw new DOMException("Aborted", "AbortError");
      }
      if (attempt === PDF_RETRY_ATTEMPTS - 1 || !isRetryablePdfError(error)) throw error;
      await delay(PDF_RETRY_DELAY_MS * (attempt + 1), signal);
    }
  }
  throw lastError;
}

/**
 * Fetch rendered PDFs for many documents through the cached server route
 * (POST /api/documents/:id/pdf). Returns a per-file result so callers can show
 * an honest success/failure summary and retry the failures.
 */
export async function fetchDocumentPdfs(
  sources: readonly PdfSource[],
  options: PdfBatchOptions = {},
): Promise<PdfBatchResult[]> {
  const { copyTypes = ["original"], concurrency = 1, signal, onProgress } = options;
  const total = sources.length;
  const results: PdfBatchResult[] = new Array(total);
  // "Both copies in one render" is a distinct output, so its name says so —
  // the same suffix the print preview writes.
  const variant: DocumentCopyVariant =
    copyTypes.length > 1 ? "both" : copyTypes[0] === "copy" ? "copy" : "original";
  let nextIndex = 0;
  let completed = 0;

  async function worker(): Promise<void> {
    for (;;) {
      if (signal?.aborted) return;
      const index = nextIndex++;
      if (index >= total) return;

      const source = sources[index];
      const filename = documentPdfFilename({
        docNumber: source.doc_number,
        customerCode: source.customer?.code,
        customerName: source.customer?.name,
        issueDate: source.issue_date,
        variant,
      });
      try {
        const blob = await fetchPdfWithRetry(source, copyTypes, signal);
        results[index] = { id: source.id, filename, ok: true, blob };
      } catch (error) {
        if (signal?.aborted || isAbortError(error)) {
          // Cancellation: leave this file out and stop the worker.
          return;
        }
        // Keep the HTTP status on the label so the failure list distinguishes a
        // render error (502) from a platform timeout (504) at a glance.
        const message = isTimeoutError(error)
          ? "สร้าง PDF ใช้เวลานานเกินไป"
          : error instanceof Error
            ? error.message
            : "ไม่สามารถสร้าง PDF ได้";
        const status = error instanceof ApiRequestError ? error.status : undefined;
        results[index] = {
          id: source.id,
          filename,
          ok: false,
          error: status ? `${message} (HTTP ${status})` : message,
        };
      } finally {
        completed += 1;
        onProgress?.(completed, total);
      }
    }
  }

  const workerCount = Math.max(1, Math.min(concurrency, total || 1));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results.filter(Boolean);
}
