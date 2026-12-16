import { useState, useEffect } from "react";
import { AppShell } from "../../../components/layout/AppShell";
import { SectionCard } from "../../../components/ui/SectionCard";
import { SettingRow } from "../../../components/ui/SettingRow";
import { Switch } from "../../../components/ui/Switch";
import { SaveBar } from "../../../components/ui/SaveBar";
import { Input, Select } from "../../../components/ui/Input";
import { SettingsPageSkeleton } from "./_components/SettingsSkeleton";
import { useToast } from "../../../hooks/useToast";
import { useWorkspaceRole } from "../../../hooks/useAuth";
import { SettingsTabs } from "./_components/SettingsTabs";
import { supabase } from "../../../lib/supabase";
import {
  calculateBreakdown,
  type PayrollSettings as EngineSettings,
} from "../../../lib/payroll/calculations";
import { formatPayRangeLabel, suggestNextWindow } from "../../../lib/payroll/schedule";
import type { ClientPayrollSettings, PayFrequency } from "../../../types";

const DEFAULTS = {
  prorate_mode: "fixed_30",
  absence_deduction: true,
  rounding_rule: "round",
  sso_ceiling_override: null as number | null,
  pay_frequency: "monthly" as PayFrequency,
  pay_anchor_day: 1,
  pay_cycle_len_days: null as number | null,
  ot_batches_per_month: 0,
};

const DEFAULT_FORM = {
  otDivisor: "30",
  normalOtMultiplier: "1.5",
  holidayOtMultiplier: "3.0",
  prorateMode: "fixed_30" as string,
  absenceDeduction: true,
  roundingRule: "round",
  ssoCeilingOverride: "",
  payFrequency: "monthly" as PayFrequency,
  payAnchorDay: "1",
  payCycleLenDays: "",
  otBatchesPerMonth: "0",
  otCutoffDays: "0",
  paidLeavePerYear: "0",
};

type PayrollForm = typeof DEFAULT_FORM;

const PAYROLL_FORM_KEYS = Object.keys(DEFAULT_FORM) as (keyof PayrollForm)[];

function formFromSettings(s: ClientPayrollSettings): PayrollForm {
  return {
    otDivisor: String(s.ot_divisor),
    normalOtMultiplier: String(s.normal_ot_multiplier),
    holidayOtMultiplier: String(s.holiday_ot_multiplier),
    prorateMode: s.prorate_mode ?? DEFAULTS.prorate_mode,
    absenceDeduction: s.absence_deduction ?? DEFAULTS.absence_deduction,
    roundingRule: s.rounding_rule ?? DEFAULTS.rounding_rule,
    ssoCeilingOverride: s.sso_ceiling_override != null ? String(s.sso_ceiling_override) : "",
    payFrequency: s.pay_frequency ?? DEFAULTS.pay_frequency,
    payAnchorDay: String(s.pay_anchor_day ?? 1),
    payCycleLenDays: s.pay_cycle_len_days != null ? String(s.pay_cycle_len_days) : "",
    otBatchesPerMonth: String(s.ot_batches_per_month ?? 0),
    otCutoffDays: String((s as { ot_cutoff_days?: number | null }).ot_cutoff_days ?? 0),
    paidLeavePerYear: String(
      (s as { paid_leave_days_per_year?: number | null }).paid_leave_days_per_year ?? 0,
    ),
  };
}

function parseIntegerInRange(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < min || value > max) {
    return null;
  }
  return value;
}

interface ValidatedPayrollPayload {
  ot_divisor: number;
  normal_ot_multiplier: number;
  holiday_ot_multiplier: number;
  prorate_mode: string;
  absence_deduction: boolean;
  rounding_rule: string;
  sso_ceiling_override: number | null;
  pay_frequency: PayFrequency;
  pay_anchor_day: number;
  pay_cycle_len_days: number | null;
  ot_batches_per_month: number;
  ot_cutoff_days: number;
  paid_leave_days_per_year: number;
}

function validatePayrollForm(
  form: PayrollForm,
): { error: string } | { payload: ValidatedPayrollPayload } {
  const otDivisor = Number(form.otDivisor.trim());
  if (form.otDivisor.trim() === "" || !Number.isFinite(otDivisor) || otDivisor < 1) {
    return { error: "ตัวหารอัตรารายชั่วโมงต้องเป็นตัวเลขตั้งแต่ 1 ขึ้นไป" };
  }
  const normalOt = Number(form.normalOtMultiplier.trim());
  if (
    form.normalOtMultiplier.trim() === "" ||
    !Number.isFinite(normalOt) ||
    normalOt < 0
  ) {
    return { error: "OT ปกติ (เท่า) ต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป" };
  }
  const holidayOt = Number(form.holidayOtMultiplier.trim());
  if (
    form.holidayOtMultiplier.trim() === "" ||
    !Number.isFinite(holidayOt) ||
    holidayOt < 0
  ) {
    return { error: "OT วันหยุด (เท่า) ต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป" };
  }

  let ssoCeilingOverride: number | null = null;
  if (form.ssoCeilingOverride.trim() !== "") {
    const sso = Number(form.ssoCeilingOverride.trim());
    if (!Number.isFinite(sso) || sso < 0) {
      return { error: "เพดานประกันสังคมต้องเป็นตัวเลข 0 ขึ้นไป หรือเว้นว่างไว้" };
    }
    ssoCeilingOverride = sso;
  }

  let payAnchorDay = 1;
  if (form.payFrequency === "semimonthly") {
    const anchor = parseIntegerInRange(form.payAnchorDay, 1, 27);
    if (anchor === null) {
      return { error: "วันตัดรอบต้องเป็นจำนวนเต็มตั้งแต่ 1 ถึง 27" };
    }
    payAnchorDay = anchor;
  } else {
    payAnchorDay = parseIntegerInRange(form.payAnchorDay, 1, 27) ?? 1;
  }

  let payCycleLenDays: number | null = null;
  if (form.payFrequency === "custom") {
    payCycleLenDays = parseIntegerInRange(form.payCycleLenDays, 1, 31);
    if (payCycleLenDays === null) {
      return { error: "จำนวนวันต่อรอบต้องเป็นจำนวนเต็มตั้งแต่ 1 ถึง 31" };
    }
  } else if (form.payCycleLenDays.trim() !== "") {
    payCycleLenDays = parseIntegerInRange(form.payCycleLenDays, 1, 31);
  }

  const otBatchesPerMonth = parseIntegerInRange(form.otBatchesPerMonth, 0, 31);
  if (otBatchesPerMonth === null) {
    return { error: "รอบ OT ต่อเดือนต้องเป็นจำนวนเต็มตั้งแต่ 0 ถึง 31" };
  }

  const otCutoffDays = parseIntegerInRange(form.otCutoffDays, 0, 28);
  if (otCutoffDays === null) {
    return { error: "OT ตัดรอบก่อนเงินเดือนต้องเป็นจำนวนเต็มตั้งแต่ 0 ถึง 28 วัน" };
  }

  const paidLeaveDaysPerYear = parseIntegerInRange(form.paidLeavePerYear, 0, 365);
  if (paidLeaveDaysPerYear === null) {
    return { error: "ลามีจ่ายต่อปีต้องเป็นจำนวนเต็มตั้งแต่ 0 ถึง 365 วัน" };
  }

  return {
    payload: {
      ot_divisor: otDivisor,
      normal_ot_multiplier: normalOt,
      holiday_ot_multiplier: holidayOt,
      prorate_mode: form.prorateMode,
      absence_deduction: form.absenceDeduction,
      rounding_rule: form.roundingRule,
      sso_ceiling_override: ssoCeilingOverride,
      pay_frequency: form.payFrequency,
      pay_anchor_day: payAnchorDay,
      pay_cycle_len_days: payCycleLenDays,
      ot_batches_per_month: otBatchesPerMonth,
      ot_cutoff_days: otCutoffDays,
      paid_leave_days_per_year: paidLeaveDaysPerYear,
    },
  };
}

export default function SettingsPayrollPage() {
  const toast = useToast();
  const { workspaceUserId } = useWorkspaceRole();
  const userId = workspaceUserId;

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState<PayrollForm>(DEFAULT_FORM);
  const [baseline, setBaseline] = useState<PayrollForm>(DEFAULT_FORM);

  // Mini-calculator state (unsaved values preview)
  const [calcBase, setCalcBase] = useState("15000");
  const [calcAbsent, setCalcAbsent] = useState("");

  function updateField<K extends keyof PayrollForm>(key: K, value: PayrollForm[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
    setSaved(false);
    setError("");
  }

  useEffect(() => {
    if (!userId) return;
    setLoading(true);
    supabase
      .from("client_payroll_settings")
      .select("*")
      .eq("user_id", userId)
      .maybeSingle()
      .then(({ data }) => {
        const loaded = data ? formFromSettings(data as ClientPayrollSettings) : DEFAULT_FORM;
        setForm(loaded);
        setBaseline(loaded);
        setSaved(false);
        setError("");
        setLoading(false);
      });
  }, [userId]);

  const isDirty = PAYROLL_FORM_KEYS.some((key) => form[key] !== baseline[key]);

  const draftEngineSettings: EngineSettings = {
    ot_divisor: parseFloat(form.otDivisor) || 30,
    normal_ot_multiplier: parseFloat(form.normalOtMultiplier) || 1.5,
    holiday_ot_multiplier: parseFloat(form.holidayOtMultiplier) || 3.0,
    prorate_mode: form.prorateMode as EngineSettings["prorate_mode"],
    absence_deduction: form.absenceDeduction,
    rounding_rule: form.roundingRule as EngineSettings["rounding_rule"],
    sso_ceiling_override:
      form.ssoCeilingOverride.trim() === "" ? null : parseFloat(form.ssoCeilingOverride),
  };

  const calcBaseNum = parseFloat(calcBase) || 0;
  const calcPreview = calculateBreakdown(
    {
      salary_type: "monthly",
      base_salary: calcBaseNum,
      days_worked: null,
      absent_days: calcAbsent.trim() === "" ? null : parseFloat(calcAbsent) || 0,
      ot_entries: [],
      additions: [],
      deductions: [],
    },
    draftEngineSettings,
    new Date().getMonth() + 1,
    new Date().getFullYear(),
  );

  const cyclePreviewWin =
    form.payFrequency !== "monthly"
      ? suggestNextWindow(
          form.payFrequency,
          {
            anchorDay: parseInt(form.payAnchorDay) || 1,
            cycleLenDays: parseInt(form.payCycleLenDays) || undefined,
          },
          null,
        )
      : null;

  async function handleSave() {
    if (!userId) return;
    setSaved(false);
    setError("");
    const validation = validatePayrollForm(form);
    if ("error" in validation) {
      setError(validation.error);
      toast.error(validation.error);
      return;
    }

    setSaving(true);
    const payload = {
      user_id: userId,
      ...validation.payload,
    };
    // Pre-migration fallback: new columns may not exist yet — retry without them.
    let { error: saveErr } = await supabase
      .from("client_payroll_settings")
      .upsert(payload, { onConflict: "user_id" });
    if (saveErr?.code === "42703") {
      const {
        ot_batches_per_month: _omit,
        ot_cutoff_days: _omit2,
        paid_leave_days_per_year: _omit3,
        ...legacy
      } = payload;
      ({ error: saveErr } = await supabase
        .from("client_payroll_settings")
        .upsert(legacy, { onConflict: "user_id" }));
    }

    if (saveErr) {
      const message = saveErr.message || "บันทึกไม่สำเร็จ";
      setError(message);
      toast.error(message);
    } else {
      setBaseline(form);
      setSaved(true);
      toast.success("บันทึกแล้ว");
    }
    setSaving(false);
  }

  function handleDiscard() {
    setForm(baseline);
    setError("");
    setSaved(false);
  }

  if (loading)
    return (
      <AppShell width="form" title="ตั้งค่า > เงินเดือน">
        <SettingsPageSkeleton />
      </AppShell>
    );

  return (
    <AppShell width="form" title="ตั้งค่า > เงินเดือน">
      <div className="space-y-4">
        <SettingsTabs activePath="/settings/payroll" />

        {/* Calculation conventions */}
        <SectionCard
          title="กฎการคำนวณ"
          description="ตั้งค่าวิธีแปลงเงินเดือนรายเดือนเป็นอัตรารายวัน/รายชั่วโมง การหักวันขาดงาน และการปัดเศษ"
        >
          <div className="divide-y divide-line-faint">
            <SettingRow label="ฐานคำนวณรายวัน" controlWidthClass="sm:w-[260px]">
              <Select
                value={form.prorateMode}
                onChange={(e) => updateField("prorateMode", e.target.value)}
              >
                <option value="fixed_30">ค่าคงที่ (ตามตัวหารด้านล่าง)</option>
                <option value="actual_days">จำนวนวันจริงของเดือน</option>
              </Select>
            </SettingRow>
            <SettingRow label="กฎการปัดเศษ" controlWidthClass="sm:w-[260px]">
              <Select
                value={form.roundingRule}
                onChange={(e) => updateField("roundingRule", e.target.value)}
              >
                <option value="round">ปัดเศษปกติ (0.5 ขึ้นไป)</option>
                <option value="floor">ปัดลง (ฝ่ายนายจ้าง)</option>
                <option value="ceil">ปัดขึ้น (ฝ่ายพนักงาน)</option>
              </Select>
            </SettingRow>
            <SettingRow
              label="หักค่าจ้างเมื่อขาดงาน"
              description={form.absenceDeduction ? "หักอัตโนมัติตามวันขาด" : "ไม่หัก (บันทึกเอง)"}
              controlAlign="right"
            >
              <Switch
                checked={form.absenceDeduction}
                onChange={(checked) => updateField("absenceDeduction", checked)}
              />
            </SettingRow>
            <SettingRow
              label="เพดานประกันสังคม (บาท)"
              description="เว้นว่าง = ตามกฎหมาย"
              controlWidthClass="sm:w-[220px]"
            >
              <Input
                type="number"
                min="0"
                value={form.ssoCeilingOverride}
                onChange={(e) => updateField("ssoCeilingOverride", e.target.value)}
                placeholder="17500"
              />
            </SettingRow>
          </div>
        </SectionCard>

        {/* OT */}
        <SectionCard
          title="การคำนวณ OT (ล่วงเวลา)"
          description="ตั้งค่าอัตราการคำนวณค่าแรงล่วงเวลา ใช้กับระบบจัดการเงินเดือน"
        >
          <div className="divide-y divide-line-faint">
            <SettingRow
              label="ตัวหารอัตรารายชั่วโมง"
              description={
                form.prorateMode === "actual_days"
                  ? 'ใช้จำนวนวันจริงของเดือนแทนตัวหารนี้ (ตั้ง "ฐานคำนวณรายวัน" ด้านบน)'
                  : "อัตรารายชั่วโมง = เงินเดือน ÷ ตัวหาร ÷ 8 (ค่าเริ่มต้น: 30 วัน)"
              }
              controlWidthClass="sm:w-[160px]"
            >
              <Input
                type="number"
                min="1"
                value={form.otDivisor}
                onChange={(e) => updateField("otDivisor", e.target.value)}
                placeholder="30"
              />
            </SettingRow>
            <SettingRow
              label="OT ปกติ (เท่า)"
              description="ค่าคูณสำหรับ OT วันปกติ (ค่าเริ่มต้น: 1.5×)"
              controlWidthClass="sm:w-[160px]"
            >
              <Input
                type="number"
                min="0"
                step="0.5"
                value={form.normalOtMultiplier}
                onChange={(e) => updateField("normalOtMultiplier", e.target.value)}
                placeholder="1.5"
              />
            </SettingRow>
            <SettingRow
              label="OT วันหยุด (เท่า)"
              description="ค่าคูณสำหรับ OT วันหยุด (ค่าเริ่มต้น: 3×)"
              controlWidthClass="sm:w-[160px]"
            >
              <Input
                type="number"
                min="0"
                step="0.5"
                value={form.holidayOtMultiplier}
                onChange={(e) => updateField("holidayOtMultiplier", e.target.value)}
                placeholder="3.0"
              />
            </SettingRow>
          </div>
        </SectionCard>

        {/* Pay cycle */}
        <SectionCard
          title="รอบการจ่ายเงิน"
          description="เงินเดือนกับ OT จ่ายแยกกันได้คนละรอบ ระบบจะเสนอช่วงรอบถัดไปให้อัตโนมัติ (ภาษี/ประกันสังคมสรุปตามเดือนเสมอ)"
        >
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Select
                label="ความถี่การจ่าย"
                value={form.payFrequency}
                onChange={(e) => updateField("payFrequency", e.target.value as PayFrequency)}
              >
                <option value="monthly">รายเดือน</option>
                <option value="semimonthly">ครึ่งเดือน (2 ครั้ง/เดือน)</option>
                <option value="weekly">รายสัปดาห์</option>
                <option value="custom">กำหนดเอง (ทุก N วัน)</option>
              </Select>

              {form.payFrequency === "semimonthly" && (
                <Input
                  label="วันตัดรอบ (1–27)"
                  type="number"
                  min="1"
                  max="27"
                  value={form.payAnchorDay}
                  onChange={(e) => updateField("payAnchorDay", e.target.value)}
                  placeholder="15"
                />
              )}

              {form.payFrequency === "custom" && (
                <Input
                  label="จำนวนวันต่อรอบ"
                  type="number"
                  min="1"
                  max="31"
                  value={form.payCycleLenDays}
                  onChange={(e) => updateField("payCycleLenDays", e.target.value)}
                  placeholder="5"
                />
              )}

              <Input
                label="รอบ OT ต่อเดือน"
                type="number"
                min="0"
                max="31"
                value={form.otBatchesPerMonth}
                onChange={(e) => updateField("otBatchesPerMonth", e.target.value)}
                placeholder="0"
              />
              <Input
                label="OT ตัดรอบก่อนเงินเดือน (วัน)"
                type="number"
                min="0"
                max="28"
                value={form.otCutoffDays}
                onChange={(e) => updateField("otCutoffDays", e.target.value)}
                placeholder="0"
              />
              <Input
                label="ลามีจ่ายต่อปี (วัน)"
                type="number"
                min="0"
                max="365"
                value={form.paidLeavePerYear}
                onChange={(e) => updateField("paidLeavePerYear", e.target.value)}
                placeholder="0"
              />
            </div>
            <p className="text-label text-ink-400">
              0 = จ่าย OT ตามจริงไม่กำหนดจำนวนรอบ (เช่น จ่ายแยกจากเงินเดือนเดือนละหลายครั้ง) —
              ตัวเลขนี้ใช้ตรวจเช็ครอบ OT ว่าครบตามแผนในหน้าสรุปทั้งเดือน
            </p>

            {cyclePreviewWin && (
              <p className="text-label text-primary-deep bg-primary-soft rounded-control px-3 py-2 inline-block">
                ตัวอย่างช่วงรอบถัดไป: {formatPayRangeLabel(cyclePreviewWin)} (
                {cyclePreviewWin.start} → {cyclePreviewWin.end})
              </p>
            )}
          </div>
        </SectionCard>

        {/* Mini-calculator */}
        <SectionCard
          title="ทดลองคำนวณ"
          description="ใช้ค่าที่กรอกด้านบน (ยังไม่บันทึก) คำนวณตัวอย่างสลิปพนักงานรายเดือน"
        >
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="เงินเดือนฐาน (บาท)"
                type="number"
                min="0"
                value={calcBase}
                onChange={(e) => setCalcBase(e.target.value)}
                placeholder="15000"
              />
              <Input
                label="วันขาดงานในรอบ"
                type="number"
                min="0"
                step="0.5"
                value={calcAbsent}
                onChange={(e) => setCalcAbsent(e.target.value)}
                placeholder="0"
              />
            </div>

            <div className="rounded-control border border-card-border bg-paper-field p-4 space-y-1.5 text-body">
              <div className="flex justify-between">
                <span className="text-ink-500">ค่าแรงรวม (หลังหักวันขาด)</span>
                <span className="tabular-nums font-medium">
                  ฿{calcPreview.gross_pay.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-500">ประกันสังคม (พนักงาน 5%)</span>
                <span className="tabular-nums font-medium text-danger">
                  -฿{calcPreview.sso_employee.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-ink-500">ภาษีหัก ณ ที่จ่าย</span>
                <span className="tabular-nums font-medium text-danger">
                  -฿
                  {calcPreview.withholding_tax.toLocaleString("th-TH", {
                    minimumFractionDigits: 2,
                  })}
                </span>
              </div>
              <div className="flex justify-between border-t border-card-border pt-1.5 mt-1.5">
                <span className="font-semibold">เงินเดือนสุทธิ</span>
                <span className="tabular-nums font-semibold text-primary-deep">
                  ฿{calcPreview.net_pay.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                </span>
              </div>
            </div>
          </div>
        </SectionCard>

        <SaveBar
          tone={error ? "error" : isDirty ? "dirty" : saved ? "success" : "muted"}
          label={
            error ||
            (isDirty
              ? "มีการเปลี่ยนแปลงที่ยังไม่ได้บันทึก"
              : saved
                ? "บันทึกแล้ว"
                : "การตั้งค่าใช้กับระบบจัดการเงินเดือน")
          }
          onSave={handleSave}
          saving={saving}
          disabled={!isDirty}
          onDiscard={isDirty && !saving ? handleDiscard : undefined}
        />
      </div>
    </AppShell>
  );
}
