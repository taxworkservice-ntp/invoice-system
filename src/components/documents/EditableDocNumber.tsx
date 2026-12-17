import { useState } from "react";
import { useDevMode } from "../../hooks/useDevMode";

interface EditableDocNumberProps {
  value: string;
  onChange: (value: string) => void;
  className?: string;
  placeholder?: string;
  autoGenerate?: () => Promise<string>;
  disabled?: boolean;
  /** Delivery-note wizard: available to every officer, not only in dev mode. */
  forceEnabled?: boolean;
  /** Quiet neutral styling for the collapsed advanced area. */
  quiet?: boolean;
  ariaLabel?: string;
}

export function EditableDocNumber({
  value,
  onChange,
  className = "",
  placeholder = "เลขที่เอกสาร",
  autoGenerate,
  disabled = false,
  forceEnabled = false,
  quiet = false,
  ariaLabel,
}: EditableDocNumberProps) {
  const { isDevMode } = useDevMode();
  const [generating, setGenerating] = useState(false);

  if (!isDevMode && !forceEnabled) return null;
  const inputClass = quiet
    ? "w-full rounded-control border border-card-border bg-white px-2.5 py-1.5 text-body font-mono text-ink-900 placeholder:text-ink-400 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
    : "w-full rounded-control border border-warning-border bg-warning-soft px-2.5 py-1.5 text-body font-mono text-ink-900 placeholder:text-ink-400 focus:border-warning focus:outline-none focus:ring-1 focus:ring-warning/20";
  const buttonClass = quiet
    ? "shrink-0 rounded-control border border-card-border bg-white px-2.5 py-1.5 text-label font-medium text-ink-600 transition-colors hover:border-line-strong hover:text-ink-900 disabled:opacity-50"
    : "shrink-0 rounded-control border border-warning-border bg-warning-soft px-2.5 py-1.5 text-label font-medium text-warning-text hover:bg-warning-soft disabled:opacity-50";

  async function handleGenerate() {
    if (!autoGenerate || disabled) return;
    setGenerating(true);
    try {
      const num = await autoGenerate();
      onChange(num);
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div className={`flex items-center gap-1.5 ${className}`}>
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        aria-label={ariaLabel}
        className={inputClass}
      />
      {autoGenerate && (
        <button
          type="button"
          onClick={handleGenerate}
          disabled={generating || disabled}
          className={buttonClass}
        >
          {generating ? "..." : "สร้างเลขที่"}
        </button>
      )}
    </div>
  );
}

interface EditableDocNumberInlineProps {
  value: string;
  onSave: (newValue: string) => Promise<void>;
  className?: string;
  disabled?: boolean;
}

export function EditableDocNumberInline({
  value,
  onSave,
  className = "",
  disabled = false,
}: EditableDocNumberInlineProps) {
  const { isDevMode } = useDevMode();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  if (!isDevMode) return <span className={className}>{value || "-"}</span>;
  if (disabled) return <span className={className}>{value || "-"}</span>;

  async function handleSave() {
    if (disabled) return;
    if (draft === value || !draft.trim()) {
      setEditing(false);
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSave(draft.trim());
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "บันทึกเลขที่เอกสารไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  async function handleCancel() {
    setDraft(value);
    setEditing(false);
  }

  if (editing) {
    return (
      <span className={`inline-flex flex-col gap-1 ${className}`}>
        <span className="inline-flex items-center gap-1.5">
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className="w-48 rounded border border-warning-border bg-warning-soft px-1.5 py-0.5 text-body font-mono text-ink-900 focus:border-warning focus:outline-none focus:ring-1 focus:ring-warning/20"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Enter") handleSave();
              if (e.key === "Escape") handleCancel();
            }}
          />
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="text-label font-medium text-warning-text hover:text-warning-text disabled:opacity-50"
          >
            บันทึก
          </button>
          <button
            type="button"
            onClick={handleCancel}
            className="text-label text-ink-400 hover:text-ink-600"
          >
            ยกเลิก
          </button>
        </span>
        {error && <span className="text-label font-normal text-danger-text">{error}</span>}
      </span>
    );
  }

  return (
    <span
      className={`cursor-pointer border-b border-dashed border-warning hover:border-warning ${className}`}
      onClick={() => {
        setDraft(value);
        setEditing(true);
      }}
      title="คลิกเพื่อแก้ไข (โหมด DEV)"
    >
      {value || "-"}
    </span>
  );
}
