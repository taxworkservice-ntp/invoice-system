import { ChevronDown, ChevronUp, Plus, Trash2 } from "lucide-react";
import { ActionMenu, type ActionMenuSection } from "../ui/ActionMenu";
import { Input } from "../ui/Input";

interface LineMoveButtonsProps {
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  className?: string;
}

/** Compact up/down reorder control shared by DN item and heading rows. */
export function LineMoveButtons({
  onMoveUp,
  onMoveDown,
  canMoveUp,
  canMoveDown,
  className,
}: LineMoveButtonsProps) {
  return (
    <div
      className={`flex shrink-0 flex-col overflow-hidden rounded-control border border-card-border ${className ?? ""}`}
    >
      <button
        type="button"
        onClick={onMoveUp}
        disabled={!canMoveUp}
        aria-label="เลื่อนขึ้น"
        title="เลื่อนขึ้น"
        className="flex h-7 w-9 items-center justify-center text-ink-400 transition-colors hover:bg-paper-soft hover:text-primary disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-ink-400 md:h-4 md:w-7"
      >
        <ChevronUp className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={onMoveDown}
        disabled={!canMoveDown}
        aria-label="เลื่อนลง"
        title="เลื่อนลง"
        className="-mt-px flex h-7 w-9 items-center justify-center border-t border-card-border text-ink-400 transition-colors hover:bg-paper-soft hover:text-primary disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-ink-400 md:h-4 md:w-7"
      >
        <ChevronDown className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

interface DnSectionMarkerRowProps {
  value: string;
  onChange: (value: string) => void;
  onRemove: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  /** Heading has no item lines under it — it will be omitted from the printout. */
  warnEmpty?: boolean;
  /** Printed section number (e.g. "1") — shown as a chip when provided. */
  sectionNumber?: string;
  /** Named item lines under this heading — shown as "N รายการ". */
  itemCount?: number;
  /** When provided, renders "เพิ่มรายการในกลุ่มนี้" (insert at section end). */
  onAddItem?: () => void;
}

/**
 * Compact editor for a DN section-header (grouping) line. A marker carries
 * no quantity or price — it only prints its text as a group header above
 * the following lines on the Classic V2 delivery note.
 */
export function DnSectionMarkerRow({
  value,
  onChange,
  onRemove,
  onMoveUp,
  onMoveDown,
  canMoveUp,
  canMoveDown,
  warnEmpty,
  sectionNumber,
  itemCount,
  onAddItem,
}: DnSectionMarkerRowProps) {
  // A blank heading is not a section yet (no number, no printout), so it gets
  // a neutral prompt rather than the amber "no children" warning.
  const isBlank = !value.trim();
  const warning = !isBlank && warnEmpty;
  const sections: ActionMenuSection[] = [
    {
      key: "section",
      items: [
        {
          key: "up",
          label: "เลื่อนขึ้น",
          disabled: !canMoveUp,
          onSelect: () => onMoveUp?.(),
        },
        {
          key: "down",
          label: "เลื่อนลง",
          disabled: !canMoveDown,
          onSelect: () => onMoveDown?.(),
        },
        {
          key: "remove",
          label: "ลบหัวข้อ SO นี้ (รายการด้านในยังอยู่)",
          icon: <Trash2 className="h-3.5 w-3.5 shrink-0" />,
          danger: true,
          onSelect: onRemove,
        },
      ],
    },
  ];
  return (
    <div
      className={`rounded-card border border-dashed p-3 ${
        warning ? "border-warning-border bg-warning-soft/50" : "border-card-border bg-paper-soft/60"
      }`}
    >
      <div className="flex items-start gap-2">
        {sectionNumber ? (
          <span className="mt-5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-label font-semibold text-primary">
            {sectionNumber}
          </span>
        ) : null}
        <div className="min-w-0 flex-1">
          <Input
            label="เลข SO / ชื่อหัวข้อกลุ่ม"
            aria-label={`เลข SO / ชื่อหัวข้อกลุ่ม${
              sectionNumber ? ` หัวข้อ ${sectionNumber}` : ""
            }${value.trim() ? ` ${value.trim()}` : ""}`}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            placeholder="เช่น SO-2026-001"
          />
          <p className="mt-1 text-label leading-4 text-ink-400">
            พิมพ์เลข SO ของลูกค้า เช่น SO-2026-001 — หัวข้อนี้จะพิมพ์เหนือรายการด้านล่างจนถึงหัวข้อถัดไป
            · ถ้าไม่มีเลข SO ใช้ชื่อกลุ่มงานได้
          </p>
        </div>
        <div className="mt-5">
          <ActionMenu
            triggerLabel={`ตัวเลือกหัวข้อ SO ${value.trim() || sectionNumber || ""}`.trim()}
            sections={sections}
            align="right"
          />
        </div>
      </div>
      {warning ? (
        <>
          <p className="mt-1 text-label leading-4 font-medium text-warning-text">
            หัวข้อนี้ยังไม่มีรายการด้านล่าง — จะไม่พิมพ์บนใบส่งของ
          </p>
          <p className="mt-1 text-label leading-4 text-ink-500">
            กด "เพิ่มรายการใน SO นี้" ด้านล่างเพื่อเพิ่มรายการใต้หัวข้อนี้
          </p>
        </>
      ) : isBlank ? (
        <p className="mt-1 text-label leading-4 text-ink-500">
          ยังไม่ได้ระบุเลข SO / ชื่อหัวข้อ
        </p>
      ) : itemCount != null && itemCount > 0 ? (
        <p className="mt-1 text-label leading-4 text-ink-400">
          มี {itemCount} รายการในหัวข้อนี้
        </p>
      ) : null}
      {onAddItem ? (
        <button
          type="button"
          onClick={onAddItem}
          className="mt-2 inline-flex min-h-11 w-full items-center justify-center gap-1 rounded-control border border-dashed border-card-border bg-white px-2 py-1.5 text-label font-medium text-ink-600 transition-colors hover:border-primary hover:text-primary-deep md:min-h-0"
        >
          <Plus className="h-3.5 w-3.5" />
          เพิ่มรายการใน SO นี้
        </button>
      ) : null}
    </div>
  );
}
