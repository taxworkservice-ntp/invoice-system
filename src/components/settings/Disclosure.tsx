import React, { useId, useState } from "react";
import { ChevronDown } from "lucide-react";

interface DisclosureProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  badge?: React.ReactNode;
  defaultOpen?: boolean;
  children: React.ReactNode;
  className?: string;
  id?: string;
}

/**
 * Accessible collapsible panel used to keep advanced settings out of the
 * everyday flow. The trigger is a real button with aria-expanded/aria-controls,
 * a 44px mobile touch target and a visible focus ring. The panel stays mounted
 * (hidden when closed) so aria-controls always points at a real element.
 */
export function Disclosure({
  title,
  description,
  badge,
  defaultOpen = false,
  children,
  className = "",
  id,
}: DisclosureProps) {
  const generatedId = useId();
  const panelId = `${id ?? generatedId}-panel`;
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className={`rounded-card border border-card-border bg-paper-field ${className}`}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-11 w-full items-center gap-2.5 rounded-card px-3 py-2.5 text-left transition-colors hover:bg-ink-50/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
      >
        <ChevronDown
          aria-hidden="true"
          className={`h-4 w-4 shrink-0 text-ink-400 transition-transform ${open ? "" : "-rotate-90"}`}
        />
        <span className="min-w-0 flex-1">
          <span className="block text-body font-medium text-ink-800">{title}</span>
          {description ? (
            <span className="mt-0.5 block text-label leading-relaxed text-ink-400">
              {description}
            </span>
          ) : null}
        </span>
        {badge ? <span className="shrink-0">{badge}</span> : null}
      </button>
      <div id={panelId} hidden={!open} className="border-t border-line-faint bg-white p-3 sm:p-4">
        {children}
      </div>
    </div>
  );
}
