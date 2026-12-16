import { Settings2 } from "lucide-react";
import { SectionCard } from "../../../../../components/ui/SectionCard";
import { SettingRow } from "../../../../../components/ui/SettingRow";
import { Switch } from "../../../../../components/ui/Switch";
import { Select } from "../../../../../components/ui/Select";
import { Input } from "../../../../../components/ui/Input";

interface DefaultsSettingsProps {
  dnAmountDisplay: "full" | "hidden" | "blank" | null;
  dnShowFullTotals: boolean;
  requireDnPriceReview: boolean;
  discountsEnabled: boolean;
  priceWarnPct: string;
  onDnAmountDisplayChange: (value: "full" | "hidden" | "blank" | null) => void;
  onDnShowFullTotalsChange: (checked: boolean) => void;
  onRequireDnPriceReviewChange: (checked: boolean) => void;
  onDiscountsEnabledChange: (checked: boolean) => void;
  onPriceWarnPctChange: (value: string) => void;
}

export function DefaultsSettings({
  dnAmountDisplay,
  dnShowFullTotals,
  requireDnPriceReview,
  discountsEnabled,
  priceWarnPct,
  onDnAmountDisplayChange,
  onDnShowFullTotalsChange,
  onRequireDnPriceReviewChange,
  onDiscountsEnabledChange,
  onPriceWarnPctChange,
}: DefaultsSettingsProps) {
  return (
    <section id="documents-defaults" className="scroll-mt-32">
      <SectionCard
        title="ค่าเริ่มต้นเอกสาร"
        description="ค่าเริ่มต้นสำหรับเอกสารใหม่ — เอกสารเดิมยังใช้ค่าที่บันทึกไว้"
        icon={<Settings2 className="h-5 w-5" aria-hidden="true" />}
      >
        <div className="space-y-4">
          <div>
            <h4 className="text-body font-semibold text-ink-900">ใบส่งของ</h4>
            <p className="mt-0.5 text-label leading-relaxed text-ink-400">
              ค่าเริ่มต้นเมื่อออกใบส่งของใหม่ — มีผลกับเอกสารใหม่เท่านั้น
              เอกสารเดิมคงค่าที่บันทึกไว้
            </p>
            <div className="mt-2 divide-y divide-line-faint">
              <SettingRow
                label="การแสดงจำนวนเงินใน PDF (ค่าเริ่มต้น)"
                description="เลือกผลลัพธ์ที่จะแสดงในใบส่งของใหม่ — เลือก “ไม่กำหนด” เพื่อให้ผู้ใช้เลือกเองทุกครั้ง"
                controlWidthClass="sm:w-[280px]"
              >
                <Select
                  aria-label="การแสดงจำนวนเงินใน PDF (ค่าเริ่มต้น)"
                  value={dnAmountDisplay ?? ""}
                  onChange={(e) => {
                    const v = e.target.value;
                    onDnAmountDisplayChange(v === "" ? null : (v as "full" | "hidden" | "blank"));
                  }}
                >
                  <option value="">ไม่กำหนด — ให้เลือกทุกครั้งที่ออกเอกสาร</option>
                  <option value="full">แสดงจำนวนเงิน — เห็นราคาและยอดรวมตามปกติ</option>
                  <option value="hidden">ซ่อนจำนวนเงิน — เห็นเฉพาะรายการและจำนวน</option>
                  <option value="blank">ฟอร์มเปล่า — พิมพ์ไว้ให้เขียนมือหน้างาน</option>
                </Select>
              </SettingRow>
              <SettingRow
                label="แสดงยอดรวมแบบใบแจ้งหนี้"
                description="แสดง VAT / หัก ณ ที่จ่าย / ยอดสุทธิแบบใบแจ้งหนี้ — หากปิดจะแสดงเฉพาะมูลค่ารวม"
                controlAlign="right"
              >
                <Switch
                  ariaLabel="แสดงยอดรวมแบบใบแจ้งหนี้"
                  className="min-h-11 md:min-h-0"
                  checked={dnShowFullTotals}
                  onChange={onDnShowFullTotalsChange}
                />
              </SettingRow>
              <SettingRow
                label="บังคับยืนยันราคาทุกครั้งที่ออกใบส่งของ"
                description="เปิดแล้วจะบันทึกใบส่งของไม่ได้จนกว่าทุกรายการจะยืนยันราคา (ใบส่งของแบบฟอร์มเปล่าไม่ต้องยืนยัน)"
                controlAlign="right"
              >
                <Switch
                  ariaLabel="บังคับยืนยันราคาทุกครั้งที่ออกใบส่งของ"
                  className="min-h-11 md:min-h-0"
                  checked={requireDnPriceReview}
                  onChange={onRequireDnPriceReviewChange}
                />
              </SettingRow>
            </div>
          </div>

          <div className="border-t border-line-faint pt-4">
            <h4 className="text-body font-semibold text-ink-900">ส่วนลด</h4>
            <p className="mt-0.5 text-label leading-relaxed text-ink-400">
              ปิดได้สำหรับร้านที่ไม่ใช้ส่วนลด — ซ่อนช่องกรอกส่วนลดในเอกสารใหม่
              ไม่กระทบส่วนลดที่บันทึกไว้แล้วและไม่กระทบเอกสารที่พิมพ์
            </p>
            <div className="mt-2">
              <SettingRow
                label="เปิดใช้ส่วนลด"
                description="มีผลกับช่องกรอกส่วนลดในเอกสารใหม่ (รายการ ท้ายบิล และใบลดหนี้)"
                controlAlign="right"
              >
                <Switch
                  ariaLabel="เปิดใช้ส่วนลด"
                  className="min-h-11 md:min-h-0"
                  checked={discountsEnabled}
                  onChange={onDiscountsEnabledChange}
                />
              </SettingRow>
            </div>
          </div>

          <div className="border-t border-line-faint pt-4">
            <h4 className="text-body font-semibold text-ink-900">การตรวจสอบราคา</h4>
            <p className="mt-0.5 text-label leading-relaxed text-ink-400">
              เตือนเมื่อราคาต่อหน่วยที่กรอกในฟอร์มเอกสารต่างจากราคาแค็ตตาล็อก — เป็นเพียงคำเตือน
              ไม่ได้ห้ามบันทึก
            </p>
            <div className="mt-2">
              <SettingRow
                label="แจ้งเตือนราคาต่างจากแค็ตตาล็อก"
                description="กรอก 0 เพื่อปิดการแจ้งเตือน · เว้นว่างไว้ใช้ 10%"
                controlWidthClass="sm:w-[140px]"
              >
                <div className="flex items-center gap-2">
                  <div className="w-24">
                    <Input
                      type="number"
                      aria-label="เกณฑ์แจ้งเตือนราคา (%)"
                      min={0}
                      max={100}
                      step={1}
                      value={priceWarnPct}
                      onChange={(e) => onPriceWarnPctChange(e.target.value)}
                      placeholder="10"
                      className="text-right"
                    />
                  </div>
                  <span className="text-body text-ink-400">%</span>
                </div>
              </SettingRow>
            </div>
          </div>
        </div>
      </SectionCard>
    </section>
  );
}
