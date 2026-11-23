import { formatCurrency } from "../../lib/format";

interface SummaryItem {
  label: string;
  value: number;
  count?: number;
  alert?: boolean;
  preset: string;
  hint?: string;
  primary?: "count" | "amount";
}

interface SummaryRowProps {
  items: SummaryItem[];
  onCardTap: (preset: string) => void;
  activePreset?: string;
  /** Column steps for pages with more cards; defaults to the 4-card layout. */
  gridClassName?: string;
  /**
   * `compact` keeps the phone cards to two lines (count + label) and shows the
   * hint from `sm` up, so a six-card row costs two short rows on a phone
   * instead of three tall ones.
   */
  density?: "default" | "compact";
}

export function SummaryRow({
  items,
  onCardTap,
  activePreset,
  gridClassName = "grid-cols-2 sm:grid-cols-4",
  density = "default",
}: SummaryRowProps) {
  return (
    <div className={`grid max-w-row ${gridClassName} gap-2`}>
      {items.map((item) => {
        const active = activePreset === item.preset;
        return (
          <button
            key={item.label}
            type="button"
            aria-pressed={active}
            onClick={() => onCardTap(item.preset)}
            className={`min-h-[78px] rounded-card border-[0.5px] bg-white p-3 text-left transition-[border-color,background-color,transform] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 active:translate-y-[1px] ${
              density === "compact" ? "min-h-[64px] sm:min-h-[78px]" : ""
            } ${active ? "border-primary bg-primary-soft/40" : "border-card-border hover:border-line-strong"}`}
          >
            <div className="flex items-start justify-between gap-2">
              <div
                className={`text-subtitle font-semibold tabular-nums leading-none ${item.alert ? "text-danger" : "text-ink-900"}`}
              >
                {item.primary === "count" ? item.count : `฿ ${formatCurrency(item.value)}`}
              </div>
              {item.primary !== "count" && item.count != null && (
                <div
                  className={`text-label tabular-nums ${item.alert ? "text-danger" : "text-ink-500"}`}
                >
                  {item.count} รายการ
                </div>
              )}
            </div>
            <div className="mt-2 text-label font-medium leading-4 text-ink-700">{item.label}</div>
            {item.hint && (
              <div
                className={`mt-0.5 text-label leading-4 text-ink-400 ${
                  density === "compact" ? "hidden sm:block" : ""
                }`}
              >
                {item.hint}
              </div>
            )}
          </button>
        );
      })}
    </div>
  );
}
