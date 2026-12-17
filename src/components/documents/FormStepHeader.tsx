import type { ReactNode } from "react";
import { formWizardStepLabel } from "../../lib/formWizard";

export interface FormStepHeaderStep {
  step: number;
  name: string;
}

/**
 * Compact top step header for the accordion document wizards: title, the
 * `ขั้นที่ X จาก N · <step>` guidance line and simple segmented progress bars —
 * the same shape as the delivery-note header, with an optional meta slot for
 * document status / doc-number controls.
 */
export function FormStepHeader({
  title,
  steps,
  step,
  progressLabel,
  meta,
  className = "",
}: {
  title: string;
  steps: readonly FormStepHeaderStep[];
  step: number;
  /** aria-label for the progress bar, e.g. "ขั้นตอนใบวางบิล". */
  progressLabel: string;
  /** Right-side document meta (status badge, editable doc number). */
  meta?: ReactNode;
  className?: string;
}) {
  const total = steps.length;
  const current = steps.find((item) => item.step === step);
  return (
    <header className={`rounded-card border border-card-border bg-white px-4 py-3 ${className}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="min-w-0">
          <h1 className="text-subtitle font-semibold text-ink-900">{title}</h1>
          {current ? (
            <p className="mt-0.5 text-label font-medium text-ink-500">
              {formWizardStepLabel(step, total, current.name)}
            </p>
          ) : null}
        </div>
        {meta ? <div className="flex flex-wrap items-center gap-2">{meta}</div> : null}
      </div>
      <div
        role="progressbar"
        aria-label={progressLabel}
        aria-valuemin={1}
        aria-valuemax={total}
        aria-valuenow={step}
        aria-valuetext={current?.name}
        className="mt-3 flex items-center gap-1.5"
      >
        {steps.map((item) => {
          const isCurrent = item.step === step;
          const done = item.step < step;
          return (
            <span
              key={item.step}
              title={item.name}
              className={`h-1.5 flex-1 rounded-full transition-colors ${
                isCurrent ? "bg-primary" : done ? "bg-primary/45" : "bg-line-soft"
              }`}
            />
          );
        })}
      </div>
    </header>
  );
}
