import type { ReactNode } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { Button } from "../ui/Button";

export interface FormWizardFooterAction {
  label: string;
  onClick: () => void;
  loading?: boolean;
  disabled?: boolean;
}

/**
 * Single sticky action area for the document accordion wizards. Back/Next on
 * the earlier steps; the final step carries the form's save action(s). Mirrors
 * the delivery-note wizard footer and never leaves a dead gap below it.
 */
export function FormWizardFooter({
  step,
  totalSteps,
  onBack,
  onNext,
  nextDisabled = false,
  finalPrimary,
  finalSecondary,
  context,
  totalLabel,
  total,
  saving = false,
}: {
  step: number;
  totalSteps: number;
  onBack?: () => void;
  onNext?: () => void;
  nextDisabled?: boolean;
  finalPrimary?: FormWizardFooterAction | null;
  finalSecondary?: FormWizardFooterAction | null;
  /** Quiet context line (customer · items/date) shown beside the actions. */
  context?: ReactNode;
  totalLabel?: string;
  total?: number;
  saving?: boolean;
}) {
  const canBack = step > 1 && onBack != null;
  return (
    <div className="sticky-action z-10 mt-4 rounded-card border border-card-border bg-page-bg/95 p-3 backdrop-blur">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 sm:flex-1">
          {context ? (
            <div className="truncate text-label leading-5 text-ink-500">{context}</div>
          ) : null}
          {typeof total === "number" && totalLabel ? (
            <div className="mt-0.5 text-title font-semibold tabular-nums text-ink-900">
              {totalLabel} ฿
              {total.toLocaleString("th-TH", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}
            </div>
          ) : null}
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:shrink-0">
          {canBack ? (
            <Button
              variant="secondary"
              className="min-w-0 flex-1 sm:flex-none"
              onClick={onBack}
              disabled={saving}
            >
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              ย้อนกลับ
            </Button>
          ) : null}
          {step < totalSteps ? (
            <Button
              className="min-w-0 flex-1 sm:flex-none"
              onClick={onNext}
              disabled={nextDisabled || saving}
            >
              ถัดไป
              <ArrowRight className="ml-1.5 h-4 w-4" />
            </Button>
          ) : (
            <>
              {finalSecondary ? (
                <Button
                  variant="secondary"
                  className="min-w-0 flex-1 sm:flex-none"
                  onClick={finalSecondary.onClick}
                  loading={finalSecondary.loading}
                  disabled={finalSecondary.disabled || saving}
                >
                  {finalSecondary.label}
                </Button>
              ) : null}
              {finalPrimary ? (
                <Button
                  className="min-w-0 flex-1 sm:flex-none"
                  onClick={finalPrimary.onClick}
                  loading={finalPrimary.loading}
                  disabled={finalPrimary.disabled || saving}
                >
                  {finalPrimary.label}
                </Button>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
