import { describe, expect, it } from "vitest";
import { FORM_WIZARD_OK } from "../../src/lib/formWizard";
import {
  INVOICE_FROM_QUOTATION_WIZARD_ERRORS,
  INVOICE_FROM_QUOTATION_WIZARD_STEPS,
  INVOICE_FROM_QUOTATION_WIZARD_TOTAL_STEPS,
  adjacentInvoiceFromQuotationWizardStep,
  invoiceFromQuotationItemsSummary,
  invoiceFromQuotationOptionsSummary,
  invoiceFromQuotationSourcesSummary,
  invoiceFromQuotationStep1Summary,
  invoiceFromQuotationSummaryStepSummary,
  invoiceFromQuotationWizardStepLabel,
  invoiceFromQuotationWizardStepMeta,
  invoiceFromQuotationWizardStepName,
  navigateInvoiceFromQuotationWizardStep,
  validateInvoiceFromQuotationWizardStep,
  type InvoiceFromQuotationWizardValidationInput,
} from "../../src/lib/invoiceFromQuotationWizard";
import {
  INVOICE_FROM_DELIVERY_NOTES_WIZARD_ERRORS,
  INVOICE_FROM_DELIVERY_NOTES_WIZARD_STEPS,
  INVOICE_FROM_DELIVERY_NOTES_WIZARD_TOTAL_STEPS,
  adjacentInvoiceFromDeliveryNotesWizardStep,
  invoiceFromDeliveryNotesItemsSummary,
  invoiceFromDeliveryNotesOptionsSummary,
  invoiceFromDeliveryNotesSourcesSummary,
  invoiceFromDeliveryNotesStep1Summary,
  invoiceFromDeliveryNotesSummaryStepSummary,
  invoiceFromDeliveryNotesWizardStepLabel,
  invoiceFromDeliveryNotesWizardStepMeta,
  invoiceFromDeliveryNotesWizardStepName,
  navigateInvoiceFromDeliveryNotesWizardStep,
  validateInvoiceFromDeliveryNotesWizardStep,
  type InvoiceFromDeliveryNotesWizardValidationInput,
} from "../../src/lib/invoiceFromDeliveryNotesWizard";

describe("invoice-from-quotation wizard helpers", () => {
  const valid: InvoiceFromQuotationWizardValidationInput = {
    customerId: "cust-1",
    issueDate: "2026-12-17",
    selectedSourceCount: 1,
    billableItemCount: 2,
  };

  it("declares the five steps in order with compact header labels", () => {
    expect(INVOICE_FROM_QUOTATION_WIZARD_TOTAL_STEPS).toBe(5);
    expect(INVOICE_FROM_QUOTATION_WIZARD_STEPS.map((step) => step.step)).toEqual([1, 2, 3, 4, 5]);
    expect(INVOICE_FROM_QUOTATION_WIZARD_STEPS.map((step) => step.name)).toEqual([
      "ลูกค้าและรอบเอกสาร",
      "เลือกใบเสนอราคา",
      "รายการที่จะออกบิล",
      "ตัวเลือกเอกสาร",
      "สรุปและบันทึก",
    ]);
    expect(invoiceFromQuotationWizardStepLabel(1)).toBe("ขั้นที่ 1 จาก 5 · ลูกค้าและรอบเอกสาร");
    expect(invoiceFromQuotationWizardStepLabel(4)).toBe("ขั้นที่ 4 จาก 5 · ตัวเลือกเอกสาร");
    expect(invoiceFromQuotationWizardStepLabel(5)).toBe("ขั้นที่ 5 จาก 5 · สรุปและบันทึก");
    expect(invoiceFromQuotationWizardStepMeta(2).key).toBe("sources");
    expect(invoiceFromQuotationWizardStepName(3)).toBe("รายการที่จะออกบิล");
    expect(adjacentInvoiceFromQuotationWizardStep(1, "back")).toBe(1);
    expect(adjacentInvoiceFromQuotationWizardStep(1, "next")).toBe(2);
    expect(adjacentInvoiceFromQuotationWizardStep(5, "next")).toBe(5);
    expect(adjacentInvoiceFromQuotationWizardStep(5, "back")).toBe(4);
  });

  it("validates customer/date, source selection, items and leaves options/summary open", () => {
    expect(validateInvoiceFromQuotationWizardStep(1, valid)).toEqual(FORM_WIZARD_OK);
    expect(validateInvoiceFromQuotationWizardStep(1, { ...valid, customerId: null })).toMatchObject(
      {
        ok: false,
        code: "customer",
        error: INVOICE_FROM_QUOTATION_WIZARD_ERRORS.customer,
      },
    );
    expect(
      validateInvoiceFromQuotationWizardStep(1, { ...valid, customerId: "   " }),
    ).toMatchObject({ ok: false, code: "customer" });
    expect(validateInvoiceFromQuotationWizardStep(1, { ...valid, issueDate: "" })).toMatchObject({
      ok: false,
      code: "issue-date",
      error: INVOICE_FROM_QUOTATION_WIZARD_ERRORS.issueDate,
    });
    expect(
      validateInvoiceFromQuotationWizardStep(2, { ...valid, selectedSourceCount: 0 }),
    ).toMatchObject({
      ok: false,
      code: "no-sources",
      error: INVOICE_FROM_QUOTATION_WIZARD_ERRORS.noSources,
    });
    expect(validateInvoiceFromQuotationWizardStep(2, valid)).toEqual(FORM_WIZARD_OK);
    expect(
      validateInvoiceFromQuotationWizardStep(3, { ...valid, billableItemCount: 0 }),
    ).toMatchObject({
      ok: false,
      code: "no-items",
      error: INVOICE_FROM_QUOTATION_WIZARD_ERRORS.noItems,
    });
    expect(validateInvoiceFromQuotationWizardStep(3, valid)).toEqual(FORM_WIZARD_OK);
    expect(validateInvoiceFromQuotationWizardStep(4, { ...valid, billableItemCount: 0 })).toEqual(
      FORM_WIZARD_OK,
    );
    expect(validateInvoiceFromQuotationWizardStep(5, { ...valid, billableItemCount: 0 })).toEqual(
      FORM_WIZARD_OK,
    );
  });

  it("blocks future steps on the first failing earlier step and opens earlier ones freely", () => {
    expect(
      navigateInvoiceFromQuotationWizardStep(1, 5, { ...valid, selectedSourceCount: 0 }),
    ).toMatchObject({ ok: false, step: 2, blockedStep: 2, code: "no-sources" });
    expect(
      navigateInvoiceFromQuotationWizardStep(2, 5, { ...valid, billableItemCount: 0 }),
    ).toMatchObject({ ok: false, step: 3, blockedStep: 3, code: "no-items" });
    expect(navigateInvoiceFromQuotationWizardStep(1, 5, valid)).toEqual({
      ok: true,
      step: 5,
      blockedStep: null,
      code: null,
      error: null,
    });
    expect(
      navigateInvoiceFromQuotationWizardStep(4, 2, { ...valid, selectedSourceCount: 0 }),
    ).toMatchObject({ ok: true, step: 2, blockedStep: null });
  });

  it("builds one-line collapsed summaries with sensible fallbacks", () => {
    expect(
      invoiceFromQuotationStep1Summary({
        customerName: "บริษัท ทดสอบ จำกัด",
        issueDateLabel: "17/12/2569",
      }),
    ).toBe("บริษัท ทดสอบ จำกัด · 17/12/2569");
    expect(invoiceFromQuotationStep1Summary({ customerName: null, issueDateLabel: "" })).toBe(
      "ยังไม่ได้เลือกลูกค้า · ยังไม่ระบุวันที่",
    );
    expect(invoiceFromQuotationSourcesSummary({ selectedCount: 0 })).toBe(
      "ยังไม่ได้เลือกใบเสนอราคา",
    );
    expect(
      invoiceFromQuotationSourcesSummary({ selectedCount: 1, documentNumbers: ["QT-001"] }),
    ).toBe("1 ใบเสนอราคา · QT-001");
    expect(
      invoiceFromQuotationSourcesSummary({
        selectedCount: 2,
        documentNumbers: ["QT-001", "QT-002"],
      }),
    ).toBe("2 ใบเสนอราคา · QT-001 และอีก 1 ใบ");
    expect(invoiceFromQuotationSourcesSummary({ selectedCount: 2 })).toBe("2 ใบเสนอราคา");
    expect(invoiceFromQuotationItemsSummary(0, "0.00")).toBe("ยังไม่มีรายการที่จะออกบิล");
    expect(invoiceFromQuotationItemsSummary(2, "2,140.00")).toBe("2 รายการ · ยอดรวม ฿2,140.00");
    expect(invoiceFromQuotationOptionsSummary({ printTitleLabel: "" })).toBe(
      "รูปแบบเอกสารเลือกตอนยืนยัน",
    );
    expect(invoiceFromQuotationOptionsSummary({ printTitleLabel: "ใบกำกับภาษี/ใบแจ้งหนี้" })).toBe(
      "หัวเอกสาร: ใบกำกับภาษี/ใบแจ้งหนี้",
    );
    expect(invoiceFromQuotationSummaryStepSummary(0, "0.00")).toBe("ยังไม่มีรายการที่จะออกบิล");
    expect(invoiceFromQuotationSummaryStepSummary(2, "2,140.00")).toBe(
      "2 รายการ · ยอดสุทธิ ฿2,140.00",
    );
  });
});

describe("invoice-from-delivery-notes wizard helpers", () => {
  const valid: InvoiceFromDeliveryNotesWizardValidationInput = {
    customerId: "cust-1",
    issueDate: "2026-12-17",
    selectedSourceCount: 1,
    billableItemCount: 2,
  };

  it("declares the five steps in order with compact header labels", () => {
    expect(INVOICE_FROM_DELIVERY_NOTES_WIZARD_TOTAL_STEPS).toBe(5);
    expect(INVOICE_FROM_DELIVERY_NOTES_WIZARD_STEPS.map((step) => step.step)).toEqual([
      1, 2, 3, 4, 5,
    ]);
    expect(INVOICE_FROM_DELIVERY_NOTES_WIZARD_STEPS.map((step) => step.name)).toEqual([
      "ลูกค้าและรอบเอกสาร",
      "เลือกใบส่งของ",
      "รายการที่จะออกบิล",
      "ตัวเลือกเอกสาร",
      "สรุปและบันทึก",
    ]);
    expect(invoiceFromDeliveryNotesWizardStepLabel(2)).toBe("ขั้นที่ 2 จาก 5 · เลือกใบส่งของ");
    expect(invoiceFromDeliveryNotesWizardStepLabel(4)).toBe("ขั้นที่ 4 จาก 5 · ตัวเลือกเอกสาร");
    expect(invoiceFromDeliveryNotesWizardStepLabel(5)).toBe("ขั้นที่ 5 จาก 5 · สรุปและบันทึก");
    expect(invoiceFromDeliveryNotesWizardStepMeta(4).key).toBe("options");
    expect(invoiceFromDeliveryNotesWizardStepName(3)).toBe("รายการที่จะออกบิล");
    expect(adjacentInvoiceFromDeliveryNotesWizardStep(1, "back")).toBe(1);
    expect(adjacentInvoiceFromDeliveryNotesWizardStep(1, "next")).toBe(2);
    expect(adjacentInvoiceFromDeliveryNotesWizardStep(5, "next")).toBe(5);
    expect(adjacentInvoiceFromDeliveryNotesWizardStep(5, "back")).toBe(4);
  });

  it("validates customer/date, delivery-note selection, items and leaves options/summary open", () => {
    expect(validateInvoiceFromDeliveryNotesWizardStep(1, valid)).toEqual(FORM_WIZARD_OK);
    expect(
      validateInvoiceFromDeliveryNotesWizardStep(1, { ...valid, customerId: "" }),
    ).toMatchObject({
      ok: false,
      code: "customer",
      error: INVOICE_FROM_DELIVERY_NOTES_WIZARD_ERRORS.customer,
    });
    expect(
      validateInvoiceFromDeliveryNotesWizardStep(1, { ...valid, issueDate: "" }),
    ).toMatchObject({
      ok: false,
      code: "issue-date",
      error: INVOICE_FROM_DELIVERY_NOTES_WIZARD_ERRORS.issueDate,
    });
    expect(
      validateInvoiceFromDeliveryNotesWizardStep(2, { ...valid, selectedSourceCount: 0 }),
    ).toMatchObject({
      ok: false,
      code: "no-sources",
      error: INVOICE_FROM_DELIVERY_NOTES_WIZARD_ERRORS.noSources,
    });
    expect(validateInvoiceFromDeliveryNotesWizardStep(2, valid)).toEqual(FORM_WIZARD_OK);
    expect(
      validateInvoiceFromDeliveryNotesWizardStep(3, { ...valid, billableItemCount: 0 }),
    ).toMatchObject({
      ok: false,
      code: "no-items",
      error: INVOICE_FROM_DELIVERY_NOTES_WIZARD_ERRORS.noItems,
    });
    expect(validateInvoiceFromDeliveryNotesWizardStep(3, valid)).toEqual(FORM_WIZARD_OK);
    expect(
      validateInvoiceFromDeliveryNotesWizardStep(4, { ...valid, billableItemCount: 0 }),
    ).toEqual(FORM_WIZARD_OK);
    expect(
      validateInvoiceFromDeliveryNotesWizardStep(5, { ...valid, billableItemCount: 0 }),
    ).toEqual(FORM_WIZARD_OK);
  });

  it("blocks future steps on the first failing earlier step and opens earlier ones freely", () => {
    expect(
      navigateInvoiceFromDeliveryNotesWizardStep(1, 5, {
        ...valid,
        selectedSourceCount: 0,
      }),
    ).toMatchObject({ ok: false, step: 2, blockedStep: 2, code: "no-sources" });
    expect(
      navigateInvoiceFromDeliveryNotesWizardStep(2, 5, { ...valid, billableItemCount: 0 }),
    ).toMatchObject({ ok: false, step: 3, blockedStep: 3, code: "no-items" });
    expect(navigateInvoiceFromDeliveryNotesWizardStep(1, 5, valid)).toEqual({
      ok: true,
      step: 5,
      blockedStep: null,
      code: null,
      error: null,
    });
    expect(
      navigateInvoiceFromDeliveryNotesWizardStep(5, 3, {
        ...valid,
        billableItemCount: 0,
      }),
    ).toMatchObject({ ok: true, step: 3, blockedStep: null });
  });

  it("builds one-line collapsed summaries with sensible fallbacks", () => {
    expect(
      invoiceFromDeliveryNotesStep1Summary({
        customerName: "บริษัท ทดสอบ จำกัด",
        issueDateLabel: "17/12/2569",
      }),
    ).toBe("บริษัท ทดสอบ จำกัด · 17/12/2569");
    expect(invoiceFromDeliveryNotesStep1Summary({ customerName: "", issueDateLabel: "" })).toBe(
      "ยังไม่ได้เลือกลูกค้า · ยังไม่ระบุวันที่",
    );
    expect(invoiceFromDeliveryNotesSourcesSummary({ selectedCount: 0 })).toBe(
      "ยังไม่ได้เลือกใบส่งของ",
    );
    expect(
      invoiceFromDeliveryNotesSourcesSummary({ selectedCount: 1, documentNumbers: ["DN-001"] }),
    ).toBe("1 ใบส่งของ · DN-001");
    expect(
      invoiceFromDeliveryNotesSourcesSummary({
        selectedCount: 3,
        documentNumbers: ["DN-001", "DN-002", "DN-003"],
      }),
    ).toBe("3 ใบส่งของ · DN-001 และอีก 2 ใบ");
    expect(invoiceFromDeliveryNotesSourcesSummary({ selectedCount: 2 })).toBe("2 ใบส่งของ");
    expect(invoiceFromDeliveryNotesItemsSummary(0, "0.00")).toBe("ยังไม่มีรายการที่จะออกบิล");
    expect(invoiceFromDeliveryNotesItemsSummary(1, "500.00")).toBe("1 รายการ · ยอดรวม ฿500.00");
    expect(invoiceFromDeliveryNotesOptionsSummary({})).toBe("รูปแบบเอกสารเลือกตอนยืนยัน");
    expect(invoiceFromDeliveryNotesOptionsSummary({ appendixSelected: true })).toBe(
      "แนบภาคผนวกรายละเอียดการส่งของ · รูปแบบเอกสารเลือกตอนยืนยัน",
    );
    expect(invoiceFromDeliveryNotesSummaryStepSummary(0, "0.00")).toBe("ยังไม่มีรายการที่จะออกบิล");
    expect(invoiceFromDeliveryNotesSummaryStepSummary(1, "500.00")).toBe(
      "1 รายการ · ยอดสุทธิ ฿500.00",
    );
  });
});
