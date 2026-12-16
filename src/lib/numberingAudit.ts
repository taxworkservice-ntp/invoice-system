export interface NumberingAuditFieldChange {
  field: "prefix" | "start_sequence";
  label: string;
  before: string;
  after: string;
}

const EMPTY = "—";

function asSnapshot(value: unknown): Record<string, unknown> | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
  return typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function snapshotText(value: unknown): string {
  if (value === null || value === undefined) return EMPTY;
  const text = String(value).trim();
  return text || EMPTY;
}

/**
 * Turns the before/after jsonb snapshots stored by the audit trigger into
 * owner-readable field changes. Reads only the fields the owner controls
 * (prefix and start_sequence); admin-only format changes fall through to the
 * caller's generic note.
 */
export function describeNumberingAuditChanges(
  before: unknown,
  after: unknown,
): NumberingAuditFieldChange[] {
  const b = asSnapshot(before);
  const a = asSnapshot(after);
  const lines: NumberingAuditFieldChange[] = [];

  const hasBeforePrefix = b !== null && b.prefix !== undefined;
  const hasAfterPrefix = a !== null && a.prefix !== undefined;
  if (hasBeforePrefix || hasAfterPrefix) {
    const oldValue = hasBeforePrefix ? snapshotText(b?.prefix) : EMPTY;
    const newValue = hasAfterPrefix ? snapshotText(a?.prefix) : EMPTY;
    if (oldValue !== newValue) {
      lines.push({ field: "prefix", label: "คำนำหน้า", before: oldValue, after: newValue });
    }
  }

  const hasBeforeStart = b !== null && b.start_sequence !== undefined && b.start_sequence !== null;
  const hasAfterStart = a !== null && a.start_sequence !== undefined && a.start_sequence !== null;
  if (hasBeforeStart || hasAfterStart) {
    const oldValue = hasBeforeStart ? snapshotText(b?.start_sequence) : EMPTY;
    const newValue = hasAfterStart ? snapshotText(a?.start_sequence) : EMPTY;
    if (oldValue !== newValue) {
      lines.push({
        field: "start_sequence",
        label: "ลำดับเริ่มต้น",
        before: oldValue,
        after: newValue,
      });
    }
  }

  return lines;
}

export function auditActorLabel(
  actorUserId: string | null | undefined,
  workspaceOwnerId: string | null | undefined,
): string {
  if (!actorUserId) return "ระบบ";
  if (workspaceOwnerId && actorUserId === workspaceOwnerId) return "เจ้าของพื้นที่ทำงาน";
  return "ผู้ใช้";
}

export type NumberingAuditAction = "insert" | "update" | "delete";

export function auditActionMeta(action: string): {
  label: string;
  tone: "success" | "warning" | "danger" | "neutral";
} {
  switch (action) {
    case "insert":
      return { label: "เพิ่ม", tone: "success" };
    case "update":
      return { label: "แก้ไข", tone: "warning" };
    case "delete":
      return { label: "ลบ", tone: "danger" };
    default:
      return { label: action || "ไม่ทราบ", tone: "neutral" };
  }
}
