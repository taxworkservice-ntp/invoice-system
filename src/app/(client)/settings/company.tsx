import { useState, useEffect, useCallback, useRef } from "react";
import { supabase } from "../../../lib/supabase";
import { useAuth, useClientProfile } from "../../../hooks/useAuth";
import { useBankAccounts } from "../../../hooks/useBankAccounts";
import { useClientFeatures } from "../../../hooks/useClientFeatures";
import { AppShell } from "../../../components/layout/AppShell";
import { SectionCard } from "../../../components/ui/SectionCard";
import { SettingRow } from "../../../components/ui/SettingRow";
import { Switch } from "../../../components/ui/Switch";
import { Button } from "../../../components/ui/Button";
import { SaveBar } from "../../../components/ui/SaveBar";
import { Input } from "../../../components/ui/Input";
import { Modal } from "../../../components/ui/Modal";
import { SettingsPageSkeleton, SettingsRowsSkeleton } from "./_components/SettingsSkeleton";
import { useToast } from "../../../hooks/useToast";
import { SettingsTabs } from "./_components/SettingsTabs";
import { isValidThaiId } from "../../../lib/thaiId";
import type { ClientProfile, BankAccount } from "../../../types";

export default function SettingsCompanyPage() {
  const { profile } = useAuth();
  const { clientProfile, loading, setClientProfile } = useClientProfile(profile?.id);
  const { hasFeature, loading: featuresLoading } = useClientFeatures(profile?.id);
  const toast = useToast();
  const {
    bankAccounts,
    loading: bankLoading,
    refetch: refetchBankAccounts,
    updateBankAccountLocal,
    removeBankAccountLocal,
  } = useBankAccounts(profile?.id);

  const [companyNameTh, setCompanyNameTh] = useState("");
  const [companyNameEn, setCompanyNameEn] = useState("");
  const [taxId, setTaxId] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [contactName, setContactName] = useState("");
  const [ssoAccountNo, setSsoAccountNo] = useState("");
  const [ssoBranchNo, setSsoBranchNo] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [showAvatars, setShowAvatars] = useState(false);
  const [savingAvatars, setSavingAvatars] = useState(false);

  const [bankName, setBankName] = useState("");
  const [bankAccount, setBankAccount] = useState("");
  const [accountHolder, setAccountHolder] = useState("");
  const [bankError, setBankError] = useState("");
  const [savingBank, setSavingBank] = useState(false);
  const [editingBankId, setEditingBankId] = useState<string | null>(null);
  const [deleteBankTarget, setDeleteBankTarget] = useState<BankAccount | null>(null);

  const hydratedWorkspaceRef = useRef<string | null>(null);
  const workspaceId = profile?.workspace_user_id ?? profile?.id ?? null;
  const showSsoSettings = featuresLoading || hasFeature("payroll");

  const hydrateFromProfile = useCallback(
    (source?: ClientProfile | null) => {
      const p = source ?? clientProfile;
      if (!p) return;
      setCompanyNameTh(p.company_name_th || "");
      setCompanyNameEn(p.company_name_en || "");
      setTaxId(p.tax_id || "");
      setAddress(p.address || "");
      setPhone(p.phone || "");
      setContactName(p.contact_name || "");
      setSsoAccountNo(p.sso_account_no || "");
      setSsoBranchNo(p.sso_branch_no || "000000");
      setShowAvatars(p.show_customer_avatars === true);
    },
    [clientProfile],
  );

  useEffect(() => {
    if (!clientProfile) {
      hydratedWorkspaceRef.current = null;
      return;
    }
    const workspaceKey = workspaceId ?? "current";
    if (hydratedWorkspaceRef.current === workspaceKey) return;
    hydratedWorkspaceRef.current = workspaceKey;
    hydrateFromProfile(clientProfile);
  }, [clientProfile, workspaceId, hydrateFromProfile]);

  function startAddBank() {
    setEditingBankId(null);
    setBankName("");
    setBankAccount("");
    setAccountHolder("");
    setBankError("");
  }

  function startEditBank(account: BankAccount) {
    setEditingBankId(account.id);
    setBankName(account.bank_name);
    setBankAccount(account.account_number);
    setAccountHolder(account.account_holder_name || "");
    setBankError("");
  }

  async function syncLegacyBank(userId: string, account: BankAccount | null) {
    const payload: Partial<ClientProfile> = {
      bank_name: account?.bank_name || null,
      bank_account: account?.account_number || null,
    };
    const { error: syncErr } = await supabase
      .from("client_profiles")
      .update(payload)
      .eq("user_id", userId);
    if (syncErr) throw new Error(syncErr.message);
    setClientProfile((prev) => (prev ? ({ ...prev, ...payload } as ClientProfile) : prev));
  }

  async function handleSaveBank() {
    if (!profile) return;
    if (!bankName.trim() || !bankAccount.trim()) {
      setBankError("กรุณากรอกชื่อธนาคารและเลขที่บัญชี");
      return;
    }
    setSavingBank(true);
    setBankError("");

    try {
      if (!editingBankId) {
        const { data, error: err } = await supabase
          .from("bank_accounts")
          .insert({
            user_id: profile.id,
            bank_name: bankName.trim(),
            account_number: bankAccount.trim(),
            account_holder_name: accountHolder.trim() || null,
            is_primary: bankAccounts.length === 0,
            sort_order: bankAccounts.length,
          })
          .select("*")
          .single();

        if (err) {
          setBankError(err.message);
          toast.error(err.message);
          return;
        }

        const wasFirstAccount = bankAccounts.length === 0;
        await refetchBankAccounts();
        startAddBank();
        toast.success("เพิ่มบัญชีธนาคารแล้ว");
        if (wasFirstAccount) {
          try {
            await syncLegacyBank(profile.id, data as BankAccount);
          } catch (syncErr) {
            const msg =
              syncErr instanceof Error ? syncErr.message : "ซิงก์ข้อมูลบัญชีธนาคารไม่สำเร็จ";
            setBankError(msg);
            toast.error(msg);
          }
        }
      } else {
        const editingId = editingBankId;
        const { error: err } = await supabase
          .from("bank_accounts")
          .update({
            bank_name: bankName.trim(),
            account_number: bankAccount.trim(),
            account_holder_name: accountHolder.trim() || null,
          })
          .eq("id", editingId);

        if (err) {
          setBankError(err.message);
          toast.error(err.message);
          return;
        }

        updateBankAccountLocal(editingId, {
          bank_name: bankName.trim(),
          account_number: bankAccount.trim(),
          account_holder_name: accountHolder.trim() || null,
        });
        const updated = bankAccounts.find((b) => b.id === editingId);
        startAddBank();
        toast.success("บันทึกบัญชีธนาคารแล้ว");
        if (updated?.is_primary) {
          try {
            await syncLegacyBank(profile.id, {
              ...updated,
              bank_name: bankName.trim(),
              account_number: bankAccount.trim(),
            } as BankAccount);
          } catch (syncErr) {
            const msg =
              syncErr instanceof Error ? syncErr.message : "ซิงก์ข้อมูลบัญชีธนาคารไม่สำเร็จ";
            setBankError(msg);
            toast.error(msg);
          }
        }
      }
    } finally {
      setSavingBank(false);
    }
  }

  async function handleSetPrimary(account: BankAccount) {
    if (!profile) return;
    setBankError("");
    const previousPrimary = bankAccounts.find((b) => b.is_primary) || null;
    const { error: err } = await supabase
      .from("bank_accounts")
      .update({ is_primary: false })
      .eq("user_id", profile.id)
      .eq("is_primary", true);
    if (err) {
      setBankError(err.message);
      toast.error(err.message);
      return;
    }
    const { error: err2 } = await supabase
      .from("bank_accounts")
      .update({ is_primary: true })
      .eq("id", account.id);
    if (err2) {
      let msg = err2.message;
      if (previousPrimary) {
        const { error: rollbackErr } = await supabase
          .from("bank_accounts")
          .update({ is_primary: true })
          .eq("id", previousPrimary.id);
        if (rollbackErr) {
          msg = `${err2.message} (กู้คืนบัญชีหลักเดิมไม่สำเร็จ: ${rollbackErr.message})`;
        }
      }
      setBankError(msg);
      toast.error(msg);
      await refetchBankAccounts();
      return;
    }
    await refetchBankAccounts();
    try {
      await syncLegacyBank(profile.id, account);
    } catch (syncErr) {
      const msg = syncErr instanceof Error ? syncErr.message : "ซิงก์ข้อมูลบัญชีธนาคารไม่สำเร็จ";
      setBankError(msg);
      toast.error(msg);
      return;
    }
    toast.success("ตั้งเป็นบัญชีหลักแล้ว");
  }

  function requestDeleteBank(account: BankAccount) {
    if (account.is_primary) {
      const msg = "ไม่สามารถลบบัญชีหลักได้ ตั้งบัญชีอื่นเป็นหลักก่อน";
      setBankError(msg);
      toast.error(msg);
      return;
    }
    setDeleteBankTarget(account);
  }

  async function confirmDeleteBank() {
    if (!profile || !deleteBankTarget) return;
    const target = deleteBankTarget;
    setDeleteBankTarget(null);
    setBankError("");
    const { error: err } = await supabase.from("bank_accounts").delete().eq("id", target.id);
    if (err) {
      setBankError(err.message);
      toast.error(err.message);
      return;
    }
    removeBankAccountLocal(target.id);
    if (editingBankId === target.id) startAddBank();
    toast.success("ลบบัญชีธนาคารแล้ว");
  }

  async function handleToggleAvatars(on: boolean) {
    if (!profile || !clientProfile) return;
    setShowAvatars(on);
    setSavingAvatars(true);
    const { error: err } = await supabase
      .from("client_profiles")
      .update({ show_customer_avatars: on })
      .eq("user_id", profile.id);
    if (err) {
      // Revert: pre-migration DBs (42703) or real errors must not lie in the UI.
      setShowAvatars(clientProfile.show_customer_avatars === true);
      toast.error(
        err.code === "42703"
          ? "ยังไม่พบการตั้งค่านี้ — ให้ผู้ดูแลระบบรัน migration ก่อน"
          : err.message,
      );
    } else {
      setClientProfile((prev) =>
        prev ? ({ ...prev, show_customer_avatars: on } as ClientProfile) : prev,
      );
      toast.success(on ? "แสดง avatar ลูกค้าแล้ว" : "ซ่อน avatar ลูกค้าแล้ว");
    }
    setSavingAvatars(false);
  }

  async function handleSave() {
    if (!profile || !clientProfile) return;
    setSaving(true);
    setError("");
    setSaved(false);

    if (!companyNameTh.trim()) {
      setError("กรุณากรอกชื่อบริษัท (ภาษาไทย)");
      setSaving(false);
      return;
    }

    const trimmedTaxId = taxId.trim();
    if (trimmedTaxId && !isValidThaiId(trimmedTaxId)) {
      setError("เลขที่ผู้เสียภาษีไม่ถูกต้อง กรุณาตรวจสอบ 13 หลักและหลักตรวจสอบ");
      setSaving(false);
      return;
    }

    const payload = {
      company_name_th: companyNameTh.trim(),
      company_name_en: companyNameEn.trim() || null,
      tax_id: trimmedTaxId || null,
      address: address || null,
      phone: phone || null,
      contact_name: contactName.trim() || null,
      sso_account_no: ssoAccountNo.trim() || null,
      sso_branch_no: ssoBranchNo.trim() || "000000",
    };

    let { error: err } = await supabase
      .from("client_profiles")
      .update(payload)
      .eq("user_id", profile.id);

    // Pre-migration fallback: SSO identifier columns missing.
    if (err?.code === "42703") {
      const { sso_account_no: _a, sso_branch_no: _b, ...legacy } = payload;
      ({ error: err } = await supabase
        .from("client_profiles")
        .update(legacy)
        .eq("user_id", profile.id));
      if (!err) {
        const savedProfile = { ...clientProfile, ...legacy } as ClientProfile;
        setClientProfile((prev) => (prev ? ({ ...prev, ...legacy } as ClientProfile) : prev));
        hydrateFromProfile(savedProfile);
        setSaved(true);
        toast.success("บันทึกแล้ว");
        toast.error("เลขประกันสังคมยังไม่ถูกบันทึก — ให้ผู้ดูแลระบบรัน migration ก่อน");
        setSaving(false);
        return;
      }
    }

    if (err) {
      setError(err.message);
      toast.error(err.message);
    } else {
      const savedProfile = { ...clientProfile, ...payload } as ClientProfile;
      setSaved(true);
      toast.success("บันทึกแล้ว");
      setClientProfile((prev) => (prev ? ({ ...prev, ...payload } as ClientProfile) : prev));
      hydrateFromProfile(savedProfile);
    }
    setSaving(false);
  }

  if (loading)
    return (
      <AppShell width="form" title="ตั้งค่า > ข้อมูลบริษัท">
        <SettingsPageSkeleton />
      </AppShell>
    );

  const isDirty =
    companyNameTh !== (clientProfile?.company_name_th || "") ||
    companyNameEn !== (clientProfile?.company_name_en || "") ||
    taxId !== (clientProfile?.tax_id || "") ||
    address !== (clientProfile?.address || "") ||
    phone !== (clientProfile?.phone || "") ||
    contactName !== (clientProfile?.contact_name || "") ||
    ssoAccountNo !== (clientProfile?.sso_account_no || "") ||
    ssoBranchNo !== (clientProfile?.sso_branch_no || "000000");
  const taxIdInvalid = taxId !== "" && !isValidThaiId(taxId);

  return (
    <AppShell width="form" title="ตั้งค่า > ข้อมูลบริษัท">
      <div className="space-y-4">
        <SettingsTabs activePath="/settings/company" />

        <SectionCard title="ข้อมูลบริษัท" description="ข้อมูลที่พิมพ์บนเอกสารทุกฉบับ">
          <div className="divide-y divide-line-faint">
            <SettingRow label="ชื่อบริษัท (ภาษาไทย) *" controlWidthClass="sm:flex-1 sm:max-w-none">
              <Input
                value={companyNameTh}
                onChange={(e) => {
                  setCompanyNameTh(e.target.value);
                  setSaved(false);
                }}
                placeholder="บริษัท มาลี จำกัด"
              />
            </SettingRow>
            <SettingRow label="ชื่อบริษัท (ภาษาอังกฤษ)" controlWidthClass="sm:flex-1 sm:max-w-none">
              <Input
                value={companyNameEn}
                onChange={(e) => {
                  setCompanyNameEn(e.target.value);
                  setSaved(false);
                }}
                placeholder="Malee Co., Ltd. (ไม่บังคับ)"
              />
            </SettingRow>
            <SettingRow
              label="เลขที่ผู้เสียภาษี"
              description="13 หลัก จำเป็นสำหรับใบกำกับภาษี"
              controlWidthClass="sm:w-[240px]"
            >
              <Input
                value={taxId}
                onChange={(e) => {
                  setTaxId(e.target.value.replace(/\D/g, "").slice(0, 13));
                  setSaved(false);
                }}
                placeholder="0000000000000"
                maxLength={13}
                inputMode="numeric"
                error={
                  taxIdInvalid
                    ? "เลขที่ผู้เสียภาษีไม่ถูกต้อง (ต้องเป็น 13 หลักและผ่านการตรวจสอบหลักตรวจสอบ)"
                    : undefined
                }
              />
            </SettingRow>
            <div className="py-2.5">
              <label className="block text-label font-medium text-ink-700 mb-1">ที่อยู่</label>
              <textarea
                value={address}
                onChange={(e) => {
                  setAddress(e.target.value);
                  setSaved(false);
                }}
                placeholder="ที่อยู่สำหรับพิมพ์บนเอกสาร"
                rows={3}
                className="w-full px-3 py-2 text-body border border-card-border rounded-control bg-white focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 placeholder:text-ink-400 resize-none"
              />
            </div>
            <SettingRow label="เบอร์โทรศัพท์" controlWidthClass="sm:w-[240px]">
              <Input
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  setSaved(false);
                }}
              />
            </SettingRow>
            <SettingRow
              label="ชื่อผู้ติดต่อ / ชื่อเจ้าของ"
              description="ใช้สำหรับข้อความทักทายในแอป"
              controlWidthClass="sm:flex-1 sm:max-w-none"
            >
              <Input
                value={contactName}
                onChange={(e) => {
                  setContactName(e.target.value);
                  setSaved(false);
                }}
                placeholder="ชื่อที่ใช้แสดงในการทักทาย"
              />
            </SettingRow>
          </div>
        </SectionCard>

        <SectionCard title="การแสดงผล" description="เลือกรายการที่แสดงในหน้ารายการของบริษัทคุณ">
          <div className="py-1.5">
            <Switch
              checked={showAvatars}
              onChange={(on) => {
                void handleToggleAvatars(on);
              }}
              label="แสดง avatar ลูกค้า"
              disabled={savingAvatars}
            />
            <p className="mt-1.5 text-label leading-relaxed text-ink-300">
              ปิดแล้วรายการลูกค้าจะแสดงชื่ออย่างเดียว ไม่มีช่อง avatar —
              กล่องว่างของลูกค้าที่ตั้งซ่อนไว้เป็นรายคนก็จะหายไปด้วย
            </p>
          </div>
        </SectionCard>

        {showSsoSettings && (
          <SectionCard
            title="ประกันสังคม (นายจ้าง)"
            description="เลขที่บัญชีและสาขาที่ใช้บนรายงาน สปส.1-10"
          >
            <div className="divide-y divide-line-faint">
              <SettingRow
                label="เลขที่บัญชีนายจ้าง"
                description="เลขที่บัญชีประกันสังคมของสถานประกอบการ"
                controlWidthClass="sm:w-[240px]"
              >
                <Input
                  value={ssoAccountNo}
                  onChange={(e) => {
                    setSsoAccountNo(e.target.value.replace(/\D/g, "").slice(0, 20));
                    setSaved(false);
                  }}
                  placeholder="เช่น 1000001234"
                  inputMode="numeric"
                />
              </SettingRow>
              <SettingRow
                label="ลำดับที่สาขา"
                description="สำนักงานใหญ่ใช้ 000000"
                controlWidthClass="sm:w-[240px]"
              >
                <Input
                  value={ssoBranchNo}
                  onChange={(e) => {
                    setSsoBranchNo(e.target.value.replace(/\D/g, "").slice(0, 6));
                    setSaved(false);
                  }}
                  placeholder="000000"
                  inputMode="numeric"
                  maxLength={6}
                />
              </SettingRow>
            </div>
          </SectionCard>
        )}

        <SectionCard
          title="บัญชีธนาคาร"
          description="เพิ่มได้หลายบัญชี เลือกตอนรับชำระเงินแบบโอนและแสดงบนเอกสาร"
        >
          {bankLoading ? (
            <SettingsRowsSkeleton rows={2} />
          ) : (
            <>
              {bankAccounts.length === 0 ? (
                <p className="text-label text-ink-300 mb-3">
                  ยังไม่มีบัญชีธนาคาร เพิ่มบัญชีแรกด้านล่าง
                </p>
              ) : (
                <div className="space-y-2 mb-4">
                  {bankAccounts.map((account) => (
                    <div
                      key={account.id}
                      className="flex items-center justify-between rounded-control border border-card-border px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="text-body font-medium text-ink-800 truncate">
                            {account.bank_name}
                          </p>
                          {account.is_primary && (
                            <span className="rounded bg-primary/10 px-1.5 py-0.5 text-label font-medium text-primary">
                              บัญชีหลัก
                            </span>
                          )}
                        </div>
                        <p className="text-label text-ink-500 truncate">
                          {account.account_number}
                          {account.account_holder_name ? ` · ${account.account_holder_name}` : ""}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {!account.is_primary && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleSetPrimary(account)}
                          >
                            ตั้งหลัก
                          </Button>
                        )}
                        <Button variant="ghost" size="sm" onClick={() => startEditBank(account)}>
                          แก้ไข
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => requestDeleteBank(account)}>
                          ลบ
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <div className="rounded-control border border-card-border bg-paper-field p-3">
                <p className="text-label font-semibold text-ink-300 mb-2">
                  {editingBankId ? "แก้ไขบัญชีธนาคาร" : "เพิ่มบัญชีธนาคาร"}
                </p>
                <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-3">
                  <Input
                    label="ชื่อธนาคาร"
                    value={bankName}
                    onChange={(e) => {
                      setBankName(e.target.value);
                      setBankError("");
                      setSaved(false);
                    }}
                    placeholder="ธนาคารกสิกรไทย"
                  />
                  <Input
                    label="เลขที่บัญชี"
                    value={bankAccount}
                    onChange={(e) => {
                      setBankAccount(e.target.value);
                      setBankError("");
                      setSaved(false);
                    }}
                    placeholder="XXX-X-XXXXX-X"
                  />
                  <Input
                    label="ชื่อบัญชี"
                    value={accountHolder}
                    onChange={(e) => {
                      setAccountHolder(e.target.value);
                      setBankError("");
                      setSaved(false);
                    }}
                    placeholder="บจก. ... (ไม่บังคับ)"
                  />
                </div>
                {bankError && (
                  <p role="alert" className="mt-2 text-label text-danger-text">
                    {bankError}
                  </p>
                )}
                <div className="mt-3 flex gap-2">
                  <Button onClick={handleSaveBank} disabled={savingBank}>
                    {savingBank
                      ? "กำลังบันทึก..."
                      : editingBankId
                        ? "บันทึกบัญชีธนาคาร"
                        : "เพิ่มบัญชีธนาคาร"}
                  </Button>
                  {editingBankId && (
                    <Button onClick={startAddBank} variant="ghost" size="sm">
                      ยกเลิก
                    </Button>
                  )}
                </div>
              </div>
            </>
          )}
        </SectionCard>

        <SaveBar
          tone={error ? "error" : isDirty ? "dirty" : saved ? "success" : "muted"}
          label={
            error ||
            (isDirty
              ? "ยังไม่ได้บันทึก"
              : saved
                ? "บันทึกแล้ว"
                : "การตั้งค่าทั้งหมดถูกบันทึกแล้ว")
          }
          onSave={handleSave}
          saving={saving}
          onDiscard={isDirty && !saving ? () => hydrateFromProfile() : undefined}
        />

        <Modal
          open={!!deleteBankTarget}
          onClose={() => setDeleteBankTarget(null)}
          title="ลบบัญชีธนาคาร"
        >
          <div className="space-y-4">
            <p className="text-body leading-6 text-ink-600">
              ต้องการลบบัญชี {deleteBankTarget?.bank_name} ({deleteBankTarget?.account_number})
              หรือไม่? การลบไม่สามารถย้อนกลับได้
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setDeleteBankTarget(null)}>
                ยกเลิก
              </Button>
              <Button variant="danger" onClick={() => void confirmDeleteBank()}>
                ลบบัญชีธนาคาร
              </Button>
            </div>
          </div>
        </Modal>
      </div>
    </AppShell>
  );
}
