import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import { DOC_TYPE_LABELS } from "../../constants";
import type { DocumentType } from "../../types";
import { formatDocDateTimeParts } from "../../lib/dates";
import { useYearEra } from "../YearEraProvider";
import { Disclosure } from "./Disclosure";
import { StatusPill } from "../ui/StatusPill";
import {
  auditActionMeta,
  auditActorLabel,
  describeNumberingAuditChanges,
} from "../../lib/numberingAudit";

export interface NumberingAuditEntry {
  id: string;
  workspace_user_id: string;
  actor_user_id: string | null;
  doc_type: DocumentType;
  action: string;
  before: unknown;
  after: unknown;
  reason: string | null;
  created_at: string;
}

interface NumberingAuditHistoryProps {
  workspaceId: string | undefined;
  /** Bumped after a confirmed save so the newest change shows up. */
  refreshKey?: number;
}

/**
 * Read-only view of the trigger-written numbering audit. Collapsed by default;
 * loads on mount (20 newest rows) and degrades to a muted note when the table
 * is unavailable (e.g. before the migration is applied).
 */
export function NumberingAuditHistory({ workspaceId, refreshKey = 0 }: NumberingAuditHistoryProps) {
  const era = useYearEra();
  const [entries, setEntries] = useState<NumberingAuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    if (!workspaceId) {
      setEntries([]);
      setLoading(false);
      return;
    }
    let active = true;

    async function load() {
      setLoading(true);
      setLoadError(false);
      try {
        const { data, error } = await supabase
          .from("doc_number_sequence_audit")
          .select("*")
          .eq("workspace_user_id", workspaceId)
          .order("created_at", { ascending: false })
          .limit(20);
        if (!active) return;
        if (error) throw error;
        setEntries((data ?? []) as NumberingAuditEntry[]);
      } catch {
        if (!active) return;
        setEntries([]);
        setLoadError(true);
      } finally {
        if (active) setLoading(false);
      }
    }

    void load();
    return () => {
      active = false;
    };
  }, [workspaceId, refreshKey]);

  return (
    <Disclosure
      id="numbering-audit-history"
      title="ประวัติการเปลี่ยนเลขที่เอกสาร"
      description="ดูย้อนหลังได้อย่างเดียว · แสดงรายการล่าสุด 20 รายการ"
      badge={
        !loading && !loadError && entries.length > 0 ? (
          <StatusPill label={`${entries.length} รายการ`} tone="neutral" />
        ) : undefined
      }
    >
      {loading ? (
        <p role="status" className="text-label text-ink-500">
          กำลังโหลดประวัติ...
        </p>
      ) : loadError ? (
        <p className="text-label text-ink-400">
          ยังไม่สามารถแสดงประวัติการเปลี่ยนเลขที่เอกสารได้ในขณะนี้
        </p>
      ) : entries.length === 0 ? (
        <p className="text-label text-ink-400">ยังไม่มีการเปลี่ยนเลขที่เอกสาร</p>
      ) : (
        <ol className="space-y-2.5">
          {entries.map((entry) => {
            const docLabel = DOC_TYPE_LABELS[entry.doc_type]?.th ?? entry.doc_type;
            const { date, time } = formatDocDateTimeParts(entry.created_at, era);
            const action = auditActionMeta(entry.action);
            const changeLines = describeNumberingAuditChanges(entry.before, entry.after);
            const reason = entry.reason?.trim();
            return (
              <li key={entry.id} className="rounded-control border border-card-border bg-white p-3">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-body font-medium text-ink-900">{docLabel}</span>
                  <StatusPill label={action.label} tone={action.tone} />
                  <span className="ml-auto whitespace-nowrap text-label tabular-nums text-ink-400">
                    {date} {time}
                  </span>
                </div>

                <div className="mt-1.5 space-y-0.5">
                  {changeLines.length > 0 ? (
                    changeLines.map((line) => (
                      <div
                        key={line.field}
                        className="flex flex-wrap items-baseline gap-1 text-label text-ink-600"
                      >
                        <span className="text-ink-500">{line.label}:</span>
                        <span className="break-all font-mono text-ink-600">{line.before}</span>
                        <span aria-hidden="true">→</span>
                        <span className="break-all font-mono font-medium text-ink-900">
                          {line.after}
                        </span>
                      </div>
                    ))
                  ) : (
                    <div className="text-label text-ink-500">
                      ไม่มีการเปลี่ยนคำนำหน้าหรือลำดับเริ่มต้น
                    </div>
                  )}
                </div>

                {reason ? (
                  <div className="mt-1.5 text-label leading-relaxed text-ink-600">
                    <span className="text-ink-500">เหตุผล:</span> {reason}
                  </div>
                ) : null}

                <div className="mt-1 text-label text-ink-400">
                  ผู้ดำเนินการ: {auditActorLabel(entry.actor_user_id, workspaceId)}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Disclosure>
  );
}
