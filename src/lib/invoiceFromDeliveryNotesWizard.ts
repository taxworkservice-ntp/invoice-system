import {
  FORM_WIZARD_OK,
  adjacentFormWizardStep,
  formWizardFailure,
  formWizardStepLabel,
  navigateFormWizardStep,
  type FormWizardDirection,
  type FormWizardNavigationResult,
  type FormWizardStepMeta,
  type FormWizardValidationResult,
} from "./formWizard";

/**
 * Pure metadata, summaries and step validation for the invoice-from-delivery-
 * notes form's five-step accordion wizard. No React/Supabase imports.
 */

export type InvoiceFromDeliveryNotesWizardStep = 1 | 2 | 3 | 4 | 5;

export const INVOICE_FROM_DELIVERY_NOTES_WIZARD_TOTAL_STEPS = 5;

export const INVOICE_FROM_DELIVERY_NOTES_WIZARD_STEPS: readonly FormWizardStepMeta<InvoiceFromDeliveryNotesWizardStep>[] =
  [
    { step: 1, key: "customer", name: "ลูกค้าและรอบเอกสาร" },
    { step: 2, key: "sources", name: "เลือกใบส่งของ" },
    { step: 3, key: "lines", name: "รายการที่จะออกบิล" },
    { step: 4, key: "options", name: "ตัวเลือกเอกสาร" },
    { step: 5, key: "summary", name: "สรุปและบันทึก" },
  ] as const;

export function invoiceFromDeliveryNotesWizardStepMeta(
  step: InvoiceFromDeliveryNotesWizardStep,
): FormWizardStepMeta<InvoiceFromDeliveryNotesWizardStep> {
  return INVOICE_FROM_DELIVERY_NOTES_WIZARD_STEPS[step - 1];
}

export function invoiceFromDeliveryNotesWizardStepName(
  step: InvoiceFromDeliveryNotesWizardStep,
): string {
  return invoiceFromDeliveryNotesWizardStepMeta(step).name;
}

export function invoiceFromDeliveryNotesWizardStepLabel(
  step: InvoiceFromDeliveryNotesWizardStep,
): string {
  return formWizardStepLabel(
    step,
    INVOICE_FROM_DELIVERY_NOTES_WIZARD_TOTAL_STEPS,
    invoiceFromDeliveryNotesWizardStepName(step),
  );
}

export function adjacentInvoiceFromDeliveryNotesWizardStep(
  step: InvoiceFromDeliveryNotesWizardStep,
  direction: FormWizardDirection,
): InvoiceFromDeliveryNotesWizardStep {
  return adjacentFormWizardStep(step, INVOICE_FROM_DELIVERY_NOTES_WIZARD_TOTAL_STEPS, direction);
}

export type InvoiceFromDeliveryNotesWizardIssueCode =
  "customer" | "issue-date" | "no-sources" | "no-items";

export const INVOICE_FROM_DELIVERY_NOTES_WIZARD_ERRORS = {
  customer: "กรุณาเลือกลูกค้า",
  issueDate: "กรุณาเลือกวันที่ใบแจ้งหนี้",
  noSources: "กรุณาเลือกอย่างน้อย 1 ใบส่งของ",
  noItems: "ยังไม่มีรายการที่จะออกบิล (ระบุจำนวนที่มากกว่า 0)",
} as const;

export interface InvoiceFromDeliveryNotesWizardValidationInput {
  customerId?: string | null;
  issueDate: string;
  /** Selected source delivery notes that have billable (remaining) lines. */
  selectedSourceCount: number;
  /** Editable invoice lines whose bill quantity is greater than zero. */
  billableItemCount: number;
}

export function validateInvoiceFromDeliveryNotesWizardStep(
  step: InvoiceFromDeliveryNotesWizardStep,
  input: InvoiceFromDeliveryNotesWizardValidationInput,
): FormWizardValidationResult<InvoiceFromDeliveryNotesWizardIssueCode> {
  switch (step) {
    case 1: {
      if (!String(input.customerId || "").trim()) {
        return formWizardFailure("customer", INVOICE_FROM_DELIVERY_NOTES_WIZARD_ERRORS.customer);
      }
      if (!input.issueDate.trim()) {
        return formWizardFailure("issue-date", INVOICE_FROM_DELIVERY_NOTES_WIZARD_ERRORS.issueDate);
      }
      return FORM_WIZARD_OK;
    }
    case 2: {
      if (input.selectedSourceCount <= 0) {
        return formWizardFailure("no-sources", INVOICE_FROM_DELIVERY_NOTES_WIZARD_ERRORS.noSources);
      }
      return FORM_WIZARD_OK;
    }
    case 3: {
      if (input.billableItemCount <= 0) {
        return formWizardFailure("no-items", INVOICE_FROM_DELIVERY_NOTES_WIZARD_ERRORS.noItems);
      }
      return FORM_WIZARD_OK;
    }
    case 4:
    case 5:
      return FORM_WIZARD_OK;
  }
}

export function navigateInvoiceFromDeliveryNotesWizardStep(
  current: InvoiceFromDeliveryNotesWizardStep,
  target: InvoiceFromDeliveryNotesWizardStep,
  input: InvoiceFromDeliveryNotesWizardValidationInput,
): FormWizardNavigationResult<
  InvoiceFromDeliveryNotesWizardStep,
  InvoiceFromDeliveryNotesWizardIssueCode
> {
  return navigateFormWizardStep({
    current,
    target,
    validateStep: (step) => validateInvoiceFromDeliveryNotesWizardStep(step, input),
  });
}

/** One-line collapsed summaries for the five step cards. */
export function invoiceFromDeliveryNotesStep1Summary(input: {
  customerName?: string | null;
  issueDateLabel: string;
}): string {
  const customer = input.customerName?.trim() || "ยังไม่ได้เลือกลูกค้า";
  const date = input.issueDateLabel.trim() || "ยังไม่ระบุวันที่";
  return `${customer} · ${date}`;
}

export function invoiceFromDeliveryNotesSourcesSummary(input: {
  selectedCount: number;
  documentNumbers?: readonly (string | null | undefined)[];
}): string {
  if (input.selectedCount <= 0) return "ยังไม่ได้เลือกใบส่งของ";
  const labels = (input.documentNumbers ?? []).map((value) => (value || "").trim()).filter(Boolean);
  if (labels.length === 0) return `${input.selectedCount} ใบส่งของ`;
  if (labels.length === 1) return `${input.selectedCount} ใบส่งของ · ${labels[0]}`;
  return `${input.selectedCount} ใบส่งของ · ${labels[0]} และอีก ${labels.length - 1} ใบ`;
}

export function invoiceFromDeliveryNotesItemsSummary(
  billableItemCount: number,
  formattedTotal: string,
): string {
  if (billableItemCount <= 0) return "ยังไม่มีรายการที่จะออกบิล";
  return `${billableItemCount} รายการ · ยอดรวม ฿${formattedTotal}`;
}

export function invoiceFromDeliveryNotesOptionsSummary(input: {
  appendixSelected?: boolean;
}): string {
  return input.appendixSelected
    ? "แนบภาคผนวกรายละเอียดการส่งของ · รูปแบบเอกสารเลือกตอนยืนยัน"
    : "รูปแบบเอกสารเลือกตอนยืนยัน";
}

export function invoiceFromDeliveryNotesSummaryStepSummary(
  billableItemCount: number,
  formattedNet: string,
): string {
  if (billableItemCount <= 0) return "ยังไม่มีรายการที่จะออกบิล";
  return `${billableItemCount} รายการ · ยอดสุทธิ ฿${formattedNet}`;
}
