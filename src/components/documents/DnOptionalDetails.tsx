import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";

export const DN_OPTIONAL_DETAILS_TITLE = "ข้อมูลเพิ่มเติม (PO / ชื่องาน / หมายเหตุ)";

/**
 * Collapsed optional-details block used on the print-mode step. Closed by
 * default so the required choice stays the focus; values remain editable and
 * the same payload fields are still sent.
 */
export function DnOptionalDetails({
  open,
  onToggle,
  title = DN_OPTIONAL_DETAILS_TITLE,
  children,
  className = "",
}: {
  open: boolean;
  onToggle: () => void;
  title?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`rounded-control border border-card-border bg-white ${className}`}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex min-h-11 w-full items-center gap-2 rounded-control px-3 py-2.5 text-left text-body font-medium text-ink-700 transition-colors hover:bg-paper-soft focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
      >
        <ChevronRight
          className={`h-4 w-4 shrink-0 text-ink-400 transition-transform ${open ? "rotate-90" : ""}`}
        />
        <span className="min-w-0 flex-1">{title}</span>
      </button>
      {open ? (
        <div className="space-y-3 border-t border-line-faint px-3 py-3">{children}</div>
      ) : null}
    </div>
  );
}
