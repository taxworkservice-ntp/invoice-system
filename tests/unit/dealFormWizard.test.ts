import { describe, expect, it } from "vitest";
import { FORM_WIZARD_OK } from "../../src/lib/formWizard";
import {
  DEAL_FORM_WIZARD_ERRORS,
  DEAL_FORM_WIZARD_STEPS,
  DEAL_FORM_WIZARD_TOTAL_STEPS,
  UTILITY_BILL_FORM_WIZARD_STEPS,
  adjacentDealFormWizardStep,
  dealAdditionalStepSummary,
  dealCustomerStepSummary,
  dealDateDisplayLabel,
  dealDateStepSummary,
  dealFormWizardProgressLabel,
  dealFormWizardStepLabel,
  dealFormWizardStepMeta,
  dealFormWizardStepName,
  dealFormWizardSteps,
  dealLinesStepSummary,
  dealReviewStepSummary,
  dealUtilityPeriodLabel,
  navigateDealFormWizardStep,
  validateDealFormWizardStep,
  type DealFormWizardValidationInput,
} from "../../src/lib/dealFormWizard";

describe("deal form wizard helpers", () => {
  const validQuotation: DealFormWizardValidationInput = {
    customerId: "cust-1",
    issueDate: "2026-12-17",
    namedItemCount: 1,
  };
  const validUtilityBill: DealFormWizardValidationInput = {
    customerId: "cust-1",
    issueDate: "2026-12-17",
    namedItemCount: 1,
    isUtilityBill: true,
    utilityServiceName: "ค่าน้ำ",
    utilityPeriodStart: "2026-12-01",
    utilityPeriodEnd: "2026-12-15",
    utilityPreviousReading: 100,
    utilityCurrentReading: 120,
    utilityRate: 15,
  };

  it("declares the five approved steps in order for quotation and invoice", () => {
    expect(DEAL_FORM_WIZARD_TOTAL_STEPS).toBe(5);
    expect(DEAL_FORM_WIZARD_STEPS.map((step) => step.step)).toEqual([1, 2, 3, 4, 5]);
    expect(DEAL_FORM_WIZARD_STEPS.map((step) => step.name)).toEqual([
      "ลูกค้า",
      "วันที่ออกเอกสาร",
      "รายการ",
      "รายละเอียดเพิ่มเติม",
      "ตรวจสอบและบันทึก",
    ]);
    expect(dealFormWizardStepLabel(1, "quotation")).toBe("ขั้นที่ 1 จาก 5 · ลูกค้า");
    expect(dealFormWizardStepLabel(2, "invoice")).toBe("ขั้นที่ 2 จาก 5 · วันที่ออกเอกสาร");
    expect(dealFormWizardStepLabel(5, "quotation")).toBe("ขั้นที่ 5 จาก 5 · ตรวจสอบและบันทึก");
    expect(dealFormWizardStepMeta(3, "quotation").key).toBe("lines");
    expect(dealFormWizardStepName(4, "invoice")).toBe("รายละเอียดเพิ่มเติม");
    expect(dealFormWizardSteps("quotation")).toBe(DEAL_FORM_WIZARD_STEPS);
    expect(dealFormWizardSteps("invoice")).toBe(DEAL_FORM_WIZARD_STEPS);
  });

  it("keeps the utility bill step-2 name as รอบบิล", () => {
    expect(UTILITY_BILL_FORM_WIZARD_STEPS.map((step) => step.name)).toEqual([
      "ลูกค้า",
      "รอบบิล",
      "รายการ",
      "รายละเอียดเพิ่มเติม",
      "ตรวจสอบและบันทึก",
    ]);
    expect(dealFormWizardSteps("utility_bill")).toBe(UTILITY_BILL_FORM_WIZARD_STEPS);
    expect(dealFormWizardStepName(2, "utility_bill")).toBe("รอบบิล");
    expect(dealFormWizardStepLabel(2, "utility_bill")).toBe("ขั้นที่ 2 จาก 5 · รอบบิล");
  });

  it("builds header progress labels per document kind", () => {
    expect(dealFormWizardProgressLabel("quotation")).toBe("ขั้นตอนใบเสนอราคา");
    expect(dealFormWizardProgressLabel("invoice")).toBe("ขั้นตอนใบแจ้งหนี้");
    expect(dealFormWizardProgressLabel("utility_bill")).toBe("ขั้นตอนออกบิลประจำรอบ");
  });

  it("clamps back/next moves to 1..5", () => {
    expect(adjacentDealFormWizardStep(1, "back")).toBe(1);
    expect(adjacentDealFormWizardStep(1, "next")).toBe(2);
    expect(adjacentDealFormWizardStep(5, "next")).toBe(5);
    expect(adjacentDealFormWizardStep(5, "back")).toBe(4);
  });

  it("validates customer, date, utility fields and the minimum one line", () => {
    expect(validateDealFormWizardStep(1, validQuotation)).toEqual(FORM_WIZARD_OK);
    expect(validateDealFormWizardStep(1, { ...validQuotation, customerId: null })).toMatchObject({
      ok: false,
      code: "customer",
      error: DEAL_FORM_WIZARD_ERRORS.customer,
    });
    expect(validateDealFormWizardStep(1, { ...validQuotation, customerId: "   " })).toMatchObject({
      ok: false,
      code: "customer",
    });

    expect(validateDealFormWizardStep(2, validQuotation)).toEqual(FORM_WIZARD_OK);
    expect(validateDealFormWizardStep(2, { ...validQuotation, issueDate: "" })).toMatchObject({
      ok: false,
      code: "issue-date",
      error: DEAL_FORM_WIZARD_ERRORS.issueDate,
    });
    expect(
      validateDealFormWizardStep(2, { ...validQuotation, issueDate: "2026-02-30" }),
    ).toMatchObject({ ok: false, code: "issue-date" });
    expect(validateDealFormWizardStep(3, validQuotation)).toEqual(FORM_WIZARD_OK);
    expect(validateDealFormWizardStep(3, { ...validQuotation, namedItemCount: 0 })).toMatchObject({
      ok: false,
      code: "no-items",
      error: DEAL_FORM_WIZARD_ERRORS.noItems,
    });
    expect(validateDealFormWizardStep(4, validQuotation)).toEqual(FORM_WIZARD_OK);
    expect(validateDealFormWizardStep(5, validQuotation)).toEqual(FORM_WIZARD_OK);
  });

  it("validates utility bill fields in the same order as the save handler", () => {
    expect(validateDealFormWizardStep(2, validUtilityBill)).toEqual(FORM_WIZARD_OK);
    expect(
      validateDealFormWizardStep(2, { ...validUtilityBill, utilityServiceName: "  " }),
    ).toMatchObject({ ok: false, code: "utility-service" });
    expect(
      validateDealFormWizardStep(2, { ...validUtilityBill, utilityPeriodStart: "" }),
    ).toMatchObject({ ok: false, code: "utility-period" });
    expect(
      validateDealFormWizardStep(2, { ...validUtilityBill, utilityPeriodEnd: "" }),
    ).toMatchObject({ ok: false, code: "utility-period" });
    expect(
      validateDealFormWizardStep(2, {
        ...validUtilityBill,
        utilityPeriodStart: "2026-12-15",
        utilityPeriodEnd: "2026-12-01",
      }),
    ).toMatchObject({ ok: false, code: "utility-period-order" });
    expect(
      validateDealFormWizardStep(2, {
        ...validUtilityBill,
        utilityPreviousReading: 120,
        utilityCurrentReading: 120,
      }),
    ).toMatchObject({ ok: false, code: "utility-reading" });
    expect(
      validateDealFormWizardStep(2, {
        ...validUtilityBill,
        utilityPreviousReading: 130,
        utilityCurrentReading: 120,
      }),
    ).toMatchObject({ ok: false, code: "utility-reading" });
    expect(validateDealFormWizardStep(2, { ...validUtilityBill, utilityRate: 0 })).toMatchObject({
      ok: false,
      code: "utility-rate",
    });
    // Utility-only checks never block quotation/invoice validation.
    expect(validateDealFormWizardStep(2, validQuotation)).toEqual(FORM_WIZARD_OK);
  });

  it("blocks future steps on the first failing earlier step and opens earlier ones freely", () => {
    expect(navigateDealFormWizardStep(1, 5, { ...validQuotation, customerId: null })).toMatchObject(
      { ok: false, step: 1, blockedStep: 1, code: "customer" },
    );
    expect(navigateDealFormWizardStep(1, 5, { ...validQuotation, issueDate: "" })).toMatchObject({
      ok: false,
      step: 2,
      blockedStep: 2,
      code: "issue-date",
    });
    expect(
      navigateDealFormWizardStep(1, 5, { ...validQuotation, namedItemCount: 0 }),
    ).toMatchObject({ ok: false, step: 3, blockedStep: 3, code: "no-items" });
    expect(navigateDealFormWizardStep(1, 5, validQuotation)).toEqual({
      ok: true,
      step: 5,
      blockedStep: null,
      code: null,
      error: null,
    });
    expect(navigateDealFormWizardStep(4, 2, { ...validQuotation, customerId: null })).toMatchObject(
      { ok: true, step: 2, blockedStep: null },
    );
  });

  it("builds one-line collapsed summaries with sensible fallbacks", () => {
    expect(dealCustomerStepSummary({ customerName: "บริษัท ทดสอบ จำกัด" })).toBe(
      "บริษัท ทดสอบ จำกัด",
    );
    expect(dealCustomerStepSummary({ customerName: null })).toBe("ยังไม่ได้เลือกลูกค้า");

    expect(dealDateStepSummary({ issueDateLabel: "17/12/2569" })).toBe("17/12/2569");
    expect(dealDateStepSummary({ issueDateLabel: "" })).toBe("ยังไม่ระบุวันที่");
    expect(
      dealDateStepSummary({
        issueDateLabel: "17/12/2569",
        isUtilityBill: true,
        periodStartLabel: "01/12/2569",
        periodEndLabel: "15/12/2569",
      }),
    ).toBe("17/12/2569 · รอบบิล 01/12/2569–15/12/2569");
    expect(dealDateStepSummary({ issueDateLabel: "17/12/2569", isUtilityBill: true })).toBe(
      "17/12/2569 · รอบบิล ยังไม่ระบุรอบบิล",
    );

    expect(dealLinesStepSummary(0, "0.00")).toBe("ยังไม่มีรายการ");
    expect(dealLinesStepSummary(2, "2,140.00")).toBe("2 รายการ · ยอดรวม ฿2,140.00");

    expect(dealAdditionalStepSummary({ vatRate: 7, whtLabel: "3%", note: "ขอบคุณ" })).toBe(
      "VAT 7% · หัก ณ ที่จ่าย 3% · มีหมายเหตุ",
    );
    expect(dealAdditionalStepSummary({ vatRate: 0, whtLabel: "0%", note: "" })).toBe(
      "VAT 0% · หัก ณ ที่จ่าย 0% · ไม่มีหมายเหตุ",
    );

    expect(
      dealReviewStepSummary({
        customerName: "บริษัท ทดสอบ จำกัด",
        itemCount: 2,
        formattedNet: "2,140.00",
      }),
    ).toBe("บริษัท ทดสอบ จำกัด · 2 รายการ · ยอดสุทธิ ฿2,140.00");
    expect(dealReviewStepSummary({ customerName: "", itemCount: 0, formattedNet: "0.00" })).toBe(
      "ยังไม่ได้เลือกลูกค้า · 0 รายการ · ยอดสุทธิ ฿0.00",
    );
  });

  it("keeps invalid custom dates raw and never formats them", () => {
    let calls = 0;
    const format = (iso: string) => {
      calls += 1;
      const parsed = new Date(`${iso}T00:00:00Z`);
      if (Number.isNaN(parsed.getTime())) throw new RangeError("Invalid time value");
      return `formatted:${iso}`;
    };

    expect(dealDateDisplayLabel("2026-12-17", format)).toBe("formatted:2026-12-17");
    expect(calls).toBe(1);
    expect(dealDateDisplayLabel("2026-99-99", format)).toBe("2026-99-99");
    expect(dealDateDisplayLabel("2026-13-01", format)).toBe("2026-13-01");
    expect(dealDateDisplayLabel("2026-02-30", format)).toBe("2026-02-30");
    expect(dealDateDisplayLabel("not-a-date", format)).toBe("not-a-date");
    expect(dealDateDisplayLabel("", format, "ยังไม่ระบุวันที่")).toBe("ยังไม่ระบุวันที่");
    expect(calls).toBe(1);

    expect(
      dealDateStepSummary({
        issueDateLabel: dealDateDisplayLabel("2026-99-99", format),
        isUtilityBill: true,
        periodStartLabel: dealDateDisplayLabel("2026-13-01", format),
        periodEndLabel: dealDateDisplayLabel("2026-02-30", format),
      }),
    ).toBe("2026-99-99 · รอบบิล 2026-13-01–2026-02-30");
    expect(calls).toBe(1);
    expect(
      dealDateDisplayLabel("2026-12-17", () => {
        throw new RangeError("Invalid time value");
      }),
    ).toBe("2026-12-17");

    expect(dealUtilityPeriodLabel({ periodStartLabel: "01/12/2569" })).toBe("01/12/2569");
    expect(dealUtilityPeriodLabel({ periodEndLabel: "15/12/2569" })).toBe("15/12/2569");
    expect(dealUtilityPeriodLabel({})).toBe("ยังไม่ระบุรอบบิล");
  });
});
