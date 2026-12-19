import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/api", () => {
  class ApiRequestError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.name = "ApiRequestError";
      this.status = status;
    }
  }
  return { ApiRequestError, apiFetchBlob: vi.fn() };
});

import { ApiRequestError, apiFetchBlob } from "../../src/lib/api";
import { fetchDocumentPdfs } from "../../src/lib/download/pdfBatch";

const mockApiFetchBlob = vi.mocked(apiFetchBlob);

const SOURCE = { id: "doc-1", doc_number: "RC-2026-09-0001", issue_date: "2026-09-01" };

// The retry backoff uses a real setTimeout; drive it with fake timers before
// awaiting the pending batch promise.
async function runWithTimers<T>(promise: Promise<T>, ms = 20_000): Promise<T> {
  await vi.advanceTimersByTimeAsync(ms);
  return promise;
}

describe("fetchDocumentPdfs retry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockApiFetchBlob.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the blob without retrying on success", async () => {
    mockApiFetchBlob.mockResolvedValue(new Blob(["pdf"]));
    const results = await fetchDocumentPdfs([SOURCE], { concurrency: 1 });
    expect(mockApiFetchBlob).toHaveBeenCalledTimes(1);
    expect(results[0].ok).toBe(true);
    const options = mockApiFetchBlob.mock.calls[0][1] as RequestInit;
    expect(options.signal).toBeInstanceOf(AbortSignal);
    const body = JSON.parse(String(options.body));
    expect(body).toMatchObject({ copyTypes: ["original"], interleave: 1 });
  });

  it("forwards cancellation to the in-flight request and stops the batch", async () => {
    const controller = new AbortController();
    mockApiFetchBlob.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          const signal = init?.signal as AbortSignal | undefined;
          signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    );
    const pending = fetchDocumentPdfs([SOURCE], { concurrency: 1, signal: controller.signal });
    controller.abort();
    const results = await pending;
    expect(results).toEqual([]);
    expect((mockApiFetchBlob.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(true);
  });

  it("cancels immediately while waiting in the retry backoff", async () => {
    const controller = new AbortController();
    mockApiFetchBlob.mockRejectedValueOnce(new ApiRequestError(503, "busy"));
    const pending = fetchDocumentPdfs([SOURCE], { concurrency: 1, signal: controller.signal });
    await vi.advanceTimersByTimeAsync(0);
    expect(mockApiFetchBlob).toHaveBeenCalledTimes(1);

    controller.abort();
    const results = await pending;
    expect(results).toEqual([]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(mockApiFetchBlob).toHaveBeenCalledTimes(1);
  });

  it("retries once after a transient 502 and then succeeds", async () => {
    mockApiFetchBlob
      .mockRejectedValueOnce(new ApiRequestError(502, "render failed"))
      .mockResolvedValueOnce(new Blob(["pdf"]));
    const results = await runWithTimers(fetchDocumentPdfs([SOURCE], { concurrency: 1 }));
    expect(mockApiFetchBlob).toHaveBeenCalledTimes(2);
    expect(results[0].ok).toBe(true);
  });

  it("uses 1.5s then 3s backoff across three total attempts", async () => {
    mockApiFetchBlob.mockRejectedValue(new ApiRequestError(502, "render failed"));
    const pending = fetchDocumentPdfs([SOURCE], { concurrency: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(mockApiFetchBlob).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1499);
    expect(mockApiFetchBlob).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(mockApiFetchBlob).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(2999);
    expect(mockApiFetchBlob).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(mockApiFetchBlob).toHaveBeenCalledTimes(3);

    const results = await pending;
    expect(results[0].ok).toBe(false);
    expect(results[0].error ?? "").toContain("HTTP 502");
  });

  it("retries a network failure as a transient error", async () => {
    mockApiFetchBlob
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(new Blob(["pdf"]));
    const results = await runWithTimers(fetchDocumentPdfs([SOURCE], { concurrency: 1 }));
    expect(mockApiFetchBlob).toHaveBeenCalledTimes(2);
    expect(results[0].ok).toBe(true);
  });

  it("does not retry a non-network TypeError", async () => {
    mockApiFetchBlob.mockRejectedValueOnce(new TypeError("Cannot read properties of undefined"));
    const results = await fetchDocumentPdfs([SOURCE], { concurrency: 1 });
    expect(mockApiFetchBlob).toHaveBeenCalledTimes(1);
    expect(results[0].ok).toBe(false);
  });

  it("does not retry a non-retryable 404", async () => {
    mockApiFetchBlob.mockRejectedValueOnce(new ApiRequestError(404, "Document not found"));
    const results = await fetchDocumentPdfs([SOURCE], { concurrency: 1 });
    expect(mockApiFetchBlob).toHaveBeenCalledTimes(1);
    expect(results[0].ok).toBe(false);
    expect(results[0].error ?? "").toContain("HTTP 404");
  });

  it("reports the HTTP status after exhausting retries on a 504", async () => {
    mockApiFetchBlob.mockRejectedValue(new ApiRequestError(504, "Gateway Timeout"));
    const results = await runWithTimers(fetchDocumentPdfs([SOURCE], { concurrency: 1 }));
    expect(mockApiFetchBlob).toHaveBeenCalledTimes(3);
    expect(results[0].ok).toBe(false);
    expect(results[0].error ?? "").toContain("HTTP 504");
  });
});

describe("fetchDocumentPdfs concurrency", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockApiFetchBlob.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("defaults to sequential processing so one tab renders one PDF at a time", async () => {
    const resolvers: Array<(blob: Blob) => void> = [];
    mockApiFetchBlob.mockImplementation(
      () =>
        new Promise<Blob>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const pending = fetchDocumentPdfs([SOURCE, { ...SOURCE, id: "doc-2" }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(mockApiFetchBlob).toHaveBeenCalledTimes(1);

    resolvers[0](new Blob(["one"]));
    await vi.advanceTimersByTimeAsync(0);
    expect(mockApiFetchBlob).toHaveBeenCalledTimes(2);

    resolvers[1](new Blob(["two"]));
    const results = await pending;
    expect(results.map((result) => result.ok)).toEqual([true, true]);
  });

  it("still allows an explicit concurrency override", async () => {
    const resolvers: Array<(blob: Blob) => void> = [];
    mockApiFetchBlob.mockImplementation(
      () =>
        new Promise<Blob>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const pending = fetchDocumentPdfs([SOURCE, { ...SOURCE, id: "doc-2" }], { concurrency: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(mockApiFetchBlob).toHaveBeenCalledTimes(2);
    resolvers.forEach((resolve) => resolve(new Blob(["pdf"])));
    const results = await pending;
    expect(results.map((result) => result.ok)).toEqual([true, true]);
  });
});

describe("fetchDocumentPdfs copy variants", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockApiFetchBlob.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("requests the copy variant and names it with the copy suffix", async () => {
    mockApiFetchBlob.mockResolvedValue(new Blob(["pdf"]));
    const results = await fetchDocumentPdfs([SOURCE], { concurrency: 1, copyTypes: ["copy"] });
    expect(results[0].filename).toContain("_สำเนา.pdf");
    const body = JSON.parse(String((mockApiFetchBlob.mock.calls[0][1] as RequestInit).body));
    expect(body.copyTypes).toEqual(["copy"]);
  });

  it("keeps the both-copy suffix for a combined original+copy render", async () => {
    mockApiFetchBlob.mockResolvedValue(new Blob(["pdf"]));
    const results = await fetchDocumentPdfs([SOURCE], {
      concurrency: 1,
      copyTypes: ["original", "copy"],
    });
    expect(results[0].filename).toContain("_2ฉบับ.pdf");
  });
});
