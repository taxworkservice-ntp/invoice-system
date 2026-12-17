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
 * Pure metadata, summaries and step validation for the billing-note form's
 * three-step accordion wizard. No React/Supabase imports.
 */

export type BillingNoteWizardStep = 1 | 2 | 3;

export const BILLING_NOTE_WIZARD_TOTAL_STEPS = 3;

export const BILLING_NOTE_WIZARD_STEPS: readonly FormWizardStepMeta<BillingNoteWizardStep>[] = [
  { step: 1, key: "customer", name: "ลูกค้าและวันที่" },
  { step: 2, key: "invoices", name: "ใบแจ้งหนี้" },
  { step: 3, key: "summary", name: "สรุปและบันทึก" },
] as const;

export function billingNoteWizardStepMeta(
  step: BillingNoteWizardStep,
): FormWizardStepMeta<BillingNoteWizardStep> {
  return BILLING_NOTE_WIZARD_STEPS[step - 1];
}

export function billingNoteWizardStepName(step: BillingNoteWizardStep): string {
  return billingNoteWizardStepMeta(step).name;
}

export function billingNoteWizardStepLabel(step: BillingNoteWizardStep): string {
  return formWizardStepLabel(
    step,
    BILLING_NOTE_WIZARD_TOTAL_STEPS,
    billingNoteWizardStepName(step),
  );
}

export function adjacentBillingNoteWizardStep(
  step: BillingNoteWizardStep,
  direction: FormWizardDirection,
): BillingNoteWizardStep {
  return adjacentFormWizardStep(step, BILLING_NOTE_WIZARD_TOTAL_STEPS, direction);
}

export type BillingNoteWizardIssueCode =
  "customer" | "issue-date" | "due-date" | "due-before-issue" | "no-invoices";

export const BILLING_NOTE_WIZARD_ERRORS = {
  customer: "กรุณาเลือกลูกค้า",
  issueDate: "กรุณาระบุวันที่ออกใบวางบิล",
  dueDate: "กรุณาระบุวันครบกำหนด",
  dueDateBeforeIssue: "วันครบกำหนดต้องไม่ก่อนวันที่ออกใบวางบิล",
  invoices: "กรุณาเลือกอย่างน้อย 1 ใบแจ้งหนี้",
} as const;

export interface BillingNoteWizardValidationInput {
  customerId?: string | null;
  issueDate: string;
  dueDate: string;
  selectedInvoiceCount: number;
}

export function validateBillingNoteWizardStep(
  step: BillingNoteWizardStep,
  input: BillingNoteWizardValidationInput,
): FormWizardValidationResult<BillingNoteWizardIssueCode> {
  switch (step) {
    case 1: {
      if (!String(input.customerId || "").trim()) {
        return formWizardFailure("customer", BILLING_NOTE_WIZARD_ERRORS.customer);
      }
      if (!input.issueDate) {
        return formWizardFailure("issue-date", BILLING_NOTE_WIZARD_ERRORS.issueDate);
      }
      if (!input.dueDate) {
        return formWizardFailure("due-date", BILLING_NOTE_WIZARD_ERRORS.dueDate);
      }
      if (input.dueDate < input.issueDate) {
        return formWizardFailure("due-before-issue", BILLING_NOTE_WIZARD_ERRORS.dueDateBeforeIssue);
      }
      return FORM_WIZARD_OK;
    }
    case 2: {
      if (input.selectedInvoiceCount <= 0) {
        return formWizardFailure("no-invoices", BILLING_NOTE_WIZARD_ERRORS.invoices);
      }
      return FORM_WIZARD_OK;
    }
    case 3:
      return FORM_WIZARD_OK;
  }
}

export function navigateBillingNoteWizardStep(
  current: BillingNoteWizardStep,
  target: BillingNoteWizardStep,
  input: BillingNoteWizardValidationInput,
): FormWizardNavigationResult<BillingNoteWizardStep, BillingNoteWizardIssueCode> {
  return navigateFormWizardStep({
    current,
    target,
    validateStep: (step) => validateBillingNoteWizardStep(step, input),
  });
}

/** One-line collapsed summaries for the three step cards. */
export function billingNoteStep1Summary(input: {
  customerName?: string | null;
  issueDateLabel: string;
}): string {
  const customer = input.customerName?.trim() || "ยังไม่ได้เลือกลูกค้า";
  const date = input.issueDateLabel.trim() || "ยังไม่ระบุวันที่";
  return `${customer} · ${date}`;
}

export function billingNoteInvoicesSummary(selectedCount: number): string {
  return selectedCount > 0 ? `${selectedCount} ใบแจ้งหนี้` : "ยังไม่ได้เลือกใบแจ้งหนี้";
}

export function billingNoteSummaryStepSummary(
  selectedCount: number,
  formattedNetPayable: string,
): string {
  if (selectedCount <= 0) return "ยังไม่ได้เลือกใบแจ้งหนี้";
  return `${selectedCount} ใบแจ้งหนี้ · ยอดโอนสุทธิ ฿${formattedNetPayable}`;
}
