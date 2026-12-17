import { describe, expect, it } from "vitest";
import {
  DN_WIZARD_ERRORS,
  DN_WIZARD_STEPS,
  DN_WIZARD_TOTAL_STEPS,
  addDaysIso,
  adjacentDnWizardStep,
  deliveryDateMode,
  dnWizardStepLabel,
  dnWizardStepMeta,
  dnWizardStepName,
  isEarlierDnStepIncomplete,
  isValidIsoDate,
  validateDnWizardStep,
  type DnWizardValidationInput,
} from "../../src/lib/dnWizard";
import {
  DN_AMOUNT_DISPLAY_COPY,
  DN_AMOUNT_LAST_HINT,
  DN_AMOUNT_REASSURANCE,
  DN_AMOUNT_REQUIRED_ERROR,
} from "../../src/components/documents/DocumentOptions";
import { DN_OPTIONAL_DETAILS_TITLE } from "../../src/components/documents/DnOptionalDetails";

const validInput: DnWizardValidationInput = {
  requireCustomer: true,
  customerName: "บริษัท ทดสอบ จำกัด",
  issueDate: "2026-12-17",
  itemCount: 2,
  emptyMarkerCount: 0,
  pendingPriceReviewCount: 0,
  amountDisplay: "full",
};

describe("delivery-note wizard steps", () => {
  it("declares the four approved steps in order", () => {
    expect(DN_WIZARD_TOTAL_STEPS).toBe(4);
    expect(DN_WIZARD_STEPS.map((s) => s.step)).toEqual([1, 2, 3, 4]);
    expect(DN_WIZARD_STEPS.map((s) => s.name)).toEqual([
      "ใครและเมื่อไร",
      "ส่งอะไร",
      "รูปแบบใบส่งของ",
      "ตรวจสอบและบันทึก",
    ]);
  });

  it("renders the exact compact header caption", () => {
    expect(dnWizardStepLabel(1)).toBe("ขั้นที่ 1 จาก 4 · ใครและเมื่อไร");
    expect(dnWizardStepLabel(3)).toBe("ขั้นที่ 3 จาก 4 · รูปแบบใบส่งของ");
    expect(dnWizardStepLabel(4)).toBe("ขั้นที่ 4 จาก 4 · ตรวจสอบและบันทึก");
    expect(dnWizardStepMeta(2).key).toBe("items");
    expect(dnWizardStepName(2)).toBe("ส่งอะไร");
  });

  it("clamps back/next at the ends", () => {
    expect(adjacentDnWizardStep(1, "back")).toBe(1);
    expect(adjacentDnWizardStep(1, "next")).toBe(2);
    expect(adjacentDnWizardStep(3, "next")).toBe(4);
    expect(adjacentDnWizardStep(4, "next")).toBe(4);
    expect(adjacentDnWizardStep(4, "back")).toBe(3);
  });
});

describe("delivery date presets", () => {
  it("computes today / tomorrow / custom without a silent default", () => {
    const today = "2026-12-17";
    expect(deliveryDateMode("", today)).toBeNull();
    expect(deliveryDateMode(today, today)).toBe("today");
    expect(deliveryDateMode(addDaysIso(today, 1), today)).toBe("tomorrow");
    expect(deliveryDateMode("2026-12-25", today)).toBe("custom");
    expect(deliveryDateMode("2026-12-16", today)).toBe("custom");
  });

  it("adds days across month and year boundaries", () => {
    expect(addDaysIso("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysIso("2026-02-28", 1)).toBe("2026-03-01");
    expect(addDaysIso("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDaysIso("not-a-date", 1)).toBe("");
  });

  it("validates real calendar ISO dates", () => {
    expect(isValidIsoDate("2026-12-17")).toBe(true);
    expect(isValidIsoDate("2028-02-29")).toBe(true);
    expect(isValidIsoDate("2026-99-99")).toBe(false);
    expect(isValidIsoDate("2026-02-30")).toBe(false);
    expect(isValidIsoDate("2026-2-3")).toBe(false);
    expect(isValidIsoDate("")).toBe(false);
  });
});

describe("wizard step validation", () => {
  it("step 1 checks customer only when the form owns the picker, then the date", () => {
    expect(validateDnWizardStep(1, { ...validInput, customerName: "" }).code).toBe("customer");
    expect(validateDnWizardStep(1, { ...validInput, issueDate: "" }).code).toBe("date");
    expect(validateDnWizardStep(1, { ...validInput, issueDate: "2026-99-99" }).code).toBe(
      "date",
    );
    // Form A carries the customer from the quotation.
    expect(
      validateDnWizardStep(1, {
        ...validInput,
        requireCustomer: false,
        customerName: null,
        issueDate: "2026-12-17",
      }).ok,
    ).toBe(true);
    expect(validateDnWizardStep(1, validInput)).toEqual({ ok: true, code: null, error: null });
  });

  it("step 2 requires at least one item, named markers, and confirmed prices", () => {
    expect(validateDnWizardStep(2, { ...validInput, itemCount: 0 })).toMatchObject({
      ok: false,
      code: "no-items",
    });
    expect(validateDnWizardStep(2, { ...validInput, emptyMarkerCount: 1 })).toMatchObject({
      ok: false,
      code: "empty-marker",
    });
    expect(
      validateDnWizardStep(2, { ...validInput, pendingPriceReviewCount: 2 }),
    ).toMatchObject({ ok: false, code: "price-review" });
    expect(
      validateDnWizardStep(2, { ...validInput, pendingPriceReviewCount: 2 }).error,
    ).toContain("2");
    expect(validateDnWizardStep(2, validInput).ok).toBe(true);
  });

  it("step 3 requires a print mode, independent of earlier steps", () => {
    const earlierMissing: DnWizardValidationInput = {
      requireCustomer: true,
      customerName: null,
      issueDate: "",
      itemCount: 0,
      emptyMarkerCount: 2,
      pendingPriceReviewCount: 3,
      amountDisplay: null,
    };
    expect(validateDnWizardStep(3, earlierMissing)).toEqual({
      ok: false,
      code: "print-mode",
      error: DN_WIZARD_ERRORS.printMode,
    });
    expect(isEarlierDnStepIncomplete(3, earlierMissing)).toBe(true);
    // The print step itself only asks for its own choice.
    expect(validateDnWizardStep(3, earlierMissing).ok).toBe(false);
    const chosen = validateDnWizardStep(3, { ...earlierMissing, amountDisplay: "hidden" });
    expect(chosen.ok).toBe(true);
    expect(chosen.error).toBeNull();
  });

  it("step 4 never adds another gate — final save keeps its own checks", () => {
    expect(validateDnWizardStep(4, validInput).ok).toBe(true);
    expect(validateDnWizardStep(4, { ...validInput, itemCount: 0 }).ok).toBe(true);
  });

  it("uses plain Thai messages without system jargon", () => {
    const messages = [
      DN_WIZARD_ERRORS.customer,
      DN_WIZARD_ERRORS.date,
      DN_WIZARD_ERRORS.noItems,
      DN_WIZARD_ERRORS.emptyMarker,
      DN_WIZARD_ERRORS.printMode,
      DN_WIZARD_ERRORS.priceReview(1),
    ].join(" ");
    for (const jargon of ["บังคับ", "ค่าเริ่มต้น", "มูลค่าอ้างอิง", "ฟอร์มเปล่า", "SO ของลูกค้า"]) {
      expect(messages).not.toContain(jargon);
    }
  });
});

describe("delivery-note amount-display copy", () => {
  it("matches the approved three-option wording", () => {
    expect(DN_AMOUNT_DISPLAY_COPY).toEqual({
      full: {
        title: "แสดงราคาตามปกติ",
        description: "PDF มีราคา ส่วนลด และยอดรวม",
      },
      hidden: {
        title: "ซ่อนราคา",
        description: "PDF แสดงเฉพาะรายการ จำนวน และหน่วย",
      },
      blank: {
        title: "เว้นช่องให้เขียนด้วยมือ",
        description: "PDF ไม่พิมพ์จำนวนและราคา",
      },
    });
    expect(DN_AMOUNT_REASSURANCE).toBe(
      "ใช้กับ PDF เท่านั้น — ตัวเลขในระบบยังอยู่ครบสำหรับออกบิลต่อ",
    );
    expect(DN_AMOUNT_LAST_HINT).toBe("ครั้งก่อนกับลูกค้านี้");
    expect(DN_AMOUNT_REQUIRED_ERROR).toBe("กรุณาเลือกรูปแบบใบส่งของก่อนบันทึก");
    expect(DN_OPTIONAL_DETAILS_TITLE).toBe("ข้อมูลเพิ่มเติม (PO / ชื่องาน / หมายเหตุ)");
  });
});
