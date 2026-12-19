import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../../src/lib/api";
import {
  warmPdfAfterFinalize,
  warmPdfCache,
  warmPdfVariant,
  warmVariantKey,
} from "../../src/lib/pdfWarm";
import { PRINT_LAYOUT_VERSION } from "../../src/constants";

vi.mock("../../src/lib/api", () => ({ apiFetch: vi.fn() }));

const mockApiFetch = vi.mocked(apiFetch);

function flush() {
  return vi.advanceTimersByTimeAsync(10);
}

function flushRetry() {
  return vi.advanceTimersByTimeAsync(2100);
}

function warmBody(callIndex: number) {
  return JSON.parse((mockApiFetch.mock.calls[callIndex][1] as RequestInit).body as string);
}

function stubPreferences(values: Record<string, string>) {
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => (key in values ? values[key] : null),
    },
  });
}

describe("warmPdfCache", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    mockApiFetch.mockReset().mockResolvedValue({ success: true, cached: false });
  });

  it("ignores missing ids without calling the API", async () => {
    warmPdfCache(null);
    warmPdfCache(undefined);
    warmPdfCache("");
    await flush();
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it("warms with the single-copy variant and warm flag", async () => {
    warmPdfCache("doc-1");
    await flush();
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/documents/doc-1/pdf",
      expect.objectContaining({ method: "POST" }),
    );
    expect(warmBody(0)).toEqual({
      copyTypes: ["original"],
      interleave: 1,
      layoutVersion: PRINT_LAYOUT_VERSION,
      warm: true,
    });
  });

  it("dedupes concurrent calls for the same document", async () => {
    warmPdfCache("doc-2");
    warmPdfCache("doc-2");
    warmPdfCache("doc-2");
    await flush();
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
  });

  it("skips re-warming within the TTL window", async () => {
    warmPdfCache("doc-3");
    await flush();
    vi.setSystemTime(1_000_000 + 60_000);
    warmPdfCache("doc-3");
    await flush();
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
  });

  it("re-warms after the TTL window expires", async () => {
    warmPdfCache("doc-4");
    await flush();
    vi.setSystemTime(1_000_000 + 6 * 60_000);
    warmPdfCache("doc-4");
    await flush();
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });

  it("retries once in the background when a warm fails, silently", async () => {
    mockApiFetch
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ success: true, cached: false });
    warmPdfCache("doc-5");
    await flush();
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    await flushRetry();
    expect(mockApiFetch).toHaveBeenCalledTimes(2);

    // Retry succeeded — the variant is now within the TTL and not re-warmed.
    warmPdfCache("doc-5");
    await flush();
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });

  it("gives up after one retry and does not poison later attempts", async () => {
    mockApiFetch
      .mockRejectedValueOnce(new Error("boom"))
      .mockRejectedValueOnce(new Error("boom again"))
      .mockResolvedValue({ success: true, cached: false });
    warmPdfCache("doc-6");
    await flush();
    await flushRetry();
    expect(mockApiFetch).toHaveBeenCalledTimes(2);

    // A later explicit warm call still works after the failed background warm.
    warmPdfCache("doc-6");
    await flush();
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
  });

  it("ignores missing ids after finalize without calling the API", async () => {
    warmPdfAfterFinalize(null);
    warmPdfAfterFinalize(undefined);
    warmPdfAfterFinalize("");
    await flush();
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it("warms original, copy, and the default combined variant after finalize", async () => {
    warmPdfAfterFinalize("doc-7");
    await flush();
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
    const bodies = [0, 1, 2].map(warmBody);
    expect(bodies).toEqual([
      { copyTypes: ["original"], interleave: 1, layoutVersion: PRINT_LAYOUT_VERSION, warm: true },
      { copyTypes: ["copy"], interleave: 1, layoutVersion: PRINT_LAYOUT_VERSION, warm: true },
      {
        copyTypes: ["original", "copy"],
        interleave: 1,
        layoutVersion: PRINT_LAYOUT_VERSION,
        warm: true,
      },
    ]);
    expect(
      warmVariantKey({ copyTypes: ["original", "copy"], interleave: 1 }),
    ).toBe("both-original-copy-il1");
  });

  it("dedupes repeated finalize warms and overlaps with print-preview warms", async () => {
    warmPdfAfterFinalize("doc-11");
    warmPdfAfterFinalize("doc-11");
    warmPdfCache("doc-11", "original");
    warmPdfCache("doc-11", "copy");
    warmPdfVariant("doc-11", { copyTypes: ["original", "copy"], interleave: 1 });
    await flush();
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
  });

  it("skips the preference variant when the default preference is selected", async () => {
    stubPreferences({
      "invoice-system.copy-order": "original-first",
      "invoice-system.interleave-copies": "1",
    });
    warmPdfAfterFinalize("doc-12");
    await flush();
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
  });

  it("adds the copy-first preference combined variant (capped at four)", async () => {
    stubPreferences({ "invoice-system.copy-order": "copy-first" });
    warmPdfAfterFinalize("doc-13");
    await flush();
    expect(mockApiFetch).toHaveBeenCalledTimes(4);
    const bodies = [0, 1, 2, 3].map(warmBody);
    expect(bodies[2]).toEqual({
      copyTypes: ["original", "copy"],
      interleave: 1,
      layoutVersion: PRINT_LAYOUT_VERSION,
      warm: true,
    });
    expect(bodies[3]).toEqual({
      copyTypes: ["copy", "original"],
      interleave: 1,
      layoutVersion: PRINT_LAYOUT_VERSION,
      warm: true,
    });
  });

  it("adds the non-interleaved preference combined variant", async () => {
    stubPreferences({ "invoice-system.interleave-copies": "0" });
    warmPdfAfterFinalize("doc-14");
    await flush();
    expect(mockApiFetch).toHaveBeenCalledTimes(4);
    expect(warmBody(3)).toEqual({
      copyTypes: ["original", "copy"],
      interleave: 0,
      layoutVersion: PRINT_LAYOUT_VERSION,
      warm: true,
    });
  });

  it("adds the copy-first non-interleaved preference combined variant", async () => {
    stubPreferences({
      "invoice-system.copy-order": "copy-first",
      "invoice-system.interleave-copies": "0",
    });
    warmPdfAfterFinalize("doc-15");
    await flush();
    expect(mockApiFetch).toHaveBeenCalledTimes(4);
    expect(warmBody(3)).toEqual({
      copyTypes: ["copy", "original"],
      interleave: 0,
      layoutVersion: PRINT_LAYOUT_VERSION,
      warm: true,
    });
  });

  it("falls back to the three default variants when localStorage throws", async () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => {
          throw new Error("storage blocked");
        },
      },
    });
    expect(() => warmPdfAfterFinalize("doc-16")).not.toThrow();
    await flush();
    expect(mockApiFetch).toHaveBeenCalledTimes(3);
  });

  it("warms combined variants with copy order + interleave matching the handler key", async () => {
    warmPdfVariant("doc-8", { copyTypes: ["copy", "original"], interleave: 0 });
    await flush();
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(warmBody(0)).toEqual({
      copyTypes: ["copy", "original"],
      interleave: 0,
      layoutVersion: PRINT_LAYOUT_VERSION,
      warm: true,
    });
  });

  it("dedupes different variants independently", async () => {
    warmPdfVariant("doc-9", { copyTypes: ["original", "copy"], interleave: 1 });
    warmPdfVariant("doc-9", { copyTypes: ["original", "copy"], interleave: 0 });
    warmPdfVariant("doc-9", { copyTypes: ["original", "copy"], interleave: 1 });
    await flush();
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });

  it("builds variant keys matching the server pdfVariant()", () => {
    expect(warmVariantKey({ copyTypes: ["original"] })).toBe("original");
    expect(warmVariantKey({ copyTypes: ["copy"], interleave: 0 })).toBe("copy");
    expect(warmVariantKey({ copyTypes: ["original", "copy"], interleave: 1 })).toBe(
      "both-original-copy-il1",
    );
    expect(warmVariantKey({ copyTypes: ["copy", "original"], interleave: 0 })).toBe(
      "both-copy-original-il0",
    );
  });
});
