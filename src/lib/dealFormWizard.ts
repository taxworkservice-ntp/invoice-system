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
import { isValidIsoDate } from "./dnWizard";

/**
 * Pure metadata, summaries and step validation for the deal form's
 * five-step accordion wizard — quotation, invoice and utility bill.
 *
 * No React and no Supabase imports — unit-testable on its own.
 */

export type DealFormWizardKind = "quotation" | "invoice" | "utility_bill";
export type DealFormWizardStep = 1 | 2 | 3 | 4 | 5;

export const DEAL_FORM_WIZARD_TOTAL_STEPS = 5;

export const DEAL_FORM_WIZARD_STEPS: readonly FormWizardStepMeta<DealFormWizardStep>[] = [
  { step: 1, key: "customer", name: "ลูกค้า" },
  { step: 2, key: "date", name: "วันที่ออกเอกสาร" },
  { step: 3, key: "lines", name: "รายการ" },
  { step: 4, key: "additional", name: "รายละเอียดเพิ่มเติม" },
  { step: 5, key: "review", name: "ตรวจสอบและบันทึก" },
] as const;

/** The utility bill keeps its existing step-2 name: the bill round. */
export const UTILITY_BILL_FORM_WIZARD_STEPS: readonly FormWizardStepMeta<DealFormWizardStep>[] = [
  { step: 1, key: "customer", name: "ลูกค้า" },
  { step: 2, key: "date", name: "รอบบิล" },
  { step: 3, key: "lines", name: "รายการ" },
  { step: 4, key: "additional", name: "รายละเอียดเพิ่มเติม" },
  { step: 5, key: "review", name: "ตรวจสอบและบันทึก" },
] as const;

export function dealFormWizardSteps(
  kind: DealFormWizardKind,
): readonly FormWizardStepMeta<DealFormWizardStep>[] {
  return kind === "utility_bill" ? UTILITY_BILL_FORM_WIZARD_STEPS : DEAL_FORM_WIZARD_STEPS;
}

export function dealFormWizardStepMeta(
  step: DealFormWizardStep,
  kind: DealFormWizardKind = "quotation",
): FormWizardStepMeta<DealFormWizardStep> {
  return dealFormWizardSteps(kind)[step - 1];
}

export function dealFormWizardStepName(
  step: DealFormWizardStep,
  kind: DealFormWizardKind = "quotation",
): string {
  return dealFormWizardStepMeta(step, kind).name;
}

export function dealFormWizardStepLabel(
  step: DealFormWizardStep,
  kind: DealFormWizardKind = "quotation",
): string {
  return formWizardStepLabel(
    step,
    DEAL_FORM_WIZARD_TOTAL_STEPS,
    dealFormWizardStepName(step, kind),
  );
}

export function adjacentDealFormWizardStep(
  step: DealFormWizardStep,
  direction: FormWizardDirection,
): DealFormWizardStep {
  return adjacentFormWizardStep(step, DEAL_FORM_WIZARD_TOTAL_STEPS, direction);
}

export function dealFormWizardProgressLabel(kind: DealFormWizardKind): string {
  if (kind === "utility_bill") return "ขั้นตอนออกบิลประจำรอบ";
  if (kind === "invoice") return "ขั้นตอนใบแจ้งหนี้";
  return "ขั้นตอนใบเสนอราคา";
}

export type DealFormWizardIssueCode =
  | "customer"
  | "issue-date"
  | "utility-service"
  | "utility-period"
  | "utility-period-order"
  | "utility-reading"
  | "utility-rate"
  | "no-items";

export const DEAL_FORM_WIZARD_ERRORS = {
  customer: "กรุณาเลือกลูกค้า",
  issueDate: "กรุณาเลือกวันที่ออกเอกสาร",
  utilityService: "กรุณาระบุชื่อค่าบริการ",
  utilityPeriod: "กรุณาระบุรอบบิล",
  utilityPeriodOrder: "วันสิ้นสุดรอบบิลต้องมาหลังวันเริ่มต้น",
  utilityReading: "เลขปัจจุบันต้องมากกว่าเลขก่อนหน้า",
  utilityRate: "กรุณาระบุราคา/หน่วย",
  noItems: "กรุณาเพิ่มอย่างน้อย 1 รายการ",
} as const;

export interface DealFormWizardValidationInput {
  customerId?: string | null;
  issueDate: string;
  /** Lines with a non-empty name — the same gate the save handler uses. */
  namedItemCount: number;
  isUtilityBill?: boolean;
  utilityServiceName?: string;
  utilityPeriodStart?: string;
  utilityPeriodEnd?: string;
  utilityPreviousReading?: number;
  utilityCurrentReading?: number;
  utilityRate?: number;
}

export function validateDealFormWizardStep(
  step: DealFormWizardStep,
  input: DealFormWizardValidationInput,
): FormWizardValidationResult<DealFormWizardIssueCode> {
  switch (step) {
    case 1: {
      if (!String(input.customerId || "").trim()) {
        return formWizardFailure("customer", DEAL_FORM_WIZARD_ERRORS.customer);
      }
      return FORM_WIZARD_OK;
    }
    case 2: {
      if (!input.issueDate || !isValidIsoDate(input.issueDate)) {
        return formWizardFailure("issue-date", DEAL_FORM_WIZARD_ERRORS.issueDate);
      }
      if (input.isUtilityBill) {
        if (!String(input.utilityServiceName || "").trim()) {
          return formWizardFailure("utility-service", DEAL_FORM_WIZARD_ERRORS.utilityService);
        }
        if (!input.utilityPeriodStart || !input.utilityPeriodEnd) {
          return formWizardFailure("utility-period", DEAL_FORM_WIZARD_ERRORS.utilityPeriod);
        }
        if (input.utilityPeriodEnd < input.utilityPeriodStart) {
          return formWizardFailure(
            "utility-period-order",
            DEAL_FORM_WIZARD_ERRORS.utilityPeriodOrder,
          );
        }
        if ((input.utilityCurrentReading ?? 0) <= (input.utilityPreviousReading ?? 0)) {
          return formWizardFailure("utility-reading", DEAL_FORM_WIZARD_ERRORS.utilityReading);
        }
        if ((input.utilityRate ?? 0) <= 0) {
          return formWizardFailure("utility-rate", DEAL_FORM_WIZARD_ERRORS.utilityRate);
        }
      }
      return FORM_WIZARD_OK;
    }
    case 3: {
      if (input.namedItemCount <= 0) {
        return formWizardFailure("no-items", DEAL_FORM_WIZARD_ERRORS.noItems);
      }
      return FORM_WIZARD_OK;
    }
    case 4:
    case 5:
      return FORM_WIZARD_OK;
  }
}

export function navigateDealFormWizardStep(
  current: DealFormWizardStep,
  target: DealFormWizardStep,
  input: DealFormWizardValidationInput,
): FormWizardNavigationResult<DealFormWizardStep, DealFormWizardIssueCode> {
  return navigateFormWizardStep({
    current,
    target,
    validateStep: (step) => validateDealFormWizardStep(step, input),
  });
}

/** One-line collapsed summaries for the five step cards. */
export function dealCustomerStepSummary(input: { customerName?: string | null }): string {
  return input.customerName?.trim() || "ยังไม่ได้เลือกลูกค้า";
}

/**
 * Formats a raw editable ISO date for display only when it is a real calendar
 * date. Invalid custom typing (e.g. `2026-99-99`) stays as the raw string so
 * rendering never calls the date formatter on an Invalid Date.
 */
export function dealDateDisplayLabel(
  value: string,
  formatValid: (isoDate: string) => string,
  fallback = "",
): string {
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  if (!isValidIsoDate(trimmed)) return trimmed;
  try {
    return formatValid(trimmed);
  } catch {
    return trimmed;
  }
}

export function dealUtilityPeriodLabel(input: {
  periodStartLabel?: string;
  periodEndLabel?: string;
}): string {
  const start = input.periodStartLabel?.trim() || "";
  const end = input.periodEndLabel?.trim() || "";
  if (start && end) return `${start}–${end}`;
  return start || end || "ยังไม่ระบุรอบบิล";
}

export function dealDateStepSummary(input: {
  issueDateLabel: string;
  isUtilityBill?: boolean;
  periodStartLabel?: string;
  periodEndLabel?: string;
}): string {
  const date = input.issueDateLabel.trim() || "ยังไม่ระบุวันที่";
  if (!input.isUtilityBill) return date;
  return `${date} · รอบบิล ${dealUtilityPeriodLabel(input)}`;
}

export function dealLinesStepSummary(itemCount: number, formattedTotal: string): string {
  if (itemCount <= 0) return "ยังไม่มีรายการ";
  return `${itemCount} รายการ · ยอดรวม ฿${formattedTotal}`;
}

export function dealAdditionalStepSummary(input: {
  vatRate: string | number;
  whtLabel?: string | null;
  note?: string | null;
}): string {
  const wht = input.whtLabel?.trim() || "-";
  const note = input.note?.trim() ? "มีหมายเหตุ" : "ไม่มีหมายเหตุ";
  return `VAT ${input.vatRate}% · หัก ณ ที่จ่าย ${wht} · ${note}`;
}

export function dealReviewStepSummary(input: {
  customerName?: string | null;
  itemCount: number;
  formattedNet: string;
}): string {
  const customer = input.customerName?.trim() || "ยังไม่ได้เลือกลูกค้า";
  return `${customer} · ${input.itemCount} รายการ · ยอดสุทธิ ฿${input.formattedNet}`;
}
