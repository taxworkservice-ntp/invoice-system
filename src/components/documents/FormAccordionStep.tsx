import { useId, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import { formAccordionStepAccessibleName } from "../../lib/formWizard";

export interface FormAccordionStepProps {
  step: number;
  /** Visible step title. */
  title: string;
  /** One-line collapsed summary (customer · date, item count, total). */
  summary?: ReactNode;
  active: boolean;
  /** Quiet completion mark shown only while collapsed. */
  done?: boolean;
  onOpen: () => void;
  /** Anchor id used for scroll/focus when the step changes. */
  id: string;
  children?: ReactNode;
}

/**
 * One stacked step card in a document form's three-step accordion. Only the
 * active step is expanded; every other step stays a compact summary row.
 */
export function FormAccordionStep({
  step,
  title,
  summary,
  active,
  done = false,
  onOpen,
  id,
  children,
}: FormAccordionStepProps) {
  const bodyId = useId();
  const summaryText =
    typeof summary === "string" || typeof summary === "number" ? String(summary) : "";
  return (
    <section
      id={id}
      tabIndex={-1}
      className={`scroll-mt-4 rounded-card border-[0.5px] bg-white transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 ${
        active ? "border-primary-border" : "border-card-border"
      }`}
    >
      <button
        type="button"
        onClick={onOpen}
        aria-expanded={active}
        aria-controls={bodyId}
        aria-label={formAccordionStepAccessibleName({
          step,
          title,
          summary: summaryText,
          active,
          done,
        })}
        className={`flex min-h-11 w-full items-center gap-3 px-4 py-3 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 ${
          active ? "rounded-t-card bg-white" : "rounded-card hover:bg-paper-soft/60"
        }`}
      >
        <span
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-label font-semibold leading-none ${
            active
              ? "border-primary-border bg-primary-soft text-primary-deep"
              : done
                ? "border-success-border bg-paid-bg text-paid-text"
                : "border-card-border bg-paper-soft text-ink-500"
          }`}
        >
          {done && !active ? <Check className="h-3.5 w-3.5" /> : step}
        </span>
        <span className="min-w-0 flex-1">
          <span
            className={`block text-body ${
              active ? "font-semibold text-ink-900" : "font-medium text-ink-800"
            }`}
          >
            {title}
          </span>
          {!active && summary ? (
            <span className="mt-0.5 block truncate text-label text-ink-500">{summary}</span>
          ) : null}
        </span>
        {!active && done ? (
          <span className="shrink-0 text-label font-medium text-primary-deep">แก้ไข</span>
        ) : null}
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-ink-400 transition-transform ${
            active ? "rotate-180" : ""
          }`}
        />
      </button>
      {active ? (
        <div
          id={bodyId}
          role="region"
          aria-label={title}
          className="border-t border-line-faint p-4"
        >
          {children}
        </div>
      ) : (
        <div id={bodyId} hidden />
      )}
    </section>
  );
}
