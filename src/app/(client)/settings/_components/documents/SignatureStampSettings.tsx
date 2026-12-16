import type React from "react";
import { ListChecks, PenLine, Stamp } from "lucide-react";
import { Disclosure } from "../../../../../components/settings/Disclosure";
import { Button } from "../../../../../components/ui/Button";
import { ImageUpload } from "../../../../../components/ui/ImageUpload";
import { Select } from "../../../../../components/ui/Select";
import { SettingRow } from "../../../../../components/ui/SettingRow";
import { StatusPill } from "../../../../../components/ui/StatusPill";
import { Switch } from "../../../../../components/ui/Switch";
import { ASSET_SCALE_OPTIONS } from "../../../../../constants";
import { signatureKey as signatureKeyFn, stampKey as stampKeyFn } from "../../../../../lib/r2";
import { DOC_VISIBILITY_TYPES } from "./constants";

export interface AssetVisibilityConfig {
  key: string | null;
  scale: string;
  master: boolean;
  onDocs: Record<string, boolean>;
  onKeyChange: (key: string | null) => void;
  onScaleChange: (value: string) => void;
  onMasterChange: (on: boolean) => void;
  onDocToggle: (key: string, checked: boolean) => void;
  onSelectAll: () => void;
  onClear: () => void;
}

interface AssetCardProps {
  idPrefix: string;
  title: string;
  subtitle: string;
  uploadLabel: string;
  icon: React.ReactNode;
  iconToneClass: string;
  userId: string;
  storageKeyFn: typeof signatureKeyFn;
  scaleLabel: string;
  masterLabel: string;
  config: AssetVisibilityConfig;
}

function AssetCard({
  idPrefix,
  title,
  subtitle,
  uploadLabel,
  icon,
  iconToneClass,
  userId,
  storageKeyFn,
  scaleLabel,
  masterLabel,
  config,
}: AssetCardProps) {
  const total = DOC_VISIBILITY_TYPES.length;
  const visibleCount = DOC_VISIBILITY_TYPES.filter((t) => config.onDocs[t.key] !== false).length;
  const allVisible = visibleCount === total;

  return (
    <div className="rounded-card border border-card-border bg-white p-3 sm:p-4">
      <div className="mb-3 flex items-start gap-2.5">
        <span
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-control border ${iconToneClass}`}
        >
          {icon}
        </span>
        <div className="min-w-0">
          <h5 className="text-body font-semibold text-ink-900">{title}</h5>
          <p className="mt-0.5 text-label leading-relaxed text-ink-400">{subtitle}</p>
        </div>
      </div>

      <ImageUpload
        userId={userId}
        storageKeyFn={storageKeyFn}
        currentKey={config.key}
        onKeyChange={config.onKeyChange}
        label={uploadLabel}
      />

      {config.key ? (
        <div className="mt-3 border-t border-line-faint pt-1">
          <div className="divide-y divide-line-faint">
            <SettingRow label={scaleLabel} controlWidthClass="sm:w-[140px]">
              <Select
                aria-label={scaleLabel}
                value={config.scale}
                onChange={(e) => config.onScaleChange(e.target.value)}
              >
                {ASSET_SCALE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </SettingRow>
            <SettingRow label={masterLabel} controlAlign="right">
              <Switch
                ariaLabel={masterLabel}
                className="min-h-11 md:min-h-0"
                checked={config.master}
                onChange={config.onMasterChange}
              />
            </SettingRow>
          </div>

          {config.master ? (
            <div className="mt-2 border-t border-line-faint pt-3">
              <div className="mb-2 flex items-center gap-2 text-label text-ink-600">
                <ListChecks className="h-4 w-4 shrink-0 text-ink-400" aria-hidden="true" />
                <span className="font-medium">
                  {allVisible ? "แสดงทุกเอกสาร" : `แสดง ${visibleCount} จาก ${total} ประเภท`}
                </span>
              </div>
              <Disclosure
                id={`${idPrefix}-visibility`}
                title="เลือกเอกสารที่แสดง"
                description={
                  allVisible ? "ค่าเริ่มต้น: พิมพ์ในเอกสารทุกประเภท" : "กำหนดเองตามประเภทเอกสาร"
                }
                badge={
                  allVisible ? undefined : (
                    <StatusPill label={`${visibleCount}/${total}`} tone="primary" />
                  )
                }
              >
                <div className="space-y-2.5">
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={config.onSelectAll}
                      className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                    >
                      เลือกทั้งหมด
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={config.onClear}
                      className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                    >
                      ล้างทั้งหมด
                    </Button>
                  </div>
                  <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                    {DOC_VISIBILITY_TYPES.map((t) => (
                      <label
                        key={t.key}
                        className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-control px-2 py-1.5 text-label text-ink-600 transition-colors hover:bg-paper-field"
                      >
                        <input
                          type="checkbox"
                          checked={config.onDocs[t.key] !== false}
                          onChange={(e) => config.onDocToggle(t.key, e.target.checked)}
                          className="h-4 w-4 shrink-0 rounded-sm accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                        />
                        <span className="select-none">{t.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </Disclosure>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

interface SignatureStampSettingsProps {
  userId: string;
  signature: AssetVisibilityConfig;
  stamp: AssetVisibilityConfig;
}

export function SignatureStampSettings({ userId, signature, stamp }: SignatureStampSettingsProps) {
  return (
    <div>
      <h4 className="text-body font-semibold text-ink-900">ลายเซ็นและตราประทับ</h4>
      <p className="mt-0.5 text-label leading-relaxed text-ink-400">
        ปรากฏท้ายเอกสาร — การตั้งค่ามีผลกับเอกสารใหม่ที่สร้างหลังจากบันทึก
      </p>

      <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
        <AssetCard
          idPrefix="signature"
          title="ลายเซ็นผู้มีอำนาจ"
          subtitle="พิมพ์ลายเซ็นผู้มีอำนาจท้ายเอกสารที่เลือก"
          uploadLabel="ลายเซ็น"
          icon={<PenLine className="h-4 w-4" aria-hidden="true" />}
          iconToneClass="border-primary-border bg-primary-soft text-primary-deep"
          userId={userId}
          storageKeyFn={signatureKeyFn}
          scaleLabel="ขนาดลายเซ็น"
          masterLabel="แสดงลายเซ็นในเอกสาร"
          config={signature}
        />
        <AssetCard
          idPrefix="stamp"
          title="ตราประทับบริษัท"
          subtitle="พิมพ์ตราประทับบริษัทท้ายเอกสารที่เลือก"
          uploadLabel="ตราประทับ"
          icon={<Stamp className="h-4 w-4" aria-hidden="true" />}
          iconToneClass="border-accent-teal/30 bg-accent-teal/10 text-accent-teal"
          userId={userId}
          storageKeyFn={stampKeyFn}
          scaleLabel="ขนาดตราประทับ"
          masterLabel="แสดงตราประทับในเอกสาร"
          config={stamp}
        />
      </div>
    </div>
  );
}
