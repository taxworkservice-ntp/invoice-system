import { describe, expect, it } from "vitest";
import { isClassicV2Template, shouldShowDnReferenceField } from "../../src/lib/dnTemplateFields";

describe("DN template reference fields", () => {
  it("detects Classic V2 workspaces only", () => {
    expect(isClassicV2Template({ pdf_template: "classic_v2" })).toBe(true);
    expect(isClassicV2Template({ pdf_template: "modern" })).toBe(false);
    expect(isClassicV2Template(null)).toBe(false);
    expect(isClassicV2Template(undefined)).toBe(false);
  });

  it("shows review PROJECT/PO rows on Classic V2 or when a value exists", () => {
    expect(shouldShowDnReferenceField(true, "")).toBe(true);
    expect(shouldShowDnReferenceField(true, null)).toBe(true);
    expect(shouldShowDnReferenceField(false, "  SO-2026-001  ")).toBe(true);
    expect(shouldShowDnReferenceField(false, "")).toBe(false);
    expect(shouldShowDnReferenceField(false, "   ")).toBe(false);
  });
});
