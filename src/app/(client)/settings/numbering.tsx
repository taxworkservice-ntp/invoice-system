import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, Lock, LockOpen, ShieldCheck } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { useAuth, useWorkspaceRole } from "../../../hooks/useAuth";
import { useDevMode } from "../../../hooks/useDevMode";
import { useYearEra } from "../../../components/YearEraProvider";
import { AppShell } from "../../../components/layout/AppShell";
import { SectionCard } from "../../../components/ui/SectionCard";
import { Button } from "../../../components/ui/Button";
import { SaveBar } from "../../../components/ui/SaveBar";
import { Input } from "../../../components/ui/Input";
import { DateInput } from "../../../components/ui/DateInput";
import { Modal } from "../../../components/ui/Modal";
import { StatusPill } from "../../../components/ui/StatusPill";
import { SettingsPageSkeleton } from "./_components/SettingsSkeleton";
import { useToast } from "../../../hooks/useToast";
import { DOC_TYPE_LABELS, DOC_TYPE_NOTES } from "../../../constants";
import { SettingsTabs } from "./_components/SettingsTabs";
import type { DocNumberSequence, DocumentType } from "../../../types";
import {
  buildNumberingDiff,
  hasNumberingChanges,
  toNumberingDraft,
  type NumberingDraft,
} from "../../../lib/numberingDiff";
import {
  NumberingChangeConfirmModal,
  type NumberingSamplePreviews,
} from "../../../components/settings/NumberingChangeConfirmModal";
import { Disclosure } from "../../../components/settings/Disclosure";
import { NumberingAuditHistory } from "../../../components/settings/NumberingAuditHistory";
import {
  eraLabel,
  formatDocNumberSample,
  formatOption,
  RESET_LABELS,
} from "../../../lib/docNumberFormat";

const DOC_TYPES: DocumentType[] = [
  "quotation",
  "invoice",
  "billing_note",
  "receipt",
  "delivery_note",
  "credit_note",
  "debit_note",
];

function toDraftMap(rows: Record<string, DocNumberSequence>) {
  const map: Partial<Record<DocumentType, NumberingDraft>> = {};
  for (const docType of DOC_TYPES) {
    const row = rows[docType];
    map[docType] = row
      ? toNumberingDraft(row)
      : {
          doc_type: docType,
          prefix: "",
          start_sequence: 1,
        };
  }
  return map;
}

function ReadOnlyFormatSummary({
  sequence,
  showSample = true,
}: {
  sequence?: DocNumberSequence;
  showSample?: boolean;
}) {
  if (!sequence) {
    return <span className="text-label text-ink-400">—</span>;
  }
  const option = formatOption(sequence.format_preset);
  const resetLabel = RESET_LABELS[sequence.reset_period] ?? sequence.reset_period;
  const sample = formatDocNumberSample(
    sequence.format_preset,
    sequence.seq_padding,
    sequence.number_era,
    sequence.prefix || "INV",
  );
  return (
    <div className="space-y-0.5">
      <div className="text-label font-medium text-ink-700">
        {option?.label ?? sequence.format_preset}
      </div>
      <div className="text-label text-ink-500">
        {sequence.seq_padding} หลัก · {eraLabel(sequence.number_era)} · {resetLabel}
      </div>
      {showSample ? (
        <div className="break-all font-mono text-label text-ink-600">{sample}</div>
      ) : null}
    </div>
  );
}

export default function SettingsNumberingPage() {
  const { profile, clientProfile, setClientProfile } = useAuth();
  const { workspaceUserId, isWorkspaceOwner, loading: workspaceLoading } = useWorkspaceRole();
  const { isDevMode } = useDevMode();
  const era = useYearEra();
  const workspaceId = workspaceUserId ?? profile?.id;
  const [sequences, setSequences] = useState<Record<string, DocNumberSequence>>({});
  const [baseline, setBaseline] = useState<Record<string, DocNumberSequence>>({});
  const [editing, setEditing] = useState(false);
  const [exitConfirmOpen, setExitConfirmOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [changeReason, setChangeReason] = useState("");
  const [confirmWord, setConfirmWord] = useState("");
  const [devEffectiveDate, setDevEffectiveDate] = useState("");
  const [bulkStartSequence, setBulkStartSequence] = useState(1);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [auditRefreshKey, setAuditRefreshKey] = useState(0);
  const toast = useToast();
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  useEffect(() => {
    if (!workspaceId) return;
    setLoading(true);
    supabase
      .from("doc_number_sequences")
      .select("*")
      .eq("user_id", workspaceId)
      .then(({ data }) => {
        const map: Record<string, DocNumberSequence> = {};
        for (const seq of (data || []) as DocNumberSequence[]) {
          map[seq.doc_type] = { ...seq, start_sequence: seq.start_sequence ?? 1 };
        }
        setSequences(map);
        setBaseline(map);
        setLoading(false);
      });
  }, [workspaceId]);

  useEffect(() => {
    setDevEffectiveDate(clientProfile?.dev_effective_date || "");
  }, [clientProfile?.dev_effective_date]);

  function getPrefix(docType: DocumentType): string {
    return sequences[docType]?.prefix || "";
  }

  function getStartSequence(docType: DocumentType): number {
    return sequences[docType]?.start_sequence ?? 1;
  }

  function clearStatusOnEdit() {
    setSuccess("");
    setError("");
  }

  function setPrefix(docType: DocumentType, value: string) {
    clearStatusOnEdit();
    setSequences((prev) => ({
      ...prev,
      [docType]: {
        ...prev[docType],
        doc_type: docType,
        prefix: value,
        start_sequence: prev[docType]?.start_sequence ?? 1,
      } as DocNumberSequence,
    }));
  }

  function setStartSequence(docType: DocumentType, value: string) {
    clearStatusOnEdit();
    const parsed = Math.max(1, Math.floor(Number(value) || 1));
    setSequences((prev) => ({
      ...prev,
      [docType]: {
        ...prev[docType],
        doc_type: docType,
        start_sequence: parsed,
      } as DocNumberSequence,
    }));
  }

  function applyStartSequenceToAll() {
    clearStatusOnEdit();
    const parsed = Math.max(1, Math.floor(Number(bulkStartSequence) || 1));
    setBulkStartSequence(parsed);
    setSequences((prev) => {
      const next = { ...prev };
      for (const docType of DOC_TYPES) {
        next[docType] = {
          ...next[docType],
          doc_type: docType,
          start_sequence: parsed,
        } as DocNumberSequence;
      }
      return next;
    });
  }

  const changes = useMemo(
    () => buildNumberingDiff(toDraftMap(baseline), toDraftMap(sequences)),
    [baseline, sequences],
  );

  const changeByType = useMemo(() => {
    const map: Partial<Record<DocumentType, (typeof changes)[number]>> = {};
    for (const change of changes) map[change.docType] = change;
    return map;
  }, [changes]);

  const samplePreviews = useMemo(() => {
    const previews: NumberingSamplePreviews = {};
    for (const change of changes) {
      const saved = baseline[change.docType];
      const draft = sequences[change.docType];
      const format = saved?.format_preset ?? "year_month";
      const padding = saved?.seq_padding ?? 4;
      const sampleEra = saved?.number_era ?? era;
      const beforePrefix = saved?.prefix?.trim() || "";
      const afterPrefix = draft?.prefix?.trim() || "";
      previews[change.docType] = {
        before:
          saved && beforePrefix
            ? formatDocNumberSample(format, padding, sampleEra, beforePrefix)
            : null,
        after: afterPrefix ? formatDocNumberSample(format, padding, sampleEra, afterPrefix) : null,
      };
    }
    return previews;
  }, [changes, baseline, sequences, era]);

  const savedDevEffectiveDate = clientProfile?.dev_effective_date || "";
  const devDateChanged = isDevMode && devEffectiveDate !== savedDevEffectiveDate;
  const hasUnsavedEdits = changes.length > 0 || devDateChanged;

  function buildLiveSample(docType: DocumentType): string {
    const prefix = getPrefix(docType).trim();
    if (!prefix) return "—";
    const saved = baseline[docType];
    const format = saved?.format_preset ?? "year_month";
    const padding = saved?.seq_padding ?? 4;
    const sampleEra = saved?.number_era ?? era;
    return formatDocNumberSample(format, padding, sampleEra, prefix);
  }

  function validateDraft() {
    for (const docType of DOC_TYPES) {
      if (!getPrefix(docType).trim()) {
        throw new Error("กรุณาระบุคำนำหน้าให้ครบทุกประเภทเอกสาร");
      }
      const startSequence = getStartSequence(docType);
      if (!Number.isInteger(startSequence) || startSequence < 1) {
        throw new Error("ลำดับเริ่มต้นต้องเป็นตัวเลขตั้งแต่ 1 ขึ้นไป");
      }
    }
  }

  function handleStartEditing() {
    clearStatusOnEdit();
    setEditing(true);
  }

  function handleDiscard() {
    setSequences(baseline);
    setDevEffectiveDate(clientProfile?.dev_effective_date || "");
    setSuccess("");
    setError("");
  }

  function exitEditMode() {
    handleDiscard();
    setConfirmOpen(false);
    setExitConfirmOpen(false);
    setChangeReason("");
    setConfirmWord("");
    setEditing(false);
  }

  function handleRequestExitEdit() {
    if (saving) return;
    if (hasUnsavedEdits) {
      setExitConfirmOpen(true);
      return;
    }
    exitEditMode();
  }

  function handleRequestSave() {
    setError("");
    setSuccess("");
    try {
      validateDraft();
      if (!hasNumberingChanges(changes)) {
        toast.info("ไม่มีการเปลี่ยนแปลง");
        return;
      }
      setChangeReason("");
      setConfirmWord("");
      setConfirmOpen(true);
    } catch (err: any) {
      const msg = err.message || "เกิดข้อผิดพลาด";
      setError(msg);
      toast.error(msg);
    }
  }

  async function handleConfirmedSave() {
    if (!workspaceId) return;
    if (changeReason.trim().length < 5 || confirmWord.trim() !== "ยืนยัน") return;

    setSaving(true);
    setError("");
    setSuccess("");

    try {
      validateDraft();

      const rows = DOC_TYPES.map((docType) => ({
        doc_type: docType,
        prefix: getPrefix(docType).trim(),
        start_sequence: getStartSequence(docType),
      }));

      const { data, error: saveError } = await supabase.rpc("save_doc_number_sequences", {
        p_workspace_user_id: workspaceId,
        p_rows: rows,
        p_reason: changeReason.trim(),
      });
      if (saveError) throw saveError;

      if (isDevMode) {
        const { error: devError } = await supabase
          .from("client_profiles")
          .update({ dev_effective_date: devEffectiveDate || null })
          .eq("user_id", workspaceId);
        if (devError) throw devError;
        setClientProfile((prev) =>
          prev ? { ...prev, dev_effective_date: devEffectiveDate || null } : prev,
        );
      }

      const map: Record<string, DocNumberSequence> = {};
      for (const seq of (data || []) as DocNumberSequence[]) {
        map[seq.doc_type] = { ...seq, start_sequence: seq.start_sequence ?? 1 };
      }
      if (Object.keys(map).length > 0) {
        setSequences(map);
        setBaseline(map);
      } else {
        setBaseline(sequences);
      }

      setConfirmOpen(false);
      setChangeReason("");
      setConfirmWord("");
      setEditing(false);
      setSuccess("บันทึกสำเร็จ");
      setAuditRefreshKey((key) => key + 1);
      toast.success("บันทึกเลขที่เอกสารสำเร็จ");
    } catch (err: any) {
      const msg = err.message || "เกิดข้อผิดพลาด";
      setError(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  }

  if (loading)
    return (
      <AppShell width="form" title="ตั้งค่า > เลขที่เอกสาร">
        <SettingsPageSkeleton />
      </AppShell>
    );

  if (!workspaceLoading && !isWorkspaceOwner) {
    return (
      <AppShell width="form" title="ตั้งค่า > เลขที่เอกสาร">
        <div className="space-y-4">
          <SettingsTabs activePath="/settings/numbering" />
          <SectionCard
            title="เฉพาะเจ้าของ"
            description="การเปลี่ยนเลขที่เอกสารต้องทำโดยเจ้าของพื้นที่ทำงานเท่านั้น"
          >
            <p className="text-body leading-6 text-ink-600">
              เฉพาะเจ้าของพื้นที่ทำงานเท่านั้นที่ดูและแก้ไขเลขที่เอกสารได้ หากต้องการเปลี่ยน
              โปรดติดต่อเจ้าของพื้นที่ทำงาน
            </p>
          </SectionCard>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell width="form" title="ตั้งค่า > เลขที่เอกสาร">
      <div className="space-y-4">
        <SettingsTabs activePath="/settings/numbering" />

        <SectionCard
          title="เลขที่เอกสาร"
          description="กำหนดคำนำหน้าของเอกสารใหม่ — รูปแบบเลขที่และปีในเลขดูแลโดยผู้ดูแลระบบ"
          icon={
            editing ? (
              <LockOpen className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Lock className="h-5 w-5" aria-hidden="true" />
            )
          }
          titleRight={
            <span aria-live="polite">
              <StatusPill
                label={editing ? "กำลังแก้ไข" : "ล็อกอยู่"}
                tone={editing ? "warning" : "neutral"}
                dot={editing}
                icon={editing ? undefined : <Lock className="h-3 w-3" aria-hidden="true" />}
              />
            </span>
          }
        >
          {!editing ? (
            <div className="space-y-4">
              <div className="flex items-start gap-2 rounded-control border border-line-faint bg-paper-field p-3">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-ink-400" aria-hidden="true" />
                <p className="text-label leading-relaxed text-ink-600">
                  ระบบล็อกเลขที่เอกสารไว้เป็นค่าเริ่มต้น
                  เพื่อให้เลขเอกสารต่อเนื่องและตรวจสอบย้อนหลังได้ —
                  การแก้ไขมีผลกับเอกสารใหม่เท่านั้น เลขของเอกสารที่ออกแล้วจะไม่ถูกเปลี่ยน
                </p>
              </div>

              {success ? (
                <div
                  role="status"
                  className="flex items-start gap-2 rounded-control border border-success-border bg-success-soft p-3 text-label leading-relaxed text-success-text"
                >
                  <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{success} — เอกสารใหม่จะใช้เลขที่ตามการตั้งค่าล่าสุด</span>
                </div>
              ) : null}

              <ul className="space-y-2.5">
                {DOC_TYPES.map((docType) => {
                  const sequence = sequences[docType];
                  const prefix = sequence?.prefix?.trim() || "";
                  const note = DOC_TYPE_NOTES[docType];
                  return (
                    <li
                      key={docType}
                      className="rounded-control border border-card-border bg-paper-field p-3 sm:p-4"
                    >
                      <div className="grid gap-3 sm:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)_minmax(0,1.5fr)] sm:items-start sm:gap-4">
                        <div className="min-w-0">
                          <div className="text-body font-medium text-ink-900">
                            {DOC_TYPE_LABELS[docType].th}
                          </div>
                          {note ? (
                            <p className="mt-0.5 text-label leading-snug text-ink-500">{note}</p>
                          ) : null}
                        </div>
                        <div className="min-w-0">
                          <div className="text-label font-medium text-ink-500">คำนำหน้า</div>
                          <div className="mt-1">
                            {prefix ? (
                              <code className="inline-flex max-w-full items-center break-all rounded-control border border-line bg-white px-2.5 py-1 font-mono text-body text-ink-900">
                                {prefix}
                              </code>
                            ) : (
                              <span className="text-body text-ink-400">ยังไม่ได้ตั้งค่า</span>
                            )}
                          </div>
                        </div>
                        <div className="min-w-0 sm:border-l sm:border-line-faint sm:pl-4">
                          <div className="text-label font-medium text-ink-500">
                            รูปแบบเลขที่ (ดูแลโดยผู้ดูแลระบบ)
                          </div>
                          <div className="mt-1">
                            <ReadOnlyFormatSummary sequence={sequence} />
                          </div>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>

              <div className="flex flex-col gap-3 border-t border-line-faint pt-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <p className="text-label font-medium text-ink-700">
                    แก้ไขคำนำหน้าเฉพาะเมื่อจำเป็น
                  </p>
                  <p className="text-label leading-relaxed text-ink-500">
                    เช่น ตั้งคำนำหน้าผิดตอนเริ่มต้น หรือเปลี่ยนชื่อธุรกิจ —
                    มีผลกับเอกสารใหม่เท่านั้น และต้องระบุเหตุผลพร้อมยืนยันก่อนบันทึก
                  </p>
                </div>
                <Button
                  type="button"
                  onClick={handleStartEditing}
                  className="w-full shrink-0 justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 sm:w-auto"
                >
                  <LockOpen className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  ปลดล็อกเพื่อแก้ไข
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div
                role="note"
                className="flex items-start gap-2 rounded-control border border-warning-border bg-warning-soft p-3 text-label leading-relaxed text-warning-text"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <p>
                  การแก้ไขมีผลกับเอกสารใหม่เท่านั้น — เลขของเอกสารที่ออกแล้วจะไม่ถูกเปลี่ยน
                  และการบันทึกต้องระบุเหตุผลพร้อมพิมพ์ “ยืนยัน”
                </p>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-label leading-relaxed text-ink-500">
                  แก้ไขคำนำหน้าแต่ละประเภทเอกสาร — รูปแบบเลขที่ยังดูแลโดยผู้ดูแลระบบ
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={handleRequestExitEdit}
                  disabled={saving}
                  className="w-full shrink-0 justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 sm:w-auto"
                >
                  ออกจากการแก้ไข
                </Button>
              </div>

              <div className="rounded-control border border-card-border bg-white">
                <table className="block w-full text-label sm:table">
                  <thead className="hidden sm:table-header-group">
                    <tr className="border-b border-card-border text-ink-500">
                      <th scope="col" className="py-2 pl-3 pr-2 text-left font-medium">
                        ประเภทเอกสาร
                      </th>
                      <th scope="col" className="py-2 pr-2 text-left font-medium">
                        คำนำหน้า
                      </th>
                      <th scope="col" className="py-2 pr-3 text-left font-medium">
                        รูปแบบเลขที่ (ดูแลโดยผู้ดูแลระบบ)
                      </th>
                    </tr>
                  </thead>
                  <tbody className="block sm:table-row-group">
                    {DOC_TYPES.map((docType) => {
                      const saved = baseline[docType];
                      const changed = changeByType[docType];
                      const note = DOC_TYPE_NOTES[docType];
                      return (
                        <tr
                          key={docType}
                          className="block border-b border-line-faint p-3 last:border-b-0 sm:table-row sm:p-0"
                        >
                          <td className="block pb-2 sm:table-cell sm:py-3 sm:pl-3 sm:pr-2 sm:align-top">
                            <div className="text-body font-medium text-ink-900">
                              {DOC_TYPE_LABELS[docType].th}
                            </div>
                            {note ? (
                              <p className="mt-0.5 text-label leading-snug text-ink-500">{note}</p>
                            ) : null}
                          </td>
                          <td className="block pb-2 sm:table-cell sm:py-3 sm:pr-2 sm:align-top">
                            <label
                              htmlFor={`numbering-prefix-${docType}`}
                              className="mb-1 block text-label font-medium text-ink-600 sm:hidden"
                            >
                              คำนำหน้า
                            </label>
                            <Input
                              id={`numbering-prefix-${docType}`}
                              aria-label={`คำนำหน้า ${DOC_TYPE_LABELS[docType].th}`}
                              value={getPrefix(docType)}
                              onChange={(e) => setPrefix(docType, e.target.value)}
                              placeholder="เช่น INV"
                              className="font-mono text-label"
                            />
                            <div className="mt-1.5 space-y-1 text-label">
                              <div className="text-ink-500">
                                ตัวอย่างเลขถัดไป:{" "}
                                <span className="break-all font-mono text-ink-800">
                                  {buildLiveSample(docType)}
                                </span>
                              </div>
                              {changed ? (
                                <div className="space-y-0.5 rounded-control border border-primary-border bg-primary-soft px-2 py-1.5">
                                  {changed.changes.map((field) => (
                                    <div
                                      key={field.field}
                                      className="flex flex-wrap items-baseline gap-1 text-primary-deep"
                                    >
                                      <span className="font-medium">{field.label}:</span>
                                      <span className="break-all font-mono">{field.before}</span>
                                      <span aria-hidden="true">→</span>
                                      <span className="break-all font-mono font-medium">
                                        {field.after}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              ) : null}
                            </div>
                          </td>
                          <td className="block sm:table-cell sm:py-3 sm:pr-3 sm:align-top">
                            <div className="mb-1 text-label font-medium text-ink-500 sm:hidden">
                              รูปแบบเลขที่ (ดูแลโดยผู้ดูแลระบบ)
                            </div>
                            <ReadOnlyFormatSummary sequence={saved} showSample={false} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {isDevMode && (
                <Disclosure
                  id="numbering-dev-tools"
                  title="เครื่องมือนักพัฒนา"
                  description="ตัวเลือกสำหรับทดสอบเลขที่เอกสารและการออกเอกสาร — มีผลเฉพาะโหมดพัฒนา"
                  badge={<StatusPill label="DEV" tone="warning" />}
                >
                  <div className="space-y-4">
                    <div className="rounded-control border border-warning-border bg-warning-soft p-3">
                      <div className="grid gap-2 sm:grid-cols-[minmax(0,240px)_auto] sm:items-end">
                        <DateInput
                          id="devEffectiveDate"
                          label="วันที่ทำธุรกิจแบบคงที่ (DEV)"
                          value={devEffectiveDate}
                          onChange={(event) => {
                            clearStatusOnEdit();
                            setDevEffectiveDate(event.target.value);
                          }}
                          className="min-h-11 md:min-h-0"
                        />
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => {
                            clearStatusOnEdit();
                            setDevEffectiveDate("");
                          }}
                          disabled={!devEffectiveDate || saving}
                          className="justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                        >
                          ล้างวันที่คงที่
                        </Button>
                      </div>
                      <p className="mt-2 text-label leading-relaxed text-warning-text">
                        ใช้เป็นวันที่เริ่มมีผล/ชำระเริ่มต้นของเอกสารเท่านั้น —
                        เวลาที่บันทึกในประวัติยังเป็นเวลาจริง
                      </p>
                    </div>

                    <div className="grid gap-2 sm:grid-cols-[minmax(0,240px)_auto] sm:items-end">
                      <Input
                        id="bulkStartSequence"
                        label="ตั้ง Start at ให้ทุกเอกสาร"
                        type="number"
                        min={1}
                        step={1}
                        value={bulkStartSequence}
                        onChange={(event) => {
                          clearStatusOnEdit();
                          setBulkStartSequence(
                            Math.max(1, Math.floor(Number(event.target.value) || 1)),
                          );
                        }}
                        className="border-warning-border bg-white font-mono"
                      />
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={applyStartSequenceToAll}
                        disabled={saving}
                        className="justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                      >
                        ใช้กับทุกเอกสาร
                      </Button>
                    </div>

                    <div>
                      <div className="mb-1 text-label font-medium text-ink-600">
                        Start at รายประเภทเอกสาร
                      </div>
                      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {DOC_TYPES.map((docType) => (
                          <Input
                            key={docType}
                            id={`start-sequence-${docType}`}
                            label={DOC_TYPE_LABELS[docType].th}
                            aria-label={`Start at ${DOC_TYPE_LABELS[docType].th}`}
                            type="number"
                            min={1}
                            step={1}
                            value={getStartSequence(docType)}
                            onChange={(e) => setStartSequence(docType, e.target.value)}
                            className="font-mono text-label"
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                </Disclosure>
              )}
            </div>
          )}
        </SectionCard>

        {editing && (
          <SaveBar
            tone={error ? "error" : changes.length > 0 ? "dirty" : success ? "success" : "muted"}
            label={
              error ||
              (changes.length > 0
                ? `มีการเปลี่ยนแปลง ${changes.length} ประเภทเอกสาร`
                : success || "บันทึกครั้งเดียวใช้ได้กับทุกประเภทเอกสาร")
            }
            onSave={handleRequestSave}
            saving={saving}
            disabled={!hasUnsavedEdits}
            saveLabel="บันทึกทั้งหมด"
            onDiscard={changes.length > 0 && !saving ? handleDiscard : undefined}
          />
        )}

        <NumberingAuditHistory workspaceId={workspaceId} refreshKey={auditRefreshKey} />

        <Modal
          open={exitConfirmOpen}
          onClose={() => {
            if (!saving) setExitConfirmOpen(false);
          }}
          title="ออกจากการแก้ไข"
          size="md"
        >
          <div className="space-y-4">
            <p className="text-body leading-6 text-ink-600">
              มีการแก้ไขที่ยังไม่ได้บันทึก หากออกจากการแก้ไข
              การเปลี่ยนแปลงทั้งหมดจะถูกละทิ้งและกลับไปใช้ค่าที่บันทึกไว้
            </p>
            <div className="flex flex-col-reverse gap-2 border-t border-card-border pt-3 sm:flex-row sm:justify-end">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setExitConfirmOpen(false)}
                disabled={saving}
                className="justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
              >
                แก้ไขต่อ
              </Button>
              <Button
                type="button"
                variant="danger"
                onClick={exitEditMode}
                disabled={saving}
                className="justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
              >
                ทิ้งการแก้ไข
              </Button>
            </div>
          </div>
        </Modal>

        <NumberingChangeConfirmModal
          open={confirmOpen}
          changes={changes}
          reason={changeReason}
          confirmWord={confirmWord}
          saving={saving}
          samplePreviews={samplePreviews}
          error={error}
          onReasonChange={setChangeReason}
          onConfirmWordChange={setConfirmWord}
          onCancel={() => {
            if (saving) return;
            setConfirmOpen(false);
            setChangeReason("");
            setConfirmWord("");
          }}
          onConfirm={handleConfirmedSave}
        />
      </div>
    </AppShell>
  );
}
