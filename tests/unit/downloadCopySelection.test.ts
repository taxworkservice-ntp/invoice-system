import { describe, expect, it } from "vitest";
import {
  DOWNLOAD_COPY_OPTIONS,
  canMergeSelection,
  copySelectionLabel,
  copyTypesForSelection,
} from "../../src/lib/download/copySelection";

describe("download copy selection helpers", () => {
  it("offers original, copy, then both in that order", () => {
    expect(DOWNLOAD_COPY_OPTIONS).toEqual([
      { key: "original", label: "ต้นฉบับ" },
      { key: "copy", label: "สำเนา" },
      { key: "both", label: "ต้นฉบับ + สำเนา" },
    ]);
  });

  it("maps each selection to the server copyTypes payload", () => {
    expect(copyTypesForSelection("original")).toEqual(["original"]);
    expect(copyTypesForSelection("copy")).toEqual(["copy"]);
    expect(copyTypesForSelection("both")).toEqual(["original", "copy"]);
  });

  it("labels each selection for summaries and audit params", () => {
    expect(copySelectionLabel("original")).toBe("ต้นฉบับ");
    expect(copySelectionLabel("copy")).toBe("สำเนา");
    expect(copySelectionLabel("both")).toBe("ต้นฉบับ + สำเนา");
  });

  it("allows merging only single-copy selections", () => {
    expect(canMergeSelection("original")).toBe(true);
    expect(canMergeSelection("copy")).toBe(true);
    expect(canMergeSelection("both")).toBe(false);
  });
});
