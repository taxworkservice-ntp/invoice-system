import { SegmentedControl } from "../../../../../components/ui/SegmentedControl";
import { TERMS_DOC_TYPES } from "../../../../../lib/terms";
import { DOC_VISIBILITY_TYPES } from "./constants";

interface TermsSettingsProps {
  termsByType: Record<string, string>;
  termsTab: string;
  savedTermsByType: Record<string, string> | null;
  legacyTerms: string | null | undefined;
  onTermsTabChange: (tab: string) => void;
  onTermsChange: (value: string) => void;
}

export function TermsSettings({
  termsByType,
  termsTab,
  savedTermsByType,
  legacyTerms,
  onTermsTabChange,
  onTermsChange,
}: TermsSettingsProps) {
  const termsTypes = DOC_VISIBILITY_TYPES.filter((t) =>
    (TERMS_DOC_TYPES as readonly string[]).includes(t.key),
  );
  const currentLabel = DOC_VISIBILITY_TYPES.find((t) => t.key === termsTab)?.label || termsTab;

  const termsTabs = termsTypes.map((t) => {
    const savedText = (savedTermsByType?.[t.key] ?? "").trim();
    const draftText = (termsByType[t.key] ?? "").trim();
    const hasContent = Boolean(savedText || draftText);
    return {
      value: t.key,
      label: (
        <span className="inline-flex items-center gap-1.5">
          {t.label}
          {hasContent ? (
            <>
              <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
              <span className="sr-only"> (มีข้อความแล้ว)</span>
            </>
          ) : null}
        </span>
      ),
    };
  });

  const lines =
    termsByType[termsTab]
      ?.split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean) ?? [];
  const showLegacyNote = !(termsTab in termsByType) && Boolean((legacyTerms || "").trim());

  return (
    <div>
      <h4 className="text-body font-semibold text-ink-900">หมายเหตุ (REMARK)</h4>
      <p className="mt-0.5 text-label leading-relaxed text-ink-400">
        ข้อความท้ายเอกสารแยกตามประเภท — พิมพ์หนึ่งบรรทัดต่อหนึ่งข้อ เหนือรายละเอียดการชำระเงิน
        เว้นว่างไว้หากประเภทนั้นไม่ต้องการแสดง
      </p>

      <SegmentedControl
        options={termsTabs}
        value={termsTab}
        onChange={onTermsTabChange}
        ariaLabel="เลือกประเภทเอกสารสำหรับหมายเหตุ"
        tone="primary"
        className="mt-3 w-full"
      />

      <textarea
        aria-label={`หมายเหตุสำหรับ${currentLabel}`}
        aria-describedby="terms-status"
        value={termsByType[termsTab] ?? ""}
        onChange={(e) => onTermsChange(e.target.value)}
        rows={4}
        placeholder="เว้นว่าง = ไม่แสดงหมายเหตุท้ายเอกสารประเภทนี้"
        className="mt-3 w-full resize-none rounded-control border border-card-border bg-white px-3 py-2 text-body text-ink-900 placeholder:text-ink-400 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
      />
      <p id="terms-status" className="mt-1 text-label text-ink-400">
        {currentLabel}
        {lines.length > 0 ? ` — ${lines.length} ข้อ` : " — ไม่พิมพ์เงื่อนไข"}
        {showLegacyNote ? " (ยังไม่กำหนด — ใช้ข้อความกลางเดิมอยู่)" : ""}
      </p>
    </div>
  );
}
