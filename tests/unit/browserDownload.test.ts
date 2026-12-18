import { describe, expect, it } from "vitest";
import { isMobileBrowser } from "../../src/lib/download/browserDownload";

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
