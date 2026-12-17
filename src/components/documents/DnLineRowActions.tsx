import { Heading, History, Pencil, Trash2 } from "lucide-react";
import {
  ActionMenu,
  type ActionMenuItem,
  type ActionMenuSection,
} from "../ui/ActionMenu";

export interface DnSectionMoveHeading {
  markerId: string;
  name: string;
}

export interface DnSectionMoveAction {
  /** Named SO headings currently available, in display order. */
  sections: DnSectionMoveHeading[];
  /** Section holding the line right now (null = ungrouped). */
  currentMarkerId: string | null;
  /** Move to a section, or null for ยังไม่จัดกลุ่ม. */
  onMove: (targetMarkerId: string | null) => void;
}

export interface DnLineRowActionsProps {
  /** Used in the trigger's accessible name (`ตัวเลือก <name>`). */
  itemName: string;
  /** 1-based fallback when the item has no name yet. */
  position: number;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onEdit: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDelete: () => void;
  onPriceHistory?: () => void;
  /** Grouping-only shortcut: insert a section header above this line. */
  onInsertSectionAbove?: () => void;
  /** Grouping-only move target picker (named SO sections / ungrouped). */
  sectionMove?: DnSectionMoveAction;
}

/**
 * Compact `⋯` row menu for both delivery-note forms: details/catalog editor,
 * price history, grouping shortcuts (insert header, move to SO section),
 * reorder, delete. Keeps the row itself calm and leaves the inline quantity as
 * the only always-visible edit.
 */
export function DnLineRowActions({
  itemName,
  position,
  canMoveUp,
  canMoveDown,
  onEdit,
  onMoveUp,
  onMoveDown,
  onDelete,
  onPriceHistory,
  onInsertSectionAbove,
  sectionMove,
}: DnLineRowActionsProps) {
  const lineItems: ActionMenuItem[] = [
    {
      key: "edit",
      label: "แก้ไขรายละเอียด",
      icon: <Pencil className="h-3.5 w-3.5 shrink-0" />,
      onSelect: onEdit,
    },
    ...(onPriceHistory
      ? [
          {
            key: "price-history",
            label: "ประวัติราคาขาย",
            icon: <History className="h-3.5 w-3.5 shrink-0" />,
            onSelect: onPriceHistory,
          },
        ]
      : []),
    ...(onInsertSectionAbove
      ? [
          {
            key: "insert-section",
            label: "แทรกหัวข้อ SO เหนือรายการนี้",
            icon: <Heading className="h-3.5 w-3.5 shrink-0" />,
            onSelect: onInsertSectionAbove,
          },
        ]
      : []),
    ...(sectionMove && sectionMove.sections.length === 0
      ? [
          {
            key: "move-to-section-empty",
            label: "ย้ายไปยังหัวข้อ SO (ยังไม่มีหัวข้อ)",
            disabled: true,
            onSelect: () => undefined,
          },
        ]
      : []),
    {
      key: "move-up",
      label: "เลื่อนขึ้น",
      disabled: !canMoveUp,
      onSelect: onMoveUp,
    },
    {
      key: "move-down",
      label: "เลื่อนลง",
      disabled: !canMoveDown,
      onSelect: onMoveDown,
    },
    {
      key: "delete",
      label: "ลบรายการ",
      icon: <Trash2 className="h-3.5 w-3.5 shrink-0" />,
      danger: true,
      onSelect: onDelete,
    },
  ];

  const sections: ActionMenuSection[] = [{ key: "line", items: lineItems }];

  if (sectionMove && sectionMove.sections.length > 0) {
    const moveItems: ActionMenuItem[] = [];
    if (sectionMove.currentMarkerId != null) {
      moveItems.push({
        key: "move-ungrouped",
        label: "ยังไม่จัดกลุ่ม",
        kind: "radio",
        checked: false,
        onSelect: () => sectionMove.onMove(null),
      });
    }
    for (const section of sectionMove.sections) {
      const current = section.markerId === sectionMove.currentMarkerId;
      moveItems.push({
        key: `move-section-${section.markerId}`,
        label: section.name || "(ยังไม่ระบุชื่อ)",
        kind: "radio",
        checked: current,
        disabled: current,
        onSelect: () => sectionMove.onMove(section.markerId),
      });
    }
    sections.push({
      key: "move-to-section",
      label: "ย้ายไปยังหัวข้อ SO",
      items: moveItems,
    });
  }

  return (
    <ActionMenu
      triggerLabel={`ตัวเลือก ${itemName || `รายการที่ ${position}`}`}
      sections={sections}
      align="right"
    />
  );
}
