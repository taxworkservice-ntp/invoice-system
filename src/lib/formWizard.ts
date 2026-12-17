/**
 * Generic one-page accordion wizard metadata and navigation helpers shared by
 * the document forms that follow the delivery-note wizard pattern.
 *
 * No React and no Supabase imports — unit-testable on its own.
 */

export type FormWizardDirection = "back" | "next";

export interface FormWizardStepMeta<S extends number = number> {
  step: S;
  key: string;
  /** Visible step name in the compact header (`ขั้นที่ X จาก N · <name>`). */
  name: string;
}

/** Compact top header caption: `ขั้นที่ X จาก N · <name>`. */
export function formWizardStepLabel(step: number, total: number, name: string): string {
  return `ขั้นที่ ${step} จาก ${total} · ${name}`;
}

/**
 * Accessible name for an accordion step header button. Keeps the step/title
 * prefix and adds the collapsed summary and edit hint so screen-reader users
 * hear the same context sighted users get from the compact row.
 */
export function formAccordionStepAccessibleName(params: {
  step: number;
  title: string;
  summary?: string | null;
  active?: boolean;
  done?: boolean;
}): string {
  const parts = [`ขั้นตอนที่ ${params.step}: ${params.title}`];
  const summary = params.summary?.trim();
  if (!params.active && summary) parts.push(summary);
  if (!params.active && params.done) parts.push("แก้ไข");
  return parts.join(" · ");
}

/** Clamped back/next move — never leaves the 1..total range. */
export function adjacentFormWizardStep<S extends number>(
  step: S,
  total: number,
  direction: FormWizardDirection,
): S {
  const raw = direction === "next" ? step + 1 : step - 1;
  const clamped = Math.min(total, Math.max(1, raw));
  return clamped as S;
}

export interface FormWizardValidationOk {
  ok: true;
  code: null;
  error: null;
}

export interface FormWizardValidationFailure<C extends string = string> {
  ok: false;
  code: C;
  error: string;
}

export type FormWizardValidationResult<C extends string = string> =
  FormWizardValidationOk | FormWizardValidationFailure<C>;

export const FORM_WIZARD_OK: FormWizardValidationOk = Object.freeze({
  ok: true,
  code: null,
  error: null,
});

export function formWizardFailure<C extends string>(
  code: C,
  error: string,
): FormWizardValidationFailure<C> {
  return { ok: false, code, error };
}

export type FormWizardNavigationResult<S extends number, C extends string = string> =
  | {
      ok: true;
      step: S;
      blockedStep: null;
      code: null;
      error: null;
    }
  | {
      ok: false;
      step: S;
      blockedStep: S;
      code: C;
      error: string;
    };

/**
 * Resolves opening an accordion step.
 *
 * Backward/current moves open immediately (an earlier step stays editable).
 * Forward moves validate every earlier step in order; the first failing step
 * becomes the active step and carries its error so the form can show/focus it.
 */
export function navigateFormWizardStep<S extends number, C extends string>(params: {
  current: S;
  target: S;
  validateStep: (step: S) => FormWizardValidationResult<C>;
}): FormWizardNavigationResult<S, C> {
  const { current, target, validateStep } = params;
  if (target <= current) {
    return { ok: true, step: target, blockedStep: null, code: null, error: null };
  }
  for (let raw = 1; raw < target; raw += 1) {
    const step = raw as S;
    const result = validateStep(step);
    if (!result.ok) {
      return {
        ok: false,
        step,
        blockedStep: step,
        code: result.code,
        error: result.error,
      };
    }
  }
  return { ok: true, step: target, blockedStep: null, code: null, error: null };
}
