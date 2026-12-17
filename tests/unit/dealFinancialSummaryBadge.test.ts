import { describe, expect, it } from "vitest";
import { getFinancialSummaryBadge } from "../../src/lib/dealFinancials";

describe("getFinancialSummaryBadge", () => {
  it("shows a neutral badge when there is no collection document", () => {
    expect(getFinancialSummaryBadge({ hasCollectionDoc: false, outstanding: 0 })).toEqual({
      label: "ยังไม่มีเอกสารเรียกเก็บ",
      tone: "neutral",
    });
    // Even a stray outstanding figure cannot turn the quote/DN-only deal green.
    expect(getFinancialSummaryBadge({ hasCollectionDoc: false, outstanding: 100 })).toEqual({
      label: "ยังไม่มีเอกสารเรียกเก็บ",
      tone: "neutral",
    });
  });

  it("shows amber when a collection document has an outstanding balance", () => {
    expect(getFinancialSummaryBadge({ hasCollectionDoc: true, outstanding: 25 })).toEqual({
      label: "ยังมียอดค้าง",
      tone: "warning",
    });
  });

  it("shows green only when a collection document is fully settled", () => {
    expect(getFinancialSummaryBadge({ hasCollectionDoc: true, outstanding: 0 })).toEqual({
      label: "รับครบแล้ว",
      tone: "success",
    });
  });
});
