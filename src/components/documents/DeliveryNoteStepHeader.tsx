import {
  DN_WIZARD_STEPS,
  DN_WIZARD_TOTAL_STEPS,
  dnWizardStepName,
  dnWizardStepLabel,
  type DnWizardStep,
} from "../../lib/dnWizard";

/**
 * Compact top step header for both delivery-note entry points: the one
 * guidance element above the active step, with simple progress bars.
 */
export function DeliveryNoteStepHeader({
  title,
  step,
  className = "",
}: {
  /** ออกใบส่งของ / แก้ไขร่างใบส่งของ */
  title: string;
  step: DnWizardStep;
  className?: string;
}) {
  return (
    <header
      className={`rounded-card border border-card-border bg-white px-4 py-3 ${className}`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h1 className="text-subtitle font-semibold text-ink-900">{title}</h1>
        <p className="text-label font-medium text-ink-500">{dnWizardStepLabel(step)}</p>
      </div>
      <div
        role="progressbar"
        aria-label="ขั้นตอนใบส่งของ"
        aria-valuemin={1}
        aria-valuemax={DN_WIZARD_TOTAL_STEPS}
        aria-valuenow={step}
        aria-valuetext={dnWizardStepName(step)}
        className="mt-3 flex items-center gap-1.5"
      >
        {DN_WIZARD_STEPS.map((item) => {
          const current = item.step === step;
          const done = item.step < step;
          return (
            <span
              key={item.step}
              title={item.name}
              className={`h-1.5 flex-1 rounded-full transition-colors ${
                current ? "bg-primary" : done ? "bg-primary/45" : "bg-line-soft"
              }`}
            />
          );
        })}
      </div>
    </header>
  );
}
