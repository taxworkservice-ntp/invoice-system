import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isMobileBrowser, saveBlobToDevice } from "../../src/lib/download/browserDownload";

const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

describe("browserDownload device detection", () => {
  it("treats iPhone/iPad/Android user agents as mobile even on a wide viewport", () => {
    expect(
      isMobileBrowser(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
        1024,
      ),
    ).toBe(true);
    expect(isMobileBrowser("Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/120.0 Mobile", 1024)).toBe(
      true,
    );
    expect(isMobileBrowser("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)", 1024)).toBe(true);
    expect(isMobileBrowser("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Safari/605.1.15", 1440)).toBe(
      false,
    );
  });

  it("treats narrow viewports as mobile and desktop widths with a desktop UA as desktop", () => {
    expect(isMobileBrowser("Mozilla/5.0 (X11; Linux x86_64) Chrome/120.0", 390)).toBe(true);
    expect(isMobileBrowser("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0", 1440)).toBe(
      false,
    );
  });
});

describe("saveBlobToDevice", () => {
  let createObjectURL: ReturnType<typeof vi.fn>;
  let revokeObjectURL: ReturnType<typeof vi.fn>;
  let anchor: { href: string; download: string; rel: string; click: ReturnType<typeof vi.fn> };
  let timers: Array<{ fn: () => void; ms: number }>;
  let openMock: ReturnType<typeof vi.fn>;
  let shareMock: ReturnType<typeof vi.fn>;

  const blob = () => new Blob(["pdf"], { type: "application/pdf" });

  function stubNavigator(overrides: Record<string, unknown> = {}) {
    vi.stubGlobal("navigator", {
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
      canShare: () => true,
      share: shareMock,
      userActivation: { isActive: true },
      ...overrides,
    });
  }

  beforeEach(() => {
    createObjectURL = vi.fn(() => "blob:mock");
    revokeObjectURL = vi.fn();
    (URL as unknown as { createObjectURL: unknown }).createObjectURL = createObjectURL;
    (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = revokeObjectURL;

    anchor = { href: "", download: "", rel: "", click: vi.fn() };
    timers = [];
    openMock = vi.fn(() => null);
    shareMock = vi.fn();

    vi.stubGlobal("document", {
      createElement: vi.fn(() => anchor),
      body: { appendChild: vi.fn(), removeChild: vi.fn() },
      hidden: false,
    });
    vi.stubGlobal("window", {
      setTimeout: vi.fn((fn: () => void, ms: number) => {
        timers.push({ fn, ms });
        return timers.length;
      }),
      open: openMock,
      innerWidth: 390,
    });
    stubNavigator();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    (URL as unknown as { createObjectURL: unknown }).createObjectURL = originalCreateObjectURL;
    (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = originalRevokeObjectURL;
  });

  it("uses native share on mobile when it resolves and creates no object URL", async () => {
    shareMock.mockResolvedValue(undefined);
    await expect(saveBlobToDevice(blob(), "doc.pdf", { mobile: true })).resolves.toBe("shared");
    expect(shareMock).toHaveBeenCalledTimes(1);
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(anchor.click).not.toHaveBeenCalled();
  });

  it("treats share AbortError (user dismissed sheet) as handled with no download", async () => {
    shareMock.mockRejectedValue(new DOMException("canceled", "AbortError"));
    await expect(saveBlobToDevice(blob(), "doc.pdf", { mobile: true })).resolves.toBe("shared");
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(anchor.click).not.toHaveBeenCalled();
  });

  it("falls back to an anchor download when native share rejects (NotAllowedError)", async () => {
    shareMock.mockRejectedValue(new DOMException("not allowed", "NotAllowedError"));
    await expect(saveBlobToDevice(blob(), "doc.pdf", { mobile: true })).resolves.toBe("downloaded");
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(anchor.click).toHaveBeenCalledTimes(1);
    expect(anchor.download).toBe("doc.pdf");
    expect(anchor.href).toBe("blob:mock");
    // Mobile schedules a delayed tab open and a 60s object URL revocation.
    expect(timers.map((t) => t.ms)).toEqual([400, 60_000]);
    timers[0].fn();
    expect(openMock).toHaveBeenCalledWith("blob:mock", "_blank", "noopener,noreferrer");
    timers[1].fn();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock");
  });

  it("still downloads when the mobile fallback popup is blocked", async () => {
    shareMock.mockRejectedValue(new DOMException("not allowed", "NotAllowedError"));
    openMock.mockImplementation(() => {
      throw new Error("popup blocked");
    });
    await expect(saveBlobToDevice(blob(), "doc.pdf", { mobile: true })).resolves.toBe("downloaded");
    expect(anchor.click).toHaveBeenCalledTimes(1);
    expect(() => timers[0].fn()).not.toThrow();
  });

  it("falls back to download when native share never settles (timeout)", async () => {
    vi.useFakeTimers();
    shareMock.mockReturnValue(new Promise(() => undefined));
    const pending = saveBlobToDevice(blob(), "doc.pdf", { mobile: true });
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(pending).resolves.toBe("downloaded");
    expect(anchor.click).toHaveBeenCalledTimes(1);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
  });

  it("rejects with AbortError when the caller cancels a pending share", async () => {
    shareMock.mockReturnValue(new Promise(() => undefined));
    const controller = new AbortController();
    const pending = saveBlobToDevice(blob(), "doc.pdf", {
      mobile: true,
      signal: controller.signal,
    });
    const assertion = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await assertion;
    expect(anchor.click).not.toHaveBeenCalled();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("throws AbortError before starting when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      saveBlobToDevice(blob(), "doc.pdf", { mobile: true, signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(shareMock).not.toHaveBeenCalled();
    expect(anchor.click).not.toHaveBeenCalled();
  });

  it("skips share when user activation is gone and downloads directly", async () => {
    vi.stubGlobal("navigator", {
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
      canShare: () => true,
      share: shareMock,
      userActivation: { isActive: false },
    });
    await expect(saveBlobToDevice(blob(), "doc.pdf", { mobile: true })).resolves.toBe("downloaded");
    expect(shareMock).not.toHaveBeenCalled();
    expect(anchor.click).toHaveBeenCalledTimes(1);
  });

  it("does not use native share on desktop", async () => {
    shareMock.mockResolvedValue(undefined);
    await expect(saveBlobToDevice(blob(), "doc.pdf", { mobile: false })).resolves.toBe("downloaded");
    expect(shareMock).not.toHaveBeenCalled();
    expect(anchor.click).toHaveBeenCalledTimes(1);
    // Desktop does not schedule the mobile tab-open; only the revoke timer.
    expect(timers.map((t) => t.ms)).toEqual([60_000]);
  });
});
