import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ChevronDown, Plus, Trash2 } from "lucide-react";
import { ActionMenu, type ActionMenuSection } from "../ui/ActionMenu";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";

export interface DnSectionCardProps {
  /** Marker line id — anchors the card as `dn-section-<id>` / `dn-line-<id>`. */
  markerId: string;
  value: string;
  onChange: (value: string) => void;
  onRemove: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  /** Named heading with zero item lines under it (blocks save). */
  warnEmpty?: boolean;
  /** Canonical duplicate name when another heading shares this trimmed name. */
  duplicateName?: string | null;
  sectionNumber?: string;
  /** Deliverable item lines (e.g. qty > 0 for Form A) shown as `N รายการส่ง`. */
  itemCount: number;
  /** All item rows under the section (named or unnamed) — drives auto-expand. */
  rowCount?: number;
  /** Whether the section body currently renders at least one visible item row. */
  hasVisibleRows?: boolean;
  onAddItem?: () => void;
  addItemLabel?: string;
  children?: ReactNode;
}

/**
 * Section container for a named SO heading and its item lines. The marker
 * line itself stays the same data-model row (qty 0, DN_SECTION_TAG note) —
 * this component only groups the existing lines visually and offers a local
 * collapse toggle.
 */
export function DnSectionCard({
  markerId,
  value,
  onChange,
  onRemove,
  onMoveUp,
  onMoveDown,
  canMoveUp,
  canMoveDown,
  warnEmpty = false,
  duplicateName = null,
  sectionNumber,
  itemCount,
  rowCount,
  hasVisibleRows,
  onAddItem,
  addItemLabel = "เพิ่มรายการในหัวข้อนี้",
  children,
}: DnSectionCardProps) {
  const [collapsed, setCollapsed] = useState(false);
  const bodyId = useId();
  const effectiveRowCount = rowCount ?? itemCount;
  const visibleRows = hasVisibleRows ?? effectiveRowCount > 0;
  const previousRowCount = useRef(effectiveRowCount);
  const headingLabel = value.trim() || sectionNumber || "";

  // Adding/moving any row (named or unnamed) into a collapsed section re-opens
  // it so the change is visible and its row is mounted/focusable.
  useEffect(() => {
    if (effectiveRowCount > previousRowCount.current) setCollapsed(false);
    previousRowCount.current = effectiveRowCount;
  }, [effectiveRowCount]);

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
    <div id={`dn-line-${markerId}`}>
      <section
        id={`dn-section-${markerId}`}
        tabIndex={-1}
        aria-label={`หัวข้อ SO ${headingLabel}`.trim()}
        className={`rounded-card border bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 ${
          warnEmpty ? "border-warning-border" : "border-card-border"
        }`}
      >
        <div
          className={`rounded-t-card px-3 py-2.5 ${
            warnEmpty ? "bg-warning-soft/40" : "bg-paper-soft/50"
          }`}
        >
          <div className="flex items-start gap-2">
            <IconButton
              aria-label={collapsed ? "ขยายหัวข้อ SO" : "ย่อหัวข้อ SO"}
              title={collapsed ? "ขยายหัวข้อ SO" : "ย่อหัวข้อ SO"}
              aria-expanded={!collapsed}
              aria-controls={!collapsed ? bodyId : undefined}
              onClick={() => setCollapsed((current) => !current)}
              className="mt-5"
            >
              <ChevronDown
                className={`h-4 w-4 transition-transform ${collapsed ? "-rotate-90" : ""}`}
              />
            </IconButton>
            {sectionNumber ? (
              <span className="mt-5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-label font-semibold text-primary">
                {sectionNumber}
              </span>
            ) : null}
            <div className="min-w-0 flex-1">
              <Input
                label="เลข SO หรือชื่องาน"
                aria-label={`เลข SO หรือชื่องาน${
                  sectionNumber ? ` หัวข้อ ${sectionNumber}` : ""
                }${headingLabel ? ` ${headingLabel}` : ""}`}
                value={value}
                onChange={(event) => onChange(event.target.value)}
                placeholder="เช่น SO-2026-001 หรือ งานติดตั้งรอบ 1"
              />
            </div>
            <div className="mt-5">
              <ActionMenu
                triggerLabel={`ตัวเลือกหัวข้อ SO ${headingLabel}`.trim()}
                sections={sections}
                align="right"
              />
            </div>
          </div>

          <div className="mt-1.5 flex flex-wrap items-center gap-2 md:pl-10">
            <span className="inline-flex items-center rounded-full border border-card-border bg-white px-2.5 py-1 text-label font-medium text-ink-600">
              {itemCount} รายการส่ง
            </span>
            {duplicateName ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-warning-border bg-warning-soft px-2.5 py-1 text-label font-medium text-warning-text">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                มีเลข SO ซ้ำกัน: {duplicateName}
              </span>
            ) : null}
          </div>

          {warnEmpty && (visibleRows || collapsed) ? (
            <p className="mt-2 text-label leading-4 font-medium text-warning-text md:pl-10">
              ยังไม่มีรายการที่ส่งในหัวข้อนี้ — ใส่จำนวนส่งหรือลบหัวข้อนี้
            </p>
          ) : null}
        </div>

        {!collapsed ? (
          <div id={bodyId} className="space-y-2 p-2.5 sm:p-3">
            {children}
            {!visibleRows ? (
              <div
                className={`rounded-control border border-dashed px-3 py-4 text-center ${
                  warnEmpty
                    ? "border-warning-border bg-warning-soft/40"
                    : "border-card-border bg-paper-soft/30"
                }`}
              >
                <p
                  className={`text-label leading-5 ${
                    warnEmpty ? "font-medium text-warning-text" : "text-ink-500"
                  }`}
                >
                  {warnEmpty
                    ? "ยังไม่มีรายการที่ส่งในหัวข้อนี้ — ใส่จำนวนส่งหรือลบหัวข้อนี้"
                    : "ยังไม่มีรายการในหัวข้อนี้"}
                </p>
                {onAddItem ? (
                  <button
                    type="button"
                    onClick={onAddItem}
                    className="mt-2 inline-flex min-h-11 w-full items-center justify-center gap-1 rounded-control border border-card-border bg-white px-2 py-1.5 text-label font-medium text-ink-600 transition-colors hover:border-primary hover:text-primary md:min-h-0"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {addItemLabel}
                  </button>
                ) : null}
              </div>
            ) : onAddItem ? (
              <button
                type="button"
                onClick={onAddItem}
                className="inline-flex min-h-11 w-full items-center justify-center gap-1 rounded-control border border-dashed border-card-border bg-white px-2 py-1.5 text-label font-medium text-ink-600 transition-colors hover:border-primary hover:text-primary md:min-h-0"
              >
                <Plus className="h-3.5 w-3.5" />
                {addItemLabel}
              </button>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
