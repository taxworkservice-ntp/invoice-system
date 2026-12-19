import { describe, expect, it } from "vitest";
import { isValidDnSectionHeading, normalizeDnSectionHeading } from "../../src/lib/dnSectionHeading";

describe("DN section heading panel validation", () => {
  it("trims a typed SO number or job name", () => {
    expect(normalizeDnSectionHeading("  SO-2026-001  ")).toBe("SO-2026-001");
    expect(normalizeDnSectionHeading("งานติดตั้งรอบ 1")).toBe("งานติดตั้งรอบ 1");
    expect(isValidDnSectionHeading("  SO-2026-001  ")).toBe(true);
  });

  it("rejects empty and whitespace-only headings", () => {
    expect(normalizeDnSectionHeading("")).toBeNull();
    expect(normalizeDnSectionHeading("   \t\n  ")).toBeNull();
    expect(isValidDnSectionHeading("")).toBe(false);
    expect(isValidDnSectionHeading("   ")).toBe(false);
  });
});
