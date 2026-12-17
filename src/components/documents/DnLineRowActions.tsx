import { Heading, History, Pencil, Trash2 } from "lucide-react";
import { ActionMenu, type ActionMenuSection } from "../ui/ActionMenu";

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
}

/**
 * Compact `⋯` row menu for both delivery-note forms: details/catalog editor,
 * price history, grouping shortcut, reorder, delete. Keeps the row itself calm
 * and leaves the inline quantity as the only always-visible edit.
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
}: DnLineRowActionsProps) {
  const sections: ActionMenuSection[] = [
    {
      key: "line",
      items: [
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
                label: "เพิ่มหัวข้อกลุ่มเหนือรายการนี้",
                icon: <Heading className="h-3.5 w-3.5 shrink-0" />,
                onSelect: onInsertSectionAbove,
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
      ],
    },
  ];

  return (
    <ActionMenu
      triggerLabel={`ตัวเลือก ${itemName || `รายการที่ ${position}`}`}
      sections={sections}
      align="right"
    />
  );
}
