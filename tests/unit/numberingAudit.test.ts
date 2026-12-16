import { describe, expect, it } from "vitest";
import {
  auditActionMeta,
  auditActorLabel,
  describeNumberingAuditChanges,
} from "../../src/lib/numberingAudit";

describe("describeNumberingAuditChanges", () => {
  it("reports prefix and start sequence changes", () => {
    const lines = describeNumberingAuditChanges(
      { prefix: "INV", start_sequence: 1 },
      { prefix: "INV2", start_sequence: 25 },
    );
    expect(lines).toEqual([
      { field: "prefix", label: "คำนำหน้า", before: "INV", after: "INV2" },
      { field: "start_sequence", label: "ลำดับเริ่มต้น", before: "1", after: "25" },
    ]);
  });

  it("handles insert snapshots without a before value", () => {
    const lines = describeNumberingAuditChanges(null, { prefix: "QT", start_sequence: 1 });
    expect(lines).toEqual([
      { field: "prefix", label: "คำนำหน้า", before: "—", after: "QT" },
      { field: "start_sequence", label: "ลำดับเริ่มต้น", before: "—", after: "1" },
    ]);
  });

  it("handles delete snapshots without an after value", () => {
    const lines = describeNumberingAuditChanges({ prefix: "RC", start_sequence: 3 }, null);
    expect(lines).toEqual([
      { field: "prefix", label: "คำนำหน้า", before: "RC", after: "—" },
      { field: "start_sequence", label: "ลำดับเริ่มต้น", before: "3", after: "—" },
    ]);
  });

  it("returns no owner field lines when only other fields changed", () => {
    expect(
      describeNumberingAuditChanges(
        { prefix: "INV", start_sequence: 1, last_sequence: 4 },
        { prefix: "INV", start_sequence: 1, last_sequence: 5 },
      ),
    ).toEqual([]);
  });
});

describe("auditActorLabel", () => {
  it("labels the workspace owner, other users and system actors", () => {
    expect(auditActorLabel("owner-1", "owner-1")).toBe("เจ้าของพื้นที่ทำงาน");
    expect(auditActorLabel("member-2", "owner-1")).toBe("ผู้ใช้");
    expect(auditActorLabel(null, "owner-1")).toBe("ระบบ");
  });
});

describe("auditActionMeta", () => {
  it("maps trigger actions to Thai labels and tones", () => {
    expect(auditActionMeta("insert")).toEqual({ label: "เพิ่ม", tone: "success" });
    expect(auditActionMeta("update")).toEqual({ label: "แก้ไข", tone: "warning" });
    expect(auditActionMeta("delete")).toEqual({ label: "ลบ", tone: "danger" });
  });
});
