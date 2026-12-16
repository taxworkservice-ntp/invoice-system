import { FileText, Info } from "lucide-react";
import { SectionCard } from "../../../../../components/ui/SectionCard";
import { SettingRow } from "../../../../../components/ui/SettingRow";
import { Switch } from "../../../../../components/ui/Switch";
import { Select } from "../../../../../components/ui/Select";
import { SegmentedControl } from "../../../../../components/ui/SegmentedControl";
import { LogoUpload } from "../../../../../components/ui/LogoUpload";
import { LOGO_SIZE_OPTIONS } from "../../../../../constants";
import { InvoicePrintTitleSetting } from "../InvoicePrintTitleSetting";

const LOGO_LAYOUT_OPTIONS = [
  { value: "left" as const, label: "ชิดซ้าย" },
  { value: "above" as const, label: "ด้านบน" },
];

interface HeaderSettingsSectionProps {
  profileUserId: string | null;
  logoKey: string | null;
  logoSize: string;
  showLogo: boolean;
  showCompanyName: boolean;
  logoLayout: "left" | "above";
  onLogoChange: (key: string | null) => void;
  onLogoSizeChange: (value: string) => void;
  onLogoLayoutChange: (value: "left" | "above") => void;
  onShowLogoChange: (checked: boolean) => void;
  onShowCompanyNameChange: (checked: boolean) => void;
}

export function HeaderSettingsSection({
  profileUserId,
  logoKey,
  logoSize,
  showLogo,
  showCompanyName,
  logoLayout,
  onLogoChange,
  onLogoSizeChange,
  onLogoLayoutChange,
  onShowLogoChange,
  onShowCompanyNameChange,
}: HeaderSettingsSectionProps) {
  return (
    <section id="documents-header" className="scroll-mt-32 space-y-3">
      <SectionCard
        title="หัวเอกสาร"
        description="โลโก้และชื่อบริษัทที่พิมพ์อยู่บนสุดของทุกฉบับ"
        icon={<FileText className="h-5 w-5" aria-hidden="true" />}
      >
        <div className="divide-y divide-line-faint">
          <div className="pb-3">
            {profileUserId && (
              <LogoUpload
                userId={profileUserId}
                currentLogoKey={logoKey}
                onLogoChange={onLogoChange}
              />
            )}
            <p className="mt-2 text-label leading-relaxed text-ink-400">
              โลโก้ตัวอักษรแนวนอน: ใช้ไฟล์พื้นหลังโปร่งใส กว้าง ≥1200px เว้นขอบรอบตัวอักษร —
              ระบบจะคงสัดส่วนและจำกัดความสูงให้เอง
            </p>
          </div>
          {logoKey && (
            <>
              <SettingRow
                label="ขนาดโลโก้บนเอกสาร"
                description="ความกว้างเมื่อพิมพ์ — โลโก้แนวนอน (ตัวอักษร) จะถูกจำกัดความสูงอัตโนมัติให้หัวเอกสารสมดุล"
                controlWidthClass="sm:w-[240px]"
              >
                <Select
                  aria-label="ขนาดโลโก้บนเอกสาร"
                  value={logoSize}
                  onChange={(e) => onLogoSizeChange(e.target.value)}
                >
                  {LOGO_SIZE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label} ({opt.mm}) — {opt.desc}
                    </option>
                  ))}
                </Select>
                <div className="mt-2 flex items-center gap-2">
                  <div
                    className="h-5 rounded bg-ink-800"
                    style={{
                      width: Math.round(
                        (LOGO_SIZE_OPTIONS.find((o) => o.value === logoSize)?.px ?? 64) *
                          (220 / 312),
                      ),
                    }}
                    aria-hidden
                  />
                  <span className="text-label text-ink-400">
                    กว้าง {LOGO_SIZE_OPTIONS.find((o) => o.value === logoSize)?.mm ?? "~17มม."}
                    {" · "}สูงไม่เกิน 15มม. (แบนเนอร์ 22มม.)
                  </span>
                </div>
                {logoSize === "large" && showCompanyName && (
                  <p className="mt-1 text-label leading-relaxed text-ink-400">
                    แบนเนอร์มักมีชื่อบริษัทอยู่ในโลโก้แล้ว — แนะนำให้ปิด “แสดงชื่อบริษัทในเอกสาร”
                    ด้านล่าง
                  </p>
                )}
              </SettingRow>
              <SettingRow
                label="ตำแหน่งโลโก้"
                description={
                  !showLogo
                    ? "โลโก้ถูกซ่อนในเอกสาร — ตำแหน่งจะมีผลเมื่อเปิดแสดงโลโก้"
                    : !showCompanyName
                      ? "เมื่อปิดชื่อบริษัท โลโก้จะแสดงด้านบนอยู่แล้ว — ตำแหน่งมีผลเมื่อเปิดชื่อบริษัท"
                      : "“ด้านบน” วางโลโก้ชิดซ้ายเหนือชื่อบริษัท — ลดการเลื่อนเมื่อชื่อบริษัทยาว"
                }
                controlWidthClass="sm:w-[240px]"
              >
                <SegmentedControl
                  options={LOGO_LAYOUT_OPTIONS}
                  value={logoLayout}
                  onChange={onLogoLayoutChange}
                  ariaLabel="ตำแหน่งโลโก้"
                  tone="primary"
                />
              </SettingRow>
              <SettingRow label="แสดงโลโก้ในเอกสาร" controlAlign="right">
                <Switch
                  ariaLabel="แสดงโลโก้ในเอกสาร"
                  className="min-h-11 md:min-h-0"
                  checked={showLogo}
                  onChange={onShowLogoChange}
                />
              </SettingRow>
            </>
          )}
          <SettingRow
            label="แสดงชื่อบริษัทในเอกสาร"
            description={
              !showCompanyName
                ? "เมื่อปิดชื่อบริษัท ที่อยู่ เลขผู้เสียภาษี และเบอร์โทรจะขยับขึ้นไปอยู่ข้างโลโก้แทนที่ชื่อ — โลโก้คงขนาดที่เลือกไว้"
                : undefined
            }
            controlAlign="right"
          >
            <Switch
              ariaLabel="แสดงชื่อบริษัทในเอกสาร"
              className="min-h-11 md:min-h-0"
              checked={showCompanyName}
              onChange={onShowCompanyNameChange}
            />
          </SettingRow>
        </div>
      </SectionCard>

      <div className="flex items-start gap-2.5 rounded-card border border-primary-border bg-primary-soft px-3 py-2.5">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <p className="text-label leading-relaxed text-primary-deep">
          ชื่อเรื่องบนหัวเอกสารเป็นการตั้งค่าแยก — เมื่อเปลี่ยนต้องยืนยันและระบุเหตุผล
          และระบบจะบันทึกทันทีโดยไม่ใช้ปุ่ม “บันทึก” ด้านล่างสุด
        </p>
      </div>
      <InvoicePrintTitleSetting />
    </section>
  );
}
