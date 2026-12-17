import { describe, expect, it } from "vitest";
import {
  FORM_WIZARD_OK,
  adjacentFormWizardStep,
  formAccordionStepAccessibleName,
  formWizardFailure,
  formWizardStepLabel,
  navigateFormWizardStep,
  type FormWizardValidationResult,
} from "../../src/lib/formWizard";
import {
  BILLING_NOTE_WIZARD_ERRORS,
  BILLING_NOTE_WIZARD_STEPS,
  BILLING_NOTE_WIZARD_TOTAL_STEPS,
  adjacentBillingNoteWizardStep,
  billingNoteInvoicesSummary,
  billingNoteStep1Summary,
  billingNoteSummaryStepSummary,
  billingNoteWizardStepLabel,
  billingNoteWizardStepMeta,
  billingNoteWizardStepName,
  navigateBillingNoteWizardStep,
  validateBillingNoteWizardStep,
  type BillingNoteWizardValidationInput,
} from "../../src/lib/billingNoteWizard";
import {
  CREDIT_NOTE_WIZARD_ERRORS,
  CREDIT_NOTE_WIZARD_STEPS,
  CREDIT_NOTE_WIZARD_TOTAL_STEPS,
  adjacentCreditNoteWizardStep,
  creditNoteLinesSummary,
  creditNoteStep1Summary,
  creditNoteSummaryStepSummary,
  creditNoteWizardStepLabel,
  creditNoteWizardStepMeta,
  creditNoteWizardStepName,
  navigateCreditNoteWizardStep,
  validateCreditNoteWizardStep,
  type CreditNoteWizardValidationInput,
} from "../../src/lib/creditNoteWizard";

describe("generic form wizard helpers", () => {
  it("builds the compact header caption and clamps back/next moves", () => {
    expect(formWizardStepLabel(2, 3, "ใบแจ้งหนี้")).toBe("ขั้นที่ 2 จาก 3 · ใบแจ้งหนี้");
    expect(adjacentFormWizardStep(1, 3, "back")).toBe(1);
    expect(adjacentFormWizardStep(1, 3, "next")).toBe(2);
    expect(adjacentFormWizardStep(3, 3, "next")).toBe(3);
    expect(adjacentFormWizardStep(3, 3, "back")).toBe(2);
  });

  it("keeps the collapsed summary and edit hint in the accordion button name", () => {
    expect(
      formAccordionStepAccessibleName({
        step: 1,
        title: "ลูกค้าและวันที่",
        summary: "บริษัท ทดสอบ จำกัด · 17/12/2569",
        active: false,
        done: true,
      }),
    ).toBe("ขั้นตอนที่ 1: ลูกค้าและวันที่ · บริษัท ทดสอบ จำกัด · 17/12/2569 · แก้ไข");
    expect(
      formAccordionStepAccessibleName({
        step: 2,
        title: "ใบแจ้งหนี้",
        summary: "2 ใบแจ้งหนี้",
        active: true,
        done: false,
      }),
    ).toBe("ขั้นตอนที่ 2: ใบแจ้งหนี้");
    expect(
      formAccordionStepAccessibleName({
        step: 2,
        title: "ใบแจ้งหนี้",
        summary: "  2 ใบแจ้งหนี้  ",
        active: false,
        done: false,
      }),
    ).toBe("ขั้นตอนที่ 2: ใบแจ้งหนี้ · 2 ใบแจ้งหนี้");
  });

  it("opens backward steps without validating and blocks forward steps on the first failing earlier step", () => {
    const validateStep = (step: number): FormWizardValidationResult<"first" | "second"> => {
      if (step === 1) return formWizardFailure("first", "step 1 is incomplete");
      if (step === 2) return formWizardFailure("second", "step 2 is incomplete");
      return FORM_WIZARD_OK;
    };

    expect(navigateFormWizardStep({ current: 2, target: 1, validateStep })).toEqual({
      ok: true,
      step: 1,
      blockedStep: null,
      code: null,
      error: null,
    });

    expect(navigateFormWizardStep({ current: 1, target: 3, validateStep })).toEqual({
      ok: false,
      step: 1,
      blockedStep: 1,
      code: "first",
      error: "step 1 is incomplete",
    });

    const onlySecondFails = (step: number): FormWizardValidationResult<"second"> =>
      step === 2 ? formWizardFailure("second", "step 2 is incomplete") : FORM_WIZARD_OK;
    expect(
      navigateFormWizardStep({ current: 2, target: 3, validateStep: onlySecondFails }),
    ).toEqual({
      ok: false,
      step: 2,
      blockedStep: 2,
      code: "second",
      error: "step 2 is incomplete",
    });
    expect(
      navigateFormWizardStep({ current: 2, target: 3, validateStep: () => FORM_WIZARD_OK }),
    ).toEqual({ ok: true, step: 3, blockedStep: null, code: null, error: null });
  });
});

describe("billing-note wizard helpers", () => {
  const valid: BillingNoteWizardValidationInput = {
    customerId: "cust-1",
    issueDate: "2026-12-17",
    dueDate: "2026-12-24",
    selectedInvoiceCount: 1,
  };

  it("declares the three approved steps in order", () => {
    expect(BILLING_NOTE_WIZARD_TOTAL_STEPS).toBe(3);
    expect(BILLING_NOTE_WIZARD_STEPS.map((step) => step.step)).toEqual([1, 2, 3]);
    expect(BILLING_NOTE_WIZARD_STEPS.map((step) => step.name)).toEqual([
      "ลูกค้าและวันที่",
      "ใบแจ้งหนี้",
      "สรุปและบันทึก",
    ]);
    expect(billingNoteWizardStepLabel(1)).toBe("ขั้นที่ 1 จาก 3 · ลูกค้าและวันที่");
    expect(billingNoteWizardStepLabel(3)).toBe("ขั้นที่ 3 จาก 3 · สรุปและบันทึก");
    expect(billingNoteWizardStepMeta(2).key).toBe("invoices");
    expect(billingNoteWizardStepName(2)).toBe("ใบแจ้งหนี้");
    expect(adjacentBillingNoteWizardStep(1, "back")).toBe(1);
    expect(adjacentBillingNoteWizardStep(3, "next")).toBe(3);
  });

  it("validates step 1 customer/issue/due and step 2 invoice selection", () => {
    expect(validateBillingNoteWizardStep(1, valid)).toEqual(FORM_WIZARD_OK);
    expect(validateBillingNoteWizardStep(1, { ...valid, customerId: null })).toMatchObject({
      ok: false,
      code: "customer",
      error: BILLING_NOTE_WIZARD_ERRORS.customer,
    });
    expect(validateBillingNoteWizardStep(1, { ...valid, issueDate: "" })).toMatchObject({
      ok: false,
      code: "issue-date",
      error: BILLING_NOTE_WIZARD_ERRORS.issueDate,
    });
    expect(validateBillingNoteWizardStep(1, { ...valid, dueDate: "" })).toMatchObject({
      ok: false,
      code: "due-date",
      error: BILLING_NOTE_WIZARD_ERRORS.dueDate,
    });
    expect(
      validateBillingNoteWizardStep(1, {
        ...valid,
        issueDate: "2026-12-20",
        dueDate: "2026-12-17",
      }),
    ).toMatchObject({
      ok: false,
      code: "due-before-issue",
      error: BILLING_NOTE_WIZARD_ERRORS.dueDateBeforeIssue,
    });
    expect(validateBillingNoteWizardStep(2, { ...valid, selectedInvoiceCount: 0 })).toMatchObject({
      ok: false,
      code: "no-invoices",
      error: BILLING_NOTE_WIZARD_ERRORS.invoices,
    });
    expect(validateBillingNoteWizardStep(2, valid)).toEqual(FORM_WIZARD_OK);
    expect(validateBillingNoteWizardStep(3, valid)).toEqual(FORM_WIZARD_OK);
  });

  it("blocks future steps on the first failing earlier step", () => {
    expect(
      navigateBillingNoteWizardStep(1, 3, { ...valid, selectedInvoiceCount: 0 }),
    ).toMatchObject({ ok: false, step: 2, blockedStep: 2, code: "no-invoices" });
    expect(navigateBillingNoteWizardStep(1, 3, valid)).toEqual({
      ok: true,
      step: 3,
      blockedStep: null,
      code: null,
      error: null,
    });
    expect(navigateBillingNoteWizardStep(3, 1, { ...valid, customerId: null })).toMatchObject({
      ok: true,
      step: 1,
    });
  });

  it("builds one-line collapsed summaries", () => {
    expect(
      billingNoteStep1Summary({ customerName: "บริษัท ทดสอบ จำกัด", issueDateLabel: "17/12/2569" }),
    ).toBe("บริษัท ทดสอบ จำกัด · 17/12/2569");
    expect(billingNoteStep1Summary({ customerName: null, issueDateLabel: "" })).toBe(
      "ยังไม่ได้เลือกลูกค้า · ยังไม่ระบุวันที่",
    );
    expect(billingNoteInvoicesSummary(0)).toBe("ยังไม่ได้เลือกใบแจ้งหนี้");
    expect(billingNoteInvoicesSummary(2)).toBe("2 ใบแจ้งหนี้");
    expect(billingNoteSummaryStepSummary(0, "1,070.00")).toBe("ยังไม่ได้เลือกใบแจ้งหนี้");
    expect(billingNoteSummaryStepSummary(2, "1,070.00")).toBe(
      "2 ใบแจ้งหนี้ · ยอดโอนสุทธิ ฿1,070.00",
    );
  });
});

describe("credit/debit note wizard helpers", () => {
  const valid: CreditNoteWizardValidationInput = {
    customerId: "cust-1",
    issueDate: "2026-12-17",
    itemCount: 1,
  };

  it("declares the three approved steps in order", () => {
    expect(CREDIT_NOTE_WIZARD_TOTAL_STEPS).toBe(3);
    expect(CREDIT_NOTE_WIZARD_STEPS.map((step) => step.step)).toEqual([1, 2, 3]);
    expect(CREDIT_NOTE_WIZARD_STEPS.map((step) => step.name)).toEqual([
      "ลูกค้าและเอกสารอ้างอิง",
      "รายการ",
      "สรุปและบันทึก",
    ]);
    expect(creditNoteWizardStepLabel(1)).toBe("ขั้นที่ 1 จาก 3 · ลูกค้าและเอกสารอ้างอิง");
    expect(creditNoteWizardStepLabel(3)).toBe("ขั้นที่ 3 จาก 3 · สรุปและบันทึก");
    expect(creditNoteWizardStepMeta(2).key).toBe("lines");
    expect(creditNoteWizardStepName(2)).toBe("รายการ");
    expect(adjacentCreditNoteWizardStep(1, "back")).toBe(1);
    expect(adjacentCreditNoteWizardStep(3, "next")).toBe(3);
  });

  it("validates customer/date and the minimum one item", () => {
    expect(validateCreditNoteWizardStep(1, valid)).toEqual(FORM_WIZARD_OK);
    expect(validateCreditNoteWizardStep(1, { ...valid, customerId: null })).toMatchObject({
      ok: false,
      code: "customer",
      error: CREDIT_NOTE_WIZARD_ERRORS.customer,
    });
    expect(validateCreditNoteWizardStep(1, { ...valid, issueDate: "" })).toMatchObject({
      ok: false,
      code: "issue-date",
      error: CREDIT_NOTE_WIZARD_ERRORS.issueDate,
    });
    expect(validateCreditNoteWizardStep(2, { ...valid, itemCount: 0 })).toMatchObject({
      ok: false,
      code: "no-items",
      error: CREDIT_NOTE_WIZARD_ERRORS.noItems,
    });
    expect(validateCreditNoteWizardStep(2, valid)).toEqual(FORM_WIZARD_OK);
    expect(validateCreditNoteWizardStep(3, valid)).toEqual(FORM_WIZARD_OK);
  });

  it("blocks future steps on the first failing earlier step", () => {
    expect(navigateCreditNoteWizardStep(1, 3, { ...valid, itemCount: 0 })).toMatchObject({
      ok: false,
      step: 2,
      blockedStep: 2,
      code: "no-items",
    });
    expect(navigateCreditNoteWizardStep(1, 3, valid)).toEqual({
      ok: true,
      step: 3,
      blockedStep: null,
      code: null,
      error: null,
    });
    expect(navigateCreditNoteWizardStep(3, 1, { ...valid, customerId: null })).toMatchObject({
      ok: true,
      step: 1,
    });
  });

  it("builds one-line collapsed summaries", () => {
    expect(
      creditNoteStep1Summary({ customerName: "บริษัท ทดสอบ จำกัด", issueDateLabel: "17/12/2569" }),
    ).toBe("บริษัท ทดสอบ จำกัด · 17/12/2569");
    expect(creditNoteStep1Summary({ customerName: "", issueDateLabel: "" })).toBe(
      "ยังไม่ระบุลูกค้า · ยังไม่เลือกวันที่",
    );
    expect(creditNoteLinesSummary(0)).toBe("ยังไม่มีรายการ");
    expect(creditNoteLinesSummary(2)).toBe("2 รายการ");
    expect(creditNoteSummaryStepSummary(0, "ยอดเครดิตสุทธิ ฿1,070.00")).toBe("ยังไม่มีรายการ");
    expect(creditNoteSummaryStepSummary(2, "ยอดเครดิตสุทธิ ฿1,070.00")).toBe(
      "2 รายการ · ยอดเครดิตสุทธิ ฿1,070.00",
    );
  });
});
