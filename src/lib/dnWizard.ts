/**
 * Pure metadata, date presets and step validation for the delivery-note
 * wizard shared by both entry points:
 *   - form A: DeliveryNoteFromQuotationForm (from a quotation)
 *   - form B: /deals/new?type=delivery_note (standalone)
 *
 * No React and no Supabase imports — unit-testable on its own.
 */

export type DnWizardStep = 1 | 2 | 3 | 4;
export type DnWizardDirection = "back" | "next";

export const DN_WIZARD_TOTAL_STEPS = 4;

export interface DnWizardStepMeta {
  step: DnWizardStep;
  key: "who-when" | "items" | "print" | "review";
  /** Visible step name in the top header (`ขั้นที่ X จาก 4 · <name>`). */
  name: string;
}

export const DN_WIZARD_STEPS: readonly DnWizardStepMeta[] = [
  { step: 1, key: "who-when", name: "ลูกค้าและวันที่ส่ง" },
  { step: 2, key: "items", name: "รายการส่งของ" },
  { step: 3, key: "print", name: "การพิมพ์ใบส่งของ" },
  { step: 4, key: "review", name: "ตรวจสอบและบันทึก" },
] as const;

export function dnWizardStepMeta(step: DnWizardStep): DnWizardStepMeta {
  return DN_WIZARD_STEPS[step - 1];
}

export function dnWizardStepName(step: DnWizardStep): string {
  return dnWizardStepMeta(step).name;
}

/** Top step header caption. */
export function dnWizardStepLabel(step: DnWizardStep): string {
  return `ขั้นที่ ${step} จาก ${DN_WIZARD_TOTAL_STEPS} · ${dnWizardStepName(step)}`;
}

/** Clamped back/next move — never leaves the 1..4 range. */
export function adjacentDnWizardStep(
  step: DnWizardStep,
  direction: DnWizardDirection,
): DnWizardStep {
  const raw = direction === "next" ? step + 1 : step - 1;
  const clamped = Math.min(DN_WIZARD_TOTAL_STEPS, Math.max(1, raw));
  return clamped as DnWizardStep;
}

/** ISO `yyyy-mm-dd` shifted by whole days (UTC-safe for date-only strings). */
export function addDaysIso(iso: string, days: number): string {
  const parsed = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return "";
  parsed.setDate(parsed.getDate() + days);
  const y = parsed.getFullYear();
  const m = String(parsed.getMonth() + 1).padStart(2, "0");
  const d = String(parsed.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** True when `value` is a real calendar date in ISO `yyyy-mm-dd` form. */
export function isValidIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ""));
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

export type DeliveryDateMode = "today" | "tomorrow" | "custom";

/**
 * True when the chosen delivery date is the day after `todayIso`
 * (the form's business "today"). Date-value based, so it also covers a
 * typed custom date equal to tomorrow and hydrated drafts.
 */
export function isTomorrowDeliveryDate(issueDate: string, todayIso: string): boolean {
  if (!issueDate || !todayIso) return false;
  const tomorrow = addDaysIso(todayIso, 1);
  return tomorrow !== "" && issueDate === tomorrow;
}

/**
 * Which preset the current date matches. `null` = no date picked yet.
 * Custom dates include any date other than today/tomorrow; the form keeps
 * the raw date state (no silent default).
 */
export function deliveryDateMode(
  issueDate: string,
  todayIso: string,
): DeliveryDateMode | null {
  if (!issueDate) return null;
  if (issueDate === todayIso) return "today";
  if (issueDate === addDaysIso(todayIso, 1)) return "tomorrow";
  return "custom";
}

export type DnWizardIssueCode =
  | "customer"
  | "date"
  | "no-items"
  | "empty-marker"
  | "empty-section"
  | "price-review"
  | "print-mode";

export interface DnWizardValidationInput {
  /** Form B requires a customer; form A carries it from the quotation. */
  requireCustomer?: boolean;
  customerName?: string | null;
  issueDate: string;
  /** Deliverable item lines (`itemLineCount` form A / named item lines form B). */
  itemCount: number;
  /** Section headers that have been added but left blank. */
  emptyMarkerCount: number;
  /** Named SO headings that have zero item lines under them (blocking). */
  emptySectionNames?: string[];
  /** Per-line prices still awaiting mandatory confirmation (0 off/exempt). */
  pendingPriceReviewCount?: number;
  amountDisplay: "full" | "hidden" | "blank" | null;
}

export type DnWizardValidation =
  | { ok: true; code: null; error: null }
  | { ok: false; code: DnWizardIssueCode; error: string };

const OK: DnWizardValidation = { ok: true, code: null, error: null };

function fail(code: DnWizardIssueCode, error: string): DnWizardValidation {
  return { ok: false, code, error };
}

export const DN_WIZARD_ERRORS = {
  customer: "กรุณาเลือกลูกค้าก่อนสร้างเอกสาร",
  date: "กรุณาเลือกวันที่ส่งของ",
  noItems: "กรุณาเพิ่มรายการสินค้าอย่างน้อย 1 รายการ",
  emptyMarker: "กรุณาระบุเลข SO หรือชื่อหัวข้อให้ครบทุกหัวข้อ",
  emptySection: (name: string) =>
    `หัวข้อ SO "${name}" ยังไม่มีรายการด้านใน — เพิ่มรายการหรือลบหัวข้อนี้ก่อนบันทึก`,
  printMode: "กรุณาเลือกรูปแบบใบส่งของก่อนบันทึก",
  priceReview: (count: number) =>
    `กรุณายืนยันราคาทุกรายการก่อนบันทึก (เหลือ ${count} รายการ)`,
} as const;

/**
 * Validates one wizard step before moving forward (or saving).
 * Each step only inspects its own requirements — the print-mode step is
 * deliberately independent of earlier steps.
 */
export function validateDnWizardStep(
  step: DnWizardStep,
  input: DnWizardValidationInput,
): DnWizardValidation {
  switch (step) {
    case 1: {
      if (input.requireCustomer && !String(input.customerName || "").trim()) {
        return fail("customer", DN_WIZARD_ERRORS.customer);
      }
      if (!input.issueDate || !isValidIsoDate(input.issueDate)) {
        return fail("date", DN_WIZARD_ERRORS.date);
      }
      return OK;
    }
    case 2: {
      if (input.itemCount <= 0) return fail("no-items", DN_WIZARD_ERRORS.noItems);
      if (input.emptyMarkerCount > 0)
        return fail("empty-marker", DN_WIZARD_ERRORS.emptyMarker);
      const emptySectionName = input.emptySectionNames?.find((name) => name.trim() !== "");
      if (emptySectionName)
        return fail("empty-section", DN_WIZARD_ERRORS.emptySection(emptySectionName.trim()));
      const pending = input.pendingPriceReviewCount ?? 0;
      if (pending > 0) return fail("price-review", DN_WIZARD_ERRORS.priceReview(pending));
      return OK;
    }
    case 3: {
      if (input.amountDisplay == null) {
        return fail("print-mode", DN_WIZARD_ERRORS.printMode);
      }
      return OK;
    }
    case 4:
      return OK;
  }
}

export type DnValidationFocusKind = "banner" | "field" | "section" | "editor";

/**
 * Where a blocked validation should move focus/scroll: generic alert banner,
 * the failing step's field/control, the offending section card, or the line
 * editor (price review opens the pending line).
 */
export function getDnValidationFocusKind(code: DnWizardIssueCode): DnValidationFocusKind {
  switch (code) {
    case "empty-section":
      return "section";
    case "price-review":
      return "editor";
    case "date":
    case "print-mode":
      return "field";
    default:
      return "banner";
  }
}

/**
 * Resolves opening an accordion step.
 *
 * Backward/current moves open immediately (the officer can revisit an earlier
 * step at any time). Forward moves validate every earlier step in order; the
 * first failing step becomes the active step and carries its error, so the
 * form can show/scroll it instead of silently refusing the click.
 */
export type DnWizardNavigationResult =
  | { ok: true; step: DnWizardStep; blockedStep: null; code: null; error: null }
  | { ok: false; step: DnWizardStep; blockedStep: DnWizardStep; code: DnWizardIssueCode; error: string };

export function navigateDnWizardStep(
  from: DnWizardStep,
  target: DnWizardStep,
  input: DnWizardValidationInput,
): DnWizardNavigationResult {
  if (target <= from) {
    return { ok: true, step: target, blockedStep: null, code: null, error: null };
  }
  for (let current = 1 as DnWizardStep; current < target; current = (current + 1) as DnWizardStep) {
    const result = validateDnWizardStep(current, input);
    if (!result.ok) {
      return {
        ok: false,
        step: current,
        blockedStep: current,
        code: result.code,
        error: result.error,
      };
    }
  }
  return { ok: true, step: target, blockedStep: null, code: null, error: null };
}

/**
 * True once any previous step is failing — used only by tests/helpers that
 * describe the flow; the print step itself never reads it.
 */
export function isEarlierDnStepIncomplete(
  step: DnWizardStep,
  input: DnWizardValidationInput,
): boolean {
  for (let current = 1 as DnWizardStep; current < step; current = (current + 1) as DnWizardStep) {
    if (!validateDnWizardStep(current, input).ok) return true;
  }
  return false;
}
