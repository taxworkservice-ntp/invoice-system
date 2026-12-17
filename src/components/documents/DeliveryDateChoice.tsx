import { useState } from "react";
import { useDocDate } from "../YearEraProvider";
import { DateInput } from "../ui/DateInput";
import {
  addDaysIso,
  deliveryDateMode,
  isValidIsoDate,
  type DeliveryDateMode,
} from "../../lib/dnWizard";

/**
 * Explicit delivery-date picker shared by both delivery-note forms.
 * No silent default: the officer picks วันนี้ / พรุ่งนี้ / เลือกวันที่ every
 * time, and the chosen Thai date is echoed back prominently.
 */
export function DeliveryDateChoice({
  value,
  today,
  onChange,
  error,
  max,
}: {
  /** ISO `yyyy-mm-dd`, or "" when nothing has been picked yet. */
  value: string;
  /** Business "today" (`yyyy-mm-dd`) — passed by the parent's profile. */
  today: string;
  onChange: (value: string) => void;
  error?: string;
  /** Optional upper bound for custom dates (standalone form keeps +365 days). */
  max?: string;
}) {
  const docDate = useDocDate();
  const [customOpen, setCustomOpen] = useState(false);
  const mode: DeliveryDateMode | null = deliveryDateMode(value, today);
  // "เลือกวันที่" stays highlighted while the custom field is open, even when
  // its current value happens to equal today/tomorrow.
  const selected: DeliveryDateMode | null = customOpen ? "custom" : mode;
  const validDate = value !== "" && isValidIsoDate(value);
  const weekday = validDate
    ? new Date(`${value}T00:00:00`).toLocaleDateString("th-TH", { weekday: "long" })
    : "";
  const tomorrow = addDaysIso(today, 1);
  const options: Array<{ key: DeliveryDateMode; label: string }> = [
    { key: "today", label: "วันนี้" },
    { key: "tomorrow", label: "พรุ่งนี้" },
    { key: "custom", label: "เลือกวันที่" },
  ];

  const pick = (next: DeliveryDateMode) => {
    if (next === "today") {
      onChange(today);
      setCustomOpen(false);
    } else if (next === "tomorrow") {
      onChange(tomorrow);
      setCustomOpen(false);
    } else {
      setCustomOpen(true);
    }
  };

  return (
    <div>
      <div className="text-label font-medium text-ink-600">
        วันที่ส่งของ <span className="text-danger">*</span>
      </div>
      <div className="mt-1.5 rounded-control border border-card-border bg-paper-field px-3 py-3">
        <div className="min-w-0">
          <div className="text-label text-ink-500">วันที่ที่จะพิมพ์บนใบส่งของ</div>
          <div className="mt-0.5 text-body font-semibold text-ink-900">
            {value ? (
              validDate ? (
                <>
                  {docDate.date(value)}
                  {weekday ? (
                    <span className="ml-2 font-normal text-ink-500">{weekday}</span>
                  ) : null}
                </>
              ) : (
                <span className="font-normal text-danger-text">วันที่ไม่ถูกต้อง</span>
              )
            ) : (
              <span className="font-normal text-ink-400">ยังไม่ได้เลือกวันที่</span>
            )}
          </div>
        </div>
        <div
          role="group"
          aria-label="เลือกวันที่ส่งของ"
          className="mt-3 grid grid-cols-3 gap-2"
        >
          {options.map((option) => {
            const active = selected === option.key;
            return (
              <button
                key={option.key}
                type="button"
                aria-pressed={active}
                onClick={() => pick(option.key)}
                className={`min-h-11 rounded-control border px-2 py-2 text-label font-medium transition-colors ${
                  active
                    ? "border-primary bg-primary text-white"
                    : "border-card-border bg-white text-ink-600 hover:border-line-strong hover:text-ink-900"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
        {(customOpen || mode === "custom") && (
          <div className="mt-3 border-t border-line-faint pt-3">
            <DateInput
              value={value}
              onChange={(event) => {
                const next = event.target.value;
                onChange(next);
                if (next === today || next === tomorrow) setCustomOpen(false);
              }}
              max={max}
              aria-label="วันที่ส่งของ"
            />
          </div>
        )}
      </div>
      {error ? (
        <p className="mt-1.5 text-label font-medium leading-5 text-danger-text" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
