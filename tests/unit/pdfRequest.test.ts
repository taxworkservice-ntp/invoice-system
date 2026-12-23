import { describe, expect, it, vi } from "vitest";
import {
  PdfRequestTimeoutError,
  createPdfRequestSignal,
  isAbortError,
  isTimeoutError,
  pdfRequestErrorMessage,
  withPdfRequestSignal,
} from "../../src/lib/pdfRequest";

describe("pdfRequest timeout helpers", () => {
  it("aborts with a TimeoutError and reports timedOut", async () => {
    vi.useFakeTimers();
    try {
      const request = createPdfRequestSignal(undefined, 1000);
      expect(request.timedOut()).toBe(false);
      await vi.advanceTimersByTimeAsync(1000);
      expect(request.signal.aborted).toBe(true);
      expect(request.timedOut()).toBe(true);
      expect(isTimeoutError(request.signal.reason)).toBe(true);
      request.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("combines the user cancel signal and does not flag it as a timeout", async () => {
    const user = new AbortController();
    const request = createPdfRequestSignal(user.signal, 10_000);
    user.abort();
    expect(request.signal.aborted).toBe(true);
    expect(request.timedOut()).toBe(false);
    expect(isAbortError(request.signal.reason)).toBe(true);
    request.dispose();
  });

  it("throws PdfRequestTimeoutError when the wrapped request times out", async () => {
    vi.useFakeTimers();
    try {
      const pending = withPdfRequestSignal(
        undefined,
        (signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
          }),
        500,
      );
      const assertion = expect(pending).rejects.toBeInstanceOf(PdfRequestTimeoutError);
      await vi.advanceTimersByTimeAsync(500);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it("rethrows a user cancel as AbortError instead of a timeout", async () => {
    const user = new AbortController();
    const pending = withPdfRequestSignal(
      user.signal,
      (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
      10_000,
    );
    const assertion = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    user.abort();
    await assertion;
  });

  it("cleans up its timer after completion", async () => {
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");
    await withPdfRequestSignal(undefined, async () => "ok", 60_000);
    expect(clearSpy).toHaveBeenCalled();
    clearSpy.mockRestore();
  });

  it("maps errors to clear Thai messages", () => {
    expect(pdfRequestErrorMessage(new PdfRequestTimeoutError())).toContain("ใช้เวลานานเกินไป");
    expect(pdfRequestErrorMessage({ status: 503 })).toContain("หลายรายการ");
    expect(pdfRequestErrorMessage({ status: 504 })).toContain("ใช้เวลานานเกินไป");
    expect(pdfRequestErrorMessage({ status: 502 })).toContain("ไม่สำเร็จ");
    const overflowMessage = pdfRequestErrorMessage({ status: 422 });
    expect(overflowMessage).toContain("ไม่สามารถสร้าง PDF ได้");
    expect(overflowMessage).toContain("A4");
    expect(overflowMessage).not.toContain("PDF export blocked");
    expect(
      pdfRequestErrorMessage({
        status: 422,
        message: "PDF export blocked: page 3 exceeds A4",
      }),
    ).toBe(overflowMessage);
    expect(pdfRequestErrorMessage(new Error("boom"))).toBe(
      "บันทึก PDF ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง",
    );
  });
});
