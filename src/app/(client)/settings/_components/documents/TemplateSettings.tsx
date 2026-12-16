import { useRef } from "react";
import type React from "react";
import { Check, RotateCcw } from "lucide-react";
import { Disclosure } from "../../../../../components/settings/Disclosure";
import { Button } from "../../../../../components/ui/Button";
import { Select } from "../../../../../components/ui/Select";
import { SettingRow } from "../../../../../components/ui/SettingRow";
import { StatusPill } from "../../../../../components/ui/StatusPill";
import { Switch } from "../../../../../components/ui/Switch";
import { CLASSIC_V2_DEFAULT_OPTIONS, type ClassicV2Options } from "./constants";

type TemplateChoice = {
  value: "modern" | "classic_v2";
  title: string;
  description: string;
  disabled?: boolean;
};

interface TemplateSettingsProps {
  pdfTemplate: "modern" | "classic_v2";
  hasClassicV2: boolean;
  onTemplateChange: (value: "modern" | "classic_v2") => void;
  classicOptions: ClassicV2Options;
  onClassicOptionChange: <K extends keyof ClassicV2Options>(
    key: K,
    value: ClassicV2Options[K],
  ) => void;
  onResetClassicOptions: () => void;
}

export function TemplateSettings({
  pdfTemplate,
  hasClassicV2,
  onTemplateChange,
  classicOptions,
  onClassicOptionChange,
  onResetClassicOptions,
}: TemplateSettingsProps) {
  const choiceRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const choices: TemplateChoice[] = [
    {
      value: "modern",
      title: "โมเดิร์น (Modern)",
      description: "เอกสารโปร่งสบาย อ่านง่าย ดูทันสมัย — เหมาะกับธุรกิจทั่วไป",
    },
    {
      value: "classic_v2",
      title: "คลาสสิก V2",
      description: "เอกสารแบบละเอียด จัดวางกระชับ — เหมาะกับงานหลายรายการและใบส่งของ",
      disabled: !hasClassicV2,
    },
  ];

  const enabledChoices = choices.filter((choice) => !choice.disabled);
  const selectedIsEnabled = enabledChoices.some((choice) => choice.value === pdfTemplate);
  const tabbableValue = selectedIsEnabled ? pdfTemplate : enabledChoices[0]?.value;

  function moveFocus(currentValue: "modern" | "classic_v2", direction: -1 | 1 | "home" | "end") {
    const currentIndex = enabledChoices.findIndex((choice) => choice.value === currentValue);
    if (currentIndex < 0 || enabledChoices.length === 0) return;
    const nextIndex =
      direction === "home"
        ? 0
        : direction === "end"
          ? enabledChoices.length - 1
          : (currentIndex + direction + enabledChoices.length) % enabledChoices.length;
    const nextChoice = enabledChoices[nextIndex];
    const nextDomIndex = choices.findIndex((choice) => choice.value === nextChoice.value);
    choiceRefs.current[nextDomIndex]?.focus();
    if (nextChoice.value !== pdfTemplate) onTemplateChange(nextChoice.value);
  }

  function handleChoiceKeyDown(
    event: React.KeyboardEvent<HTMLButtonElement>,
    value: "modern" | "classic_v2",
  ) {
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      moveFocus(value, 1);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      moveFocus(value, -1);
    } else if (event.key === "Home") {
      event.preventDefault();
      moveFocus(value, "home");
    } else if (event.key === "End") {
      event.preventDefault();
      moveFocus(value, "end");
    }
  }

  const classicChangedCount = [
    classicOptions.fullPageHeader !== CLASSIC_V2_DEFAULT_OPTIONS.fullPageHeader,
    classicOptions.hideEnglishLabels !== CLASSIC_V2_DEFAULT_OPTIONS.hideEnglishLabels,
    classicOptions.compactSignature !== CLASSIC_V2_DEFAULT_OPTIONS.compactSignature,
    classicOptions.signEveryPage !== CLASSIC_V2_DEFAULT_OPTIONS.signEveryPage,
    classicOptions.regularItemFont !== CLASSIC_V2_DEFAULT_OPTIONS.regularItemFont,
    classicOptions.compactDn !== CLASSIC_V2_DEFAULT_OPTIONS.compactDn,
    classicOptions.columnRules !== CLASSIC_V2_DEFAULT_OPTIONS.columnRules,
    classicOptions.tableLines !== CLASSIC_V2_DEFAULT_OPTIONS.tableLines,
  ].filter(Boolean).length;

  return (
    <div>
      <h4 className="text-body font-semibold text-ink-900">เทมเพลตเอกสาร</h4>
      <p className="mt-0.5 text-label leading-relaxed text-ink-400">
        รูปแบบเริ่มต้นสำหรับเอกสารทุกประเภท — มีผลกับเอกสารใหม่เท่านั้น
        เอกสารที่ออกแล้วจะไม่เปลี่ยนตาม
      </p>

      <div role="radiogroup" aria-label="เทมเพลต PDF" className="mt-3 grid gap-2 sm:grid-cols-2">
        {choices.map((choice, index) => {
          const selected = choice.value === pdfTemplate;
          return (
            <button
              key={choice.value}
              ref={(node) => {
                choiceRefs.current[index] = node;
              }}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={choice.disabled}
              tabIndex={choice.value === tabbableValue ? 0 : -1}
              onClick={() => {
                if (!selected) onTemplateChange(choice.value);
              }}
              onKeyDown={(event) => handleChoiceKeyDown(event, choice.value)}
              className={`relative flex min-h-11 flex-col rounded-card border p-3 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 disabled:cursor-not-allowed disabled:opacity-60 ${
                selected
                  ? "border-primary bg-primary-soft"
                  : "border-card-border bg-white hover:border-line-strong"
              }`}
            >
              <span className="flex items-start justify-between gap-2">
                <span
                  className={`text-body font-semibold ${selected ? "text-primary-deep" : "text-ink-900"}`}
                >
                  {choice.title}
                </span>
                <span
                  aria-hidden="true"
                  className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                    selected
                      ? "border-primary bg-primary text-white"
                      : "border-line-strong bg-white"
                  }`}
                >
                  {selected ? <Check className="h-3 w-3" /> : null}
                </span>
              </span>
              <span
                className={`mt-1 block text-label leading-relaxed ${
                  selected ? "text-primary-deep" : "text-ink-500"
                }`}
              >
                {choice.description}
              </span>
              {choice.disabled ? (
                <span className="mt-1.5 text-label text-ink-400">
                  ยังไม่เปิดใช้ในพื้นที่ทำงานนี้
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {pdfTemplate === "classic_v2" && hasClassicV2 ? (
        <Disclosure
          id="classic-v2-advanced"
          className="mt-3"
          title="ตัวเลือกเพิ่มเติม (คลาสสิก V2)"
          description="ปรับรูปแบบการพิมพ์สำหรับเอกสารหนาแน่น"
          badge={
            <StatusPill
              label={
                classicChangedCount > 0 ? `แก้ไขแล้ว ${classicChangedCount} รายการ` : "ค่าเริ่มต้น"
              }
              tone={classicChangedCount > 0 ? "primary" : "neutral"}
            />
          }
        >
          <div className="space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <p className="min-w-0 flex-1 text-label leading-relaxed text-ink-400">
                ตัวเลือกด้านล่างเป็นการปรับรายละเอียดการจัดวางสำหรับเอกสารหนาแน่น:
                เส้นแนวตั้งต่อเนื่องจะพาดผ่านแถบหัวกลุ่มใบส่งของและชื่อโครงการ
                โดยข้อความในแถบจะอยู่ในคอลัมน์รายการและตัดบรรทัดภายในคอลัมน์นั้น
                (แถบเต็มแถวจะสั้นลง) และเส้นใต้หัวตาราง เส้นคั่นระหว่างใบส่งของ
                รวมถึงกรอบตารางยังคงพิมพ์เสมอ
              </p>
              <Button
                variant="secondary"
                size="sm"
                onClick={onResetClassicOptions}
                disabled={classicChangedCount === 0}
                className="shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
              >
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                รีเซ็ตค่าเริ่มต้น
              </Button>
            </div>

            <div className="divide-y divide-line-faint rounded-control border border-card-border bg-white px-3">
              <SettingRow
                label="หัวกระดาษเต็มรูปแบบทุกหน้า"
                description="พิมพ์โลโก้ ชื่อบริษัท และข้อมูลลูกค้าครบทุกหน้า — เหมาะกับเอกสารหลายหน้าที่ต้องเห็นข้อมูลทุกแผ่น (ใช้กระดาษมากขึ้นเล็กน้อย)"
                controlAlign="right"
              >
                <Switch
                  ariaLabel="หัวกระดาษเต็มรูปแบบทุกหน้า"
                  className="min-h-11 md:min-h-0"
                  checked={classicOptions.fullPageHeader}
                  onChange={(checked) => onClassicOptionChange("fullPageHeader", checked)}
                />
              </SettingRow>
              <SettingRow
                label="ซ่อนป้ายภาษาอังกฤษ"
                description="พิมพ์เฉพาะป้ายภาษาไทยในตารางรายการ กล่องข้อมูล และยอดรวม — อ่านง่ายและประหยัดพื้นที่สำหรับลูกค้าคนไทย (ชื่อบริษัทภาษาอังกฤษยังแสดงตามปกติ)"
                controlAlign="right"
              >
                <Switch
                  ariaLabel="ซ่อนป้ายภาษาอังกฤษ"
                  className="min-h-11 md:min-h-0"
                  checked={classicOptions.hideEnglishLabels}
                  onChange={(checked) => onClassicOptionChange("hideEnglishLabels", checked)}
                />
              </SettingRow>
              <SettingRow
                label="ลายเซ็น/ท้ายเอกสารกระชับ"
                description="ลดความสูงช่องลายเซ็นและตราประทับ — เหลือพื้นที่ให้รายการสินค้ามากขึ้น"
                controlAlign="right"
              >
                <Switch
                  ariaLabel="ลายเซ็น/ท้ายเอกสารกระชับ"
                  className="min-h-11 md:min-h-0"
                  checked={classicOptions.compactSignature}
                  onChange={(checked) => onClassicOptionChange("compactSignature", checked)}
                />
              </SettingRow>
              <SettingRow
                label="เซ็นกำกับทุกหน้า"
                description="พิมพ์แถบลงชื่อแบบกระชับท้ายทุกหน้าที่ยังไม่ใช่หน้าสุดท้าย — เหมาะกับเอกสารหลายหน้า (หน้าสุดท้ายยังมีช่องลายเซ็นเต็มรูปแบบ)"
                controlAlign="right"
              >
                <Switch
                  ariaLabel="เซ็นกำกับทุกหน้า"
                  className="min-h-11 md:min-h-0"
                  checked={classicOptions.signEveryPage}
                  onChange={(checked) => onClassicOptionChange("signEveryPage", checked)}
                />
              </SettingRow>
              <SettingRow
                label="ตัวหนังสือปกติในตารางรายการ"
                description="แสดงข้อความในตารางรายการทุกประเภทเอกสารด้วยน้ำหนักปกติทั้งหมด — ดูเรียบขึ้น ไม่มีหัวตารางหรือยอดเงินตัวหนา"
                controlAlign="right"
              >
                <Switch
                  ariaLabel="ตัวหนังสือปกติในตารางรายการ"
                  className="min-h-11 md:min-h-0"
                  checked={classicOptions.regularItemFont}
                  onChange={(checked) => onClassicOptionChange("regularItemFont", checked)}
                />
              </SettingRow>
              <SettingRow
                label="เส้นในตารางรายการ"
                description="เลือกเส้นคั่นภายในตารางรายการ — เส้นใต้หัวตาราง เส้นคั่นระหว่างใบส่งของ และกรอบตารางยังคงพิมพ์"
                controlWidthClass="sm:w-[220px]"
              >
                <Select
                  aria-label="เส้นในตารางรายการ"
                  value={classicOptions.tableLines}
                  onChange={(event) =>
                    onClassicOptionChange(
                      "tableLines",
                      event.target.value as ClassicV2Options["tableLines"],
                    )
                  }
                >
                  <option value="all">ทั้งหมด (แนวนอน + แนวตั้ง)</option>
                  <option value="rows">เฉพาะแนวนอน</option>
                  <option value="none">ไม่แสดงเส้นคั่น</option>
                </Select>
              </SettingRow>
              <SettingRow
                label="เส้นแนวตั้งต่อเนื่อง"
                description="เส้นตารางแนวตั้งต่อเนื่องผ่านแถบหัวกลุ่ม — ตารางดูเป็นผืนเดียวกันทั้งหน้า"
                controlAlign="right"
              >
                <Switch
                  ariaLabel="เส้นแนวตั้งต่อเนื่อง"
                  className="min-h-11 md:min-h-0"
                  checked={classicOptions.columnRules}
                  onChange={(checked) => onClassicOptionChange("columnRules", checked)}
                />
              </SettingRow>
              <SettingRow
                label="ใบส่งของ: ระยะห่างกระชับ"
                description="ลดระยะขอบและช่องว่างในใบส่งของ — ได้หลายรายการต่อหน้าโดยไม่ลดขนาดตัวอักษร (มีผลกับใบส่งของเท่านั้น)"
                controlAlign="right"
              >
                <Switch
                  ariaLabel="ใบส่งของ: ระยะห่างกระชับ"
                  className="min-h-11 md:min-h-0"
                  checked={classicOptions.compactDn}
                  onChange={(checked) => onClassicOptionChange("compactDn", checked)}
                />
              </SettingRow>
            </div>
          </div>
        </Disclosure>
      ) : null}
    </div>
  );
}
