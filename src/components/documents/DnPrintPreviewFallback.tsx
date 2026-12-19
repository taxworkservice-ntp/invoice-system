import { Spinner } from "../ui/Spinner";
import { StatusPill } from "../ui/StatusPill";
import {
  DN_PRINT_PREVIEW_CAPTION,
  DN_PRINT_PREVIEW_DRAFT_BADGE,
  DN_PRINT_PREVIEW_HINT,
  DN_PRINT_PREVIEW_TITLE,
} from "../../lib/dnPreviewData";

/**
 * Inline loading placeholder while the lazy DN preview chunk (real print
 * templates) downloads or a copied/converted draft reference resolves. It
 * mirrors the inline preview card so the step-4 layout does not jump.
 */
export function DnPrintPreviewFallback() {
  return (
    <section
      role="status"
      aria-live="polite"
      aria-label="กำลังโหลดตัวอย่างใบส่งของ"
      className="rounded-card border-[0.5px] border-card-border bg-white p-3 md:p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-title font-semibold text-ink-900">{DN_PRINT_PREVIEW_TITLE}</h3>
        <StatusPill label={DN_PRINT_PREVIEW_DRAFT_BADGE} tone="draft" />
      </div>
      <p className="mt-1 text-label leading-5 text-ink-500">{DN_PRINT_PREVIEW_CAPTION}</p>
      <div className="mt-3 flex min-h-72 max-h-[60vh] items-center justify-center overflow-hidden rounded-control border border-line bg-ink-50 p-3 md:max-h-[68vh] md:p-4">
        <Spinner />
      </div>
      <p className="mt-2 text-label leading-5 text-ink-500">{DN_PRINT_PREVIEW_HINT}</p>
    </section>
  );
}
