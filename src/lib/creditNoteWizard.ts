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
 * Pure metadata, summaries and step validation for the credit/debit note
 * form's three-step accordion wizard. No React/Supabase imports.
 */

export type CreditNoteWizardStep = 1 | 2 | 3;

export const CREDIT_NOTE_WIZARD_TOTAL_STEPS = 3;

export const CREDIT_NOTE_WIZARD_STEPS: readonly FormWizardStepMeta<CreditNoteWizardStep>[] = [
  { step: 1, key: "customer", name: "ลูกค้าและเอกสารอ้างอิง" },
  { step: 2, key: "lines", name: "รายการ" },
  { step: 3, key: "summary", name: "สรุปและบันทึก" },
] as const;

export function creditNoteWizardStepMeta(
  step: CreditNoteWizardStep,
): FormWizardStepMeta<CreditNoteWizardStep> {
  return CREDIT_NOTE_WIZARD_STEPS[step - 1];
}

export function creditNoteWizardStepName(step: CreditNoteWizardStep): string {
  return creditNoteWizardStepMeta(step).name;
}

export function creditNoteWizardStepLabel(step: CreditNoteWizardStep): string {
  return formWizardStepLabel(step, CREDIT_NOTE_WIZARD_TOTAL_STEPS, creditNoteWizardStepName(step));
}

export function adjacentCreditNoteWizardStep(
  step: CreditNoteWizardStep,
  direction: FormWizardDirection,
): CreditNoteWizardStep {
  return adjacentFormWizardStep(step, CREDIT_NOTE_WIZARD_TOTAL_STEPS, direction);
}

export type CreditNoteWizardIssueCode = "customer" | "issue-date" | "no-items";

export const CREDIT_NOTE_WIZARD_ERRORS = {
  customer: "กำลังโหลดข้อมูลลูกค้า กรุณาลองอีกครั้ง",
  issueDate: "กรุณาเลือกวันที่ออกเอกสาร",
  noItems: "กรุณาเพิ่มรายการอย่างน้อย 1 รายการ",
} as const;

export interface CreditNoteWizardValidationInput {
  customerId?: string | null;
  issueDate: string;
  itemCount: number;
}

export function validateCreditNoteWizardStep(
  step: CreditNoteWizardStep,
  input: CreditNoteWizardValidationInput,
): FormWizardValidationResult<CreditNoteWizardIssueCode> {
  switch (step) {
    case 1: {
      if (!String(input.customerId || "").trim()) {
        return formWizardFailure("customer", CREDIT_NOTE_WIZARD_ERRORS.customer);
      }
      if (!input.issueDate) {
        return formWizardFailure("issue-date", CREDIT_NOTE_WIZARD_ERRORS.issueDate);
      }
      return FORM_WIZARD_OK;
    }
    case 2: {
      if (input.itemCount <= 0) {
        return formWizardFailure("no-items", CREDIT_NOTE_WIZARD_ERRORS.noItems);
      }
      return FORM_WIZARD_OK;
    }
    case 3:
      return FORM_WIZARD_OK;
  }
}

export function navigateCreditNoteWizardStep(
  current: CreditNoteWizardStep,
  target: CreditNoteWizardStep,
  input: CreditNoteWizardValidationInput,
): FormWizardNavigationResult<CreditNoteWizardStep, CreditNoteWizardIssueCode> {
  return navigateFormWizardStep({
    current,
    target,
    validateStep: (step) => validateCreditNoteWizardStep(step, input),
  });
}

/** One-line collapsed summaries for the three step cards. */
export function creditNoteStep1Summary(input: {
  customerName?: string | null;
  issueDateLabel: string;
}): string {
  const customer = input.customerName?.trim() || "ยังไม่ระบุลูกค้า";
  const date = input.issueDateLabel.trim() || "ยังไม่เลือกวันที่";
  return `${customer} · ${date}`;
}

export function creditNoteLinesSummary(itemCount: number): string {
  return itemCount > 0 ? `${itemCount} รายการ` : "ยังไม่มีรายการ";
}

export function creditNoteSummaryStepSummary(itemCount: number, totalLabel: string): string {
  if (itemCount <= 0) return "ยังไม่มีรายการ";
  return `${itemCount} รายการ · ${totalLabel}`;
}
