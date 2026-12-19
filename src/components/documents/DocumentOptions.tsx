import type { ReactNode } from "react";
import { Check, Eye, EyeOff, PenLine } from "lucide-react";
import { Card } from "../ui/Card";
import type { StepStatus } from "./FormStep";

/**
 * Consolidated document-output options section.
 * One card, stacked toggle rows — the single predictable place for
 * "options that affect this document" (print layout, line presentation, etc.).
 */
export function DocumentOptionsCard({
  number,
  title = "ตัวเลือกเอกสาร",
  description = "ตัวเลือกเหล่านี้มีผลต่อเอกสาร PDF เท่านั้น",
  children,
  id,
  status,
  active,
}: {
  /** When set, renders as a numbered form step instead of a plain card. */
  number?: number;
  title?: string;
  description?: string;
  children: ReactNode;
  /** Anchor id for guided-save scrolling. */
  id?: string;
  /** Live completion state — pill only, never disables the section. */
  status?: StepStatus;
  /** The step the guide currently points at — solid number badge. */
  active?: boolean;
}) {
  return (
    <Card id={id} tone={status === "done" ? "success" : undefined}>
      <div className="mb-1 flex items-center gap-2.5">
        {typeof number === "number" ? (
          <span
            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-label font-semibold leading-none ${
              status === "done"
                ? "border border-success-border bg-paid-bg text-paid-text"
                : status === "waiting"
                  ? "border border-dashed border-line-strong bg-white text-paid-text"
                  : active
                    ? "bg-primary text-white"
                    : "bg-primary/10 text-primary"
            }`}
          >
            {status === "done" || status === "waiting" ? <Check className="h-3.5 w-3.5" /> : number}
          </span>
        ) : null}
        <h3
          className={`text-body ${status === "done" || active ? "font-semibold" : "font-medium"} text-ink-900`}
        >
          {title}
        </h3>
        {status === "done" ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-paid-bg px-2 py-0.5 text-label font-medium text-paid-text">
            <Check className="h-3 w-3" />
            ครบแล้ว
          </span>
        ) : status === "waiting" ? (
          <span className="rounded-full bg-ink-50 px-2 py-0.5 text-label font-medium text-ink-500">
            รอขั้นตอนก่อนหน้า
          </span>
        ) : status === "todo" ? (
          <span className="rounded-full bg-pending-bg px-2 py-0.5 text-label font-medium text-pending-text">
            ยังไม่ครบ
          </span>
        ) : null}
      </div>
      {description ? <p className="mb-3 text-label text-ink-400">{description}</p> : null}
      <div className="divide-y divide-card-border">{children}</div>
    </Card>
  );
}

export function DocumentOptionRow({
  label,
  badge,
  description,
  checked,
  onChange,
  disabled = false,
}: {
  label: string;
  badge?: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label
      className={`flex items-start gap-3 py-3 first:pt-0 last:pb-0 ${disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}
    >
      <div className="relative inline-flex shrink-0 items-center pt-0.5">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          disabled={disabled}
          className="sr-only"
        />
        <span
          className={`relative inline-flex h-5 w-9 rounded-full transition-colors ${checked ? "bg-primary" : "bg-line"}`}
        >
          <span
            className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white transition-transform ${checked ? "translate-x-4" : ""}`}
          />
        </span>
      </div>
      <div className="min-w-0 flex-1">
        <span className="text-body font-medium text-ink-800">{label}</span>
        {badge ? <span className="ml-2 text-label text-ink-400">{badge}</span> : null}
        {description ? (
          <p className="mt-0.5 text-label leading-5 text-ink-500">{description}</p>
        ) : null}
      </div>
    </label>
  );
}

/**
 * Required single-choice row (e.g. the delivery-note amount-display mode).
 * Renders as a neutral segmented control — never hides or disables an option,
 * so every choice stays visible.
 */
export function DocumentOptionSegmented<T extends string>({
  label,
  required = false,
  value,
  options,
  description,
  error,
  onChange,
}: {
  label: string;
  required?: boolean;
  value: T | null;
  options: Array<{ value: T; label: string }>;
  description?: string;
  error?: string;
  onChange: (value: T) => void;
}) {
  return (
    <div className="py-3 first:pt-0 last:pb-0">
      <div className="text-body font-medium text-ink-800">
        {label}
        {required ? <span className="ml-0.5 text-danger">*</span> : null}
      </div>
      <div className="mt-2 inline-flex flex-wrap items-center rounded-control border border-line bg-ink-50 p-0.5">
        {options.map((option) => {
          const active = value === option.value;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(option.value)}
              className={`rounded-[6px] px-2.5 py-1 text-label font-medium transition-colors ${
                active
                  ? "border border-line-strong bg-white text-ink-900"
                  : "border border-transparent text-ink-500 hover:text-ink-700"
              }`}
            >
              {option.label}
            </button>
          );
        })}
      </div>
      {description ? (
        <p className="mt-1.5 text-label leading-5 text-ink-500">{description}</p>
      ) : null}
      {error ? <p className="mt-1 text-label text-danger-text">{error}</p> : null}
    </div>
  );
}

/** Delivery-note print mode — how much money the PDF shows. */
export type DnAmountDisplay = "full" | "hidden" | "blank";

const DN_AMOUNT_STORAGE_PREFIX = "invoice-system.dn-amount-last:";

/** Last amount mode explicitly chosen for a customer — a hint, never a default. */
export function readLastDnAmount(customerId: string | null | undefined): DnAmountDisplay | null {
  if (typeof window === "undefined" || !customerId) return null;
  try {
    const raw = window.localStorage.getItem(DN_AMOUNT_STORAGE_PREFIX + customerId);
    return raw === "full" || raw === "hidden" || raw === "blank" ? raw : null;
  } catch {
    return null;
  }
}

/** Remember an explicit amount-mode choice per customer (overwrites on each pick). */
export function writeLastDnAmount(
  customerId: string | null | undefined,
  value: DnAmountDisplay,
): void {
  if (typeof window === "undefined" || !customerId) return;
  try {
    window.localStorage.setItem(DN_AMOUNT_STORAGE_PREFIX + customerId, value);
  } catch {
    // Storage unavailable (private mode) — the hint is best-effort only.
  }
}

type DnAmountDisplayCopy = {
  title: string;
  description: string;
};

/**
 * Single source of truth for the delivery-note amount-display labels.
 * The PDF/template logic is untouched — this only describes it.
 */
export const DN_AMOUNT_DISPLAY_COPY: Record<DnAmountDisplay, DnAmountDisplayCopy> = {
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
};

/** Shown once under the mode list — the same reassurance for every option. */
export const DN_AMOUNT_REASSURANCE =
  "ใช้กับ PDF เท่านั้น — ตัวเลขในระบบยังอยู่ครบสำหรับออกบิลต่อ";

/** Validation copy — shown only after a save/next attempt with no choice. */
export const DN_AMOUNT_REQUIRED_ERROR = "กรุณาเลือกรูปแบบใบส่งของก่อนบันทึก";

/** Quiet per-customer hint on the option chosen last time (never preselects). */
export const DN_AMOUNT_LAST_HINT = "ครั้งก่อนกับลูกค้านี้";

/** Quiet lock explanation when tomorrow's delivery forces the blank mode. */
export const DN_AMOUNT_TOMORROW_LOCK_NOTE =
  'วันที่ส่งของเป็นพรุ่งนี้ — ล็อกเป็น "เว้นช่องให้เขียนด้วยมือ"';

const DN_AMOUNT_DISPLAY_ORDER: DnAmountDisplay[] = ["full", "hidden", "blank"];

function DnAmountDisplayIcon({ value }: { value: DnAmountDisplay }) {
  const className = "h-4 w-4 shrink-0";
  if (value === "full") return <Eye className={className} />;
  if (value === "hidden") return <EyeOff className={className} />;
  return <PenLine className={className} />;
}

/**
 * Required single-choice radio list for the delivery-note amount-display
 * mode. Compact rows — every option stays visible with its consequence and
 * the reassurance appears once below the list. Real radios in a fieldset —
 * keyboard and screen-reader correct.
 */
export function DnAmountDisplayPicker({
  value,
  onChange,
  showError = false,
  name = "dn-amount-display",
  hintValue = null,
  lockedTo = null,
  lockNote,
}: {
  value: DnAmountDisplay | null;
  onChange: (value: DnAmountDisplay) => void;
  /** True once a save/next was attempted with nothing chosen — shows the error. */
  showError?: boolean;
  name?: string;
  /** Last mode explicitly chosen for this customer — shown as a quiet hint, never preselected. */
  hintValue?: DnAmountDisplay | null;
  /** Force this option selected and disable every radio (e.g. tomorrow's delivery). */
  lockedTo?: DnAmountDisplay | null;
  /** Quiet explanation shown under the list while locked. */
  lockNote?: string;
}) {
  const locked = lockedTo != null;
  const selected = locked ? lockedTo : value;
  const missing = selected == null;
  return (
    <div>
      <fieldset aria-disabled={locked || undefined}>
        <legend className="sr-only">รูปแบบการแสดงราคาใน PDF</legend>
        <div className="space-y-2">
          {DN_AMOUNT_DISPLAY_ORDER.map((optionValue) => {
            const copy = DN_AMOUNT_DISPLAY_COPY[optionValue];
            const active = selected === optionValue;
            const showHint = !locked && !active && hintValue === optionValue;
            return (
              <label
                key={optionValue}
                className={`flex items-center gap-3 rounded-control border px-3 py-2.5 transition-colors ${
                  locked ? "cursor-not-allowed" : "cursor-pointer"
                } ${
                  active
                    ? "border-primary bg-primary-soft/40"
                    : locked
                      ? "border-card-border bg-white opacity-60"
                      : "border-card-border bg-white hover:border-line-strong"
                }`}
              >
                <input
                  type="radio"
                  name={name}
                  checked={active}
                  disabled={locked}
                  onChange={() => {
                    if (locked) return;
                    onChange(optionValue);
                  }}
                  className="h-4 w-4 shrink-0 accent-primary disabled:cursor-not-allowed"
                />
                <span className={active ? "text-primary-deep" : "text-ink-400"}>
                  <DnAmountDisplayIcon value={optionValue} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="text-body font-medium text-ink-900">{copy.title}</span>
                    {showHint ? (
                      <span className="text-label font-normal text-ink-400">
                        {DN_AMOUNT_LAST_HINT}
                      </span>
                    ) : null}
                  </span>
                  <span className="mt-0.5 block text-label leading-5 text-ink-500">
                    {copy.description}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      {locked && lockNote ? (
        <p className="mt-2 text-label leading-5 text-ink-600">{lockNote}</p>
      ) : null}
      {missing && showError ? (
        <p
          className="mt-2 text-label font-medium leading-5 text-danger-text"
          role="alert"
        >
          {DN_AMOUNT_REQUIRED_ERROR}
        </p>
      ) : null}
      <p className="mt-2 text-label leading-5 text-ink-400">{DN_AMOUNT_REASSURANCE}</p>
    </div>
  );
}
