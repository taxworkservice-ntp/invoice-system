import type { ReactNode } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { Button } from "../ui/Button";
import type { DnWizardStep } from "../../lib/dnWizard";

export interface DeliveryNoteWizardFooterAction {
  label: string;
  onClick: () => void;
  loading?: boolean;
  disabled?: boolean;
}

/**
 * Single sticky action area for the delivery-note wizard. Back/Next on
 * steps 1–3; the final step carries the one primary save action instead of
 * duplicating it in a separate review bar.
 */
export function DeliveryNoteWizardFooter({
  step,
  onBack,
  onNext,
  nextDisabled = false,
  finalAction,
  context,
  saving = false,
}: {
  step: DnWizardStep;
  onBack?: () => void;
  onNext?: () => void;
  nextDisabled?: boolean;
  finalAction?: DeliveryNoteWizardFooterAction;
  /** Quiet context line (customer · items) shown beside the actions. */
  context?: ReactNode;
  saving?: boolean;
}) {
  const canBack = step > 1 && onBack != null;
  return (
    <div className="sticky-action z-10 mt-4 rounded-card border border-card-border bg-page-bg/95 p-3 backdrop-blur">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 text-label leading-5 text-ink-500 sm:flex-1">{context}</div>
        <div className="flex w-full items-center gap-2 sm:w-auto sm:shrink-0">
          {canBack ? (
            <Button
              variant="secondary"
              className="flex-1 sm:flex-none"
              onClick={onBack}
              disabled={saving}
            >
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              ย้อนกลับ
            </Button>
          ) : null}
          {step < 4 ? (
            <Button
              className="flex-1 sm:flex-none"
              onClick={onNext}
              disabled={nextDisabled || saving}
            >
              ถัดไป
              <ArrowRight className="ml-1.5 h-4 w-4" />
            </Button>
          ) : finalAction ? (
            <Button
              className="min-w-0 flex-1 sm:flex-none"
              onClick={finalAction.onClick}
              loading={finalAction.loading}
              disabled={finalAction.disabled || saving}
            >
              {finalAction.label}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
