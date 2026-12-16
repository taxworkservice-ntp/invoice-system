import { RotateCcw } from "lucide-react";
import { Disclosure } from "../../../../../components/settings/Disclosure";
import { Button } from "../../../../../components/ui/Button";
import { Input, Select } from "../../../../../components/ui/Input";
import { SegmentedControl } from "../../../../../components/ui/SegmentedControl";
import { StatusPill } from "../../../../../components/ui/StatusPill";
import { FontPreviewChip } from "../../../../../components/ui/FontPreviewChip";
import {
  CLASSIC_V2_BASE_FONT_PT,
  CLASSIC_V2_CUSTOM_PT_PREFIX,
  CLASSIC_V2_DEFAULT_SECTION_SCALES,
  CLASSIC_V2_FONT_SCALE_OPTIONS,
  CLASSIC_V2_ITEMS_TABLE_ROWS,
  CLASSIC_V2_MAX_FONT_PT,
  CLASSIC_V2_MIN_FONT_PT,
  CLASSIC_V2_SECTION_FONT_KEYS,
  CLASSIC_V2_SECTION_INHERIT,
  CLASSIC_V2_SECTION_PARENT_LABELS,
  CLASSIC_V2_SECTION_SUB_ROWS,
  CLASSIC_V2_TYPE_FONT_KEYS,
  CLASSIC_V2_TYPE_GLOBAL_KEY,
  getClassicV2EffectiveFontScaleMult,
  getClassicV2EffectiveSectionScaleMult,
  getClassicV2FontScaleMult,
  getClassicV2SectionScaleMult,
  type ClassicV2SectionFontKey,
} from "../../../../../constants";
import { DOC_VISIBILITY_TYPES } from "./constants";

const FONT_CUSTOM = "__custom__";

/** Human label for any font-scale value — presets use their pt label, custom pt shows the number. */
function fontScaleLabel(value: string): string {
  if (value.startsWith(CLASSIC_V2_CUSTOM_PT_PREFIX)) {
    return `${value.slice(CLASSIC_V2_CUSTOM_PT_PREFIX.length)}pt`;
  }
  return CLASSIC_V2_FONT_SCALE_OPTIONS.find((opt) => opt.value === value)?.label || value;
}

function ScaleRow({
  label,
  value,
  onSet,
  indent = false,
  inheritOptionLabel,
}: {
  label: string;
  value: string;
  onSet: (v: string) => void;
  indent?: boolean;
  inheritOptionLabel?: string;
}) {
  return (
    <div
      className={`flex flex-col gap-2 py-1.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4 ${
        indent ? "sm:pl-6" : ""
      }`}
    >
      <span className={`text-label ${indent ? "text-ink-500" : "text-ink-600"}`}>{label}</span>
      <div className="w-full sm:w-[280px] sm:shrink-0">
        <FontScaleControl
          value={value}
          onChange={onSet}
          allowInherit
          inheritOptionLabel={inheritOptionLabel}
          ariaLabel={label}
        />
      </div>
    </div>
  );
}

/**
 * Full-width per-section scale rows: sub-groups (ตารางรายการ, header/totals
 * refinements) render indented beneath their parent row.
 */
function SectionScaleEditor({
  getValue,
  setValue,
  inheritOptionLabel,
  subInheritLabels,
  termsInheritLabel,
}: {
  getValue: (key: ClassicV2SectionFontKey) => string;
  setValue: (key: string, v: string) => void;
  inheritOptionLabel?: string;
  subInheritLabels?: { header?: string; totals?: string };
  /** "ตามลายเซ็น/ท้ายเอกสาร (7.5pt)" — the terms slot inherits the footer. */
  termsInheritLabel?: string;
}) {
  const rowProps = { inheritOptionLabel };
  const subRow = (parent: "header" | "totals") => {
    const rows = CLASSIC_V2_SECTION_SUB_ROWS[parent];
    if (!rows?.length) return null;
    return (
      <div className="mt-0.5 space-y-0.5">
        {rows.map((row) => (
          <ScaleRow
            key={row.key}
            indent
            label={row.label}
            value={getValue(row.key)}
            onSet={(v) => setValue(row.key, v)}
            inheritOptionLabel={
              subInheritLabels?.[parent] || `ตาม${CLASSIC_V2_SECTION_PARENT_LABELS[parent]}`
            }
          />
        ))}
      </div>
    );
  };
  return (
    <div className="divide-y divide-line-faint">
      <div className="py-1.5">
        <ScaleRow
          label="ส่วนหัว (ชื่อบริษัท/ลูกค้า)"
          value={getValue("header")}
          onSet={(v) => setValue("header", v)}
          {...rowProps}
        />
        {subRow("header")}
      </div>
      <div className="py-1.5">
        <p className="text-label font-semibold text-ink-500">ตารางรายการ</p>
        <div className="mt-0.5 space-y-0.5">
          {CLASSIC_V2_ITEMS_TABLE_ROWS.map((row) => (
            <ScaleRow
              key={row.key}
              indent
              label={row.label}
              value={getValue(row.key)}
              onSet={(v) => setValue(row.key, v)}
              {...rowProps}
            />
          ))}
        </div>
        <p className="mt-1 text-label leading-snug text-ink-400">
          โหมดแบบอ้างอิง (ตารางใบส่งของ) ใช้ขนาด “ตัวเลข/จำนวน” กับ “หัวตาราง/คอลัมน์” —
          ตารางนั้นไม่มีคอลัมน์คำอธิบายสินค้า
        </p>
      </div>
      <div className="py-1.5">
        <ScaleRow
          label="ยอดรวม"
          value={getValue("totals")}
          onSet={(v) => setValue("totals", v)}
          {...rowProps}
        />
        {subRow("totals")}
      </div>
      <div className="py-1.5">
        <ScaleRow
          label="หมายเหตุ (REMARK)"
          value={getValue("terms")}
          onSet={(v) => setValue("terms", v)}
          inheritOptionLabel={termsInheritLabel || rowProps.inheritOptionLabel}
        />
      </div>
      <ScaleRow
        label="ลายเซ็น/ท้ายเอกสาร"
        value={getValue("footer")}
        onSet={(v) => setValue("footer", v)}
        {...rowProps}
      />
      <ScaleRow
        label="ป้ายภาษาอังกฤษ (ใต้ข้อความไทย)"
        value={getValue("en")}
        onSet={(v) => setValue("en", v)}
        {...rowProps}
      />
    </div>
  );
}

/**
 * Font-size control used by every row of the scale panel: pt-labeled presets,
 * optional custom exact-pt input, and a live size chip.
 */
function FontScaleControl({
  value,
  onChange,
  allowInherit,
  showChip = false,
  ariaLabel,
  inheritOptionLabel = "ตามขนาดหลัก",
}: {
  value: string;
  onChange: (v: string) => void;
  allowInherit: boolean;
  showChip?: boolean;
  ariaLabel: string;
  /** Text for the "inherit" option — always state what it resolves to. */
  inheritOptionLabel?: string;
}) {
  const isCustom = value.startsWith(CLASSIC_V2_CUSTOM_PT_PREFIX);
  const mult = getClassicV2FontScaleMult(value);
  return (
    <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1">
        <Select
          aria-label={ariaLabel}
          value={isCustom ? FONT_CUSTOM : value}
          onChange={(e) => {
            const v = e.target.value;
            if (v === FONT_CUSTOM) {
              const pt = Math.min(
                CLASSIC_V2_MAX_FONT_PT,
                Math.max(CLASSIC_V2_MIN_FONT_PT, mult * CLASSIC_V2_BASE_FONT_PT),
              );
              onChange(`${CLASSIC_V2_CUSTOM_PT_PREFIX}${pt}`);
            } else {
              onChange(v);
            }
          }}
        >
          {allowInherit && <option value={CLASSIC_V2_SECTION_INHERIT}>{inheritOptionLabel}</option>}
          {CLASSIC_V2_FONT_SCALE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
          <option value={FONT_CUSTOM}>ขนาดเอง…</option>
        </Select>
        {isCustom && (
          <div className="mt-1 flex items-center gap-1.5">
            <div className="w-24">
              <Input
                type="number"
                aria-label={`${ariaLabel} — ขนาดกำหนดเอง (pt)`}
                min={CLASSIC_V2_MIN_FONT_PT}
                max={CLASSIC_V2_MAX_FONT_PT}
                step={0.5}
                value={parseFloat(value.slice(CLASSIC_V2_CUSTOM_PT_PREFIX.length)) || ""}
                onChange={(e) => {
                  const n = parseFloat(e.target.value);
                  if (Number.isFinite(n)) {
                    const clamped = Math.min(
                      CLASSIC_V2_MAX_FONT_PT,
                      Math.max(CLASSIC_V2_MIN_FONT_PT, n),
                    );
                    onChange(`${CLASSIC_V2_CUSTOM_PT_PREFIX}${clamped}`);
                  }
                }}
                className="text-right"
              />
            </div>
            <span className="text-label text-ink-400">
              pt ({CLASSIC_V2_MIN_FONT_PT}–{CLASSIC_V2_MAX_FONT_PT})
            </span>
          </div>
        )}
      </div>
      {showChip && <FontPreviewChip mult={mult} />}
    </div>
  );
}

interface FontScaleSettingsProps {
  pdfTemplate: "modern" | "classic_v2";
  classicV2FontScale: string;
  classicV2SectionScales: Record<ClassicV2SectionFontKey, string>;
  classicV2TypeScales: Record<string, Record<string, string>>;
  scaleTab: string;
  onScaleTabChange: (tab: string) => void;
  onFontScaleChange: (value: string) => void;
  onSectionScalesChange: (next: Record<ClassicV2SectionFontKey, string>) => void;
  onTypeScalesChange: (next: Record<string, Record<string, string>>) => void;
}

export function FontScaleSettings({
  pdfTemplate,
  classicV2FontScale,
  classicV2SectionScales,
  classicV2TypeScales,
  scaleTab,
  onScaleTabChange,
  onFontScaleChange,
  onSectionScalesChange,
  onTypeScalesChange,
}: FontScaleSettingsProps) {
  const visibleTypeEntries = DOC_VISIBILITY_TYPES.filter((t) =>
    (CLASSIC_V2_TYPE_FONT_KEYS as string[]).includes(t.key),
  );
  const scaleTabs = [
    { value: "default", label: "ค่าเริ่มต้น (ทุกประเภท)" },
    ...visibleTypeEntries.map((t) => ({ value: t.key, label: t.label })),
  ];
  const selectedTypeLabel = DOC_VISIBILITY_TYPES.find((t) => t.key === scaleTab)?.label || scaleTab;

  // Live specimen preview: effective size per section for the active tab.
  const isDefaultScaleTab = scaleTab === "default";
  const tabTypeScales = isDefaultScaleTab ? undefined : classicV2TypeScales[scaleTab];
  const specimenGlobalMult = isDefaultScaleTab
    ? getClassicV2FontScaleMult(classicV2FontScale)
    : getClassicV2EffectiveFontScaleMult(
        undefined,
        tabTypeScales?.[CLASSIC_V2_TYPE_GLOBAL_KEY],
        classicV2FontScale,
      );
  const specimenMult = (section: ClassicV2SectionFontKey) =>
    isDefaultScaleTab
      ? getClassicV2SectionScaleMult(section, classicV2SectionScales, specimenGlobalMult)
      : getClassicV2EffectiveSectionScaleMult(
          section,
          tabTypeScales,
          classicV2SectionScales,
          specimenGlobalMult,
        );
  const specimenRows = [
    { label: "ส่วนหัว", mult: specimenMult("header"), text: "บริษัท ตัวอย่าง จำกัด · 02-123-4567" },
    {
      label: "ชื่อบริษัท (ไทย+อังกฤษ)/ที่อยู่",
      mult: specimenMult("header_company"),
      text: "บริษัท ตัวอย่าง จำกัด",
    },
    {
      label: "ชื่อเอกสาร/ตราสำเนา",
      mult: specimenMult("header_title"),
      text: "ใบแจ้งหนี้ / INVOICE",
    },
    {
      label: "กล่องข้อมูล/ลูกค้า",
      mult: specimenMult("header_info"),
      text: "เลขที่: INV-2609-0001 · วันที่",
    },
    {
      label: "ชื่อสินค้า/คำอธิบาย",
      mult: specimenMult("items"),
      text: "ปูนซีเมนต์ออลพัรโพส บรรจุถุง ทดสอบการตัดคำชื่อสินค้ายาว",
    },
    { label: "ตัวเลข/จำนวน", mult: specimenMult("num"), text: "12 × 350.00 = 4,200.00" },
    { label: "คอลัมน์หน่วย", mult: specimenMult("num_unit"), text: "ชิ้น / ถัง / กล่อง" },
    { label: "หัวตาราง", mult: specimenMult("thead"), text: "รายการ จำนวน หน่วย ราคา จำนวนเงิน" },
    { label: "ยอดรวม", mult: specimenMult("totals"), text: "ยอดรวมทั้งสิ้น / NET PAYABLE" },
    { label: "ยอดรวมสุดท้าย", mult: specimenMult("totals_net"), text: "ยอดรวมทั้งสิ้น 12,500.00" },
    {
      label: "ข้อมูลการชำระเงิน",
      mult: specimenMult("payment"),
      text: "ธนาคาร: ธนาคารตัวอย่าง · เลขที่บัญชี 123-4-56789-0",
    },
    {
      label: "หมายเหตุ (REMARK)",
      mult: specimenMult("terms"),
      text: "ชำระเงินภายใน 30 วันนับจากวันที่ออกเอกสาร",
    },
    {
      label: "ป้ายภาษาอังกฤษ",
      mult: specimenMult("en"),
      text: "INVOICE · SUB TOTAL · AUTHORIZED BY",
    },
    { label: "ลายเซ็น/ท้ายเอกสาร", mult: specimenMult("footer"), text: "ผู้มีอำนาจลงนาม / วันที่" },
  ];
  // Sub-row inherit labels state the parent group's effective size, e.g.
  // "ตามส่วนหัว (9pt)" — mirrors the "ตามขนาดหลัก (7.5pt)" convention.
  const multToPtLabel = (mult: number) =>
    `${parseFloat((mult * CLASSIC_V2_BASE_FONT_PT).toFixed(2))}pt`;
  const subInheritLabels = {
    header: `ตามส่วนหัว (${multToPtLabel(specimenMult("header"))})`,
    totals: `ตามยอดรวม (${multToPtLabel(specimenMult("totals"))})`,
  };
  const termsInheritLabel = `ตามลายเซ็น/ท้ายเอกสาร (${multToPtLabel(specimenMult("footer"))})`;

  const activeTypeSectionScales = isDefaultScaleTab
    ? undefined
    : classicV2TypeScales[scaleTab] || {};
  const sectionChangedCount = CLASSIC_V2_SECTION_FONT_KEYS.filter((key) => {
    if (isDefaultScaleTab) {
      return (
        (classicV2SectionScales[key] || CLASSIC_V2_SECTION_INHERIT) !== CLASSIC_V2_SECTION_INHERIT
      );
    }
    const value = activeTypeSectionScales?.[key];
    return Boolean(value && value !== CLASSIC_V2_SECTION_INHERIT);
  }).length;

  function resetSectionScales() {
    if (isDefaultScaleTab) {
      onSectionScalesChange({ ...CLASSIC_V2_DEFAULT_SECTION_SCALES });
      return;
    }
    const current = classicV2TypeScales[scaleTab] || {};
    const nextType: Record<string, string> = { ...current };
    CLASSIC_V2_SECTION_FONT_KEYS.forEach((key) => {
      delete nextType[key];
    });
    const nextAll: Record<string, Record<string, string>> = { ...classicV2TypeScales };
    if (Object.keys(nextType).length === 0) {
      delete nextAll[scaleTab];
    } else {
      nextAll[scaleTab] = nextType;
    }
    onTypeScalesChange(nextAll);
  }

  const currentTypeScales = classicV2TypeScales[scaleTab] || {};

  return (
    <div>
      <h4 className="text-body font-semibold text-ink-900">
        ขนาดตัวอักษร ({pdfTemplate === "modern" ? "โมเดิร์น" : "คลาสสิก V2"})
      </h4>
      <p className="mt-0.5 text-label leading-relaxed text-ink-400">
        ปรับให้ผู้สูงอายุอ่านได้ชัดขึ้น — ระบบคำนวณจำนวนรายการต่อหน้าให้อัตโนมัติ
      </p>

      <SegmentedControl
        options={scaleTabs}
        value={scaleTab}
        onChange={onScaleTabChange}
        ariaLabel="เลือกประเภทเอกสารสำหรับขนาดตัวอักษร"
        wrap
        className="mt-3 w-full"
      />

      <div className="mt-3 grid gap-3 lg:grid-cols-2 lg:items-start">
        <div className="rounded-card border border-card-border bg-paper-field p-3 sm:p-4">
          <div className="text-body font-semibold text-ink-900">
            {isDefaultScaleTab ? "ขนาดหลัก (ทั้งเอกสาร)" : `${selectedTypeLabel} — ขนาดหลัก`}
          </div>
          <p className="mt-0.5 text-label leading-relaxed text-ink-400">
            {isDefaultScaleTab
              ? "ขนาดฐานของเอกสาร — ทุกส่วนด้านล่างที่ตั้งเป็น “ตามขนาดหลัก” จะใช้ขนาดนี้"
              : "ขนาดฐานของประเภทนี้ — เว้นไว้ที่ “ตามค่าเริ่มต้น” เพื่อใช้ขนาดหลักของแท็บค่าเริ่มต้น"}
          </p>
          <div className="mt-3">
            {isDefaultScaleTab ? (
              <FontScaleControl
                value={classicV2FontScale}
                onChange={onFontScaleChange}
                allowInherit={false}
                showChip
                ariaLabel="ขนาดหลัก (ทั้งเอกสาร)"
              />
            ) : (
              <FontScaleControl
                value={currentTypeScales[CLASSIC_V2_TYPE_GLOBAL_KEY] || CLASSIC_V2_SECTION_INHERIT}
                onChange={(v) =>
                  onTypeScalesChange({
                    ...classicV2TypeScales,
                    [scaleTab]: {
                      ...currentTypeScales,
                      [CLASSIC_V2_TYPE_GLOBAL_KEY]: v,
                    },
                  })
                }
                allowInherit
                showChip
                inheritOptionLabel="ตามค่าเริ่มต้น (ทุกประเภท)"
                ariaLabel={`${selectedTypeLabel} — ขนาดหลัก`}
              />
            )}
          </div>
        </div>

        <div className="rounded-card border border-card-border bg-paper-field p-3 sm:p-4">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-1">
            <p className="text-label font-semibold text-ink-600">ตัวอย่างขนาดจริง</p>
            <p className="text-label text-ink-400">ปรับตามขนาดที่เลือกทันที</p>
          </div>
          <div className="space-y-1.5">
            {specimenRows.map((row) => (
              <div key={row.label} className="flex items-baseline gap-3">
                <span className="w-28 shrink-0 text-label text-ink-400 sm:w-32">{row.label}</span>
                <span
                  className="min-w-0 truncate text-ink-700"
                  style={{
                    fontSize: `calc(${CLASSIC_V2_BASE_FONT_PT}pt * ${row.mult})`,
                  }}
                >
                  {row.text}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <Disclosure
        key={scaleTab}
        id={`font-section-advanced-${scaleTab}`}
        className="mt-3"
        title="ปรับขนาดเฉพาะส่วน (ขั้นสูง)"
        description={
          isDefaultScaleTab
            ? "กำหนดขนาดแยกตามส่วนของเอกสาร"
            : `ใช้กับ${selectedTypeLabel}ทุกฉบับ — หน้าแก้ไขเอกสารแต่ละฉบับยังตั้งทับได้อีกชั้น`
        }
        badge={
          <StatusPill
            label={
              sectionChangedCount > 0 ? `แก้ไขแล้ว ${sectionChangedCount} รายการ` : "ค่าเริ่มต้น"
            }
            tone={sectionChangedCount > 0 ? "primary" : "neutral"}
          />
        }
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <p className="min-w-0 flex-1 text-label leading-relaxed text-ink-400">
              {isDefaultScaleTab
                ? "ส่วนที่ตั้งเป็น “ตามขนาดหลัก” จะปรับตามขนาดหลักด้านบนทันที — รายการย่อยที่ตั้งเป็น “ตาม…” จะปรับตามกลุ่มแม่ของตัวเอง ช่องตัวเลขขนาดใหญ่มากอาจล้นคอลัมน์แคบ"
                : `ใช้กับ${selectedTypeLabel}ทุกฉบับ — หน้าแก้ไขเอกสารแต่ละฉบับยังตั้งทับได้อีกชั้น`}
            </p>
            <Button
              variant="secondary"
              size="sm"
              onClick={resetSectionScales}
              disabled={sectionChangedCount === 0}
              className="shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
            >
              <RotateCcw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              รีเซ็ตเป็นค่าตาม
            </Button>
          </div>
          <SectionScaleEditor
            getValue={(key) =>
              isDefaultScaleTab
                ? classicV2SectionScales[key] || CLASSIC_V2_SECTION_INHERIT
                : currentTypeScales[key] || CLASSIC_V2_SECTION_INHERIT
            }
            setValue={(key, v) => {
              if (isDefaultScaleTab) {
                onSectionScalesChange({
                  ...classicV2SectionScales,
                  [key]: v,
                });
              } else {
                onTypeScalesChange({
                  ...classicV2TypeScales,
                  [scaleTab]: { ...currentTypeScales, [key]: v },
                });
              }
            }}
            inheritOptionLabel={
              isDefaultScaleTab
                ? `ตามขนาดหลัก (${fontScaleLabel(classicV2FontScale)})`
                : `ตามขนาดหลักของ${selectedTypeLabel} (${fontScaleLabel(
                    currentTypeScales[CLASSIC_V2_TYPE_GLOBAL_KEY] || classicV2FontScale,
                  )})`
            }
            subInheritLabels={subInheritLabels}
            termsInheritLabel={termsInheritLabel}
          />
        </div>
      </Disclosure>
    </div>
  );
}
