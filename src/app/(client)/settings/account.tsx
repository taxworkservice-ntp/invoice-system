import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "../../../lib/supabase";
import { AppShell } from "../../../components/layout/AppShell";
import { SectionCard } from "../../../components/ui/SectionCard";
import { Button } from "../../../components/ui/Button";
import { Modal } from "../../../components/ui/Modal";
import { SettingsTabs } from "./_components/SettingsTabs";

interface PasswordFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  autoComplete: string;
  error?: string;
}

function PasswordField({
  id,
  label,
  value,
  onChange,
  placeholder,
  autoComplete,
  error,
}: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  const errorId = error ? `${id}-error` : undefined;
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-label font-medium text-ink-600">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={visible ? "text" : "password"}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          autoComplete={autoComplete}
          aria-invalid={error ? true : undefined}
          aria-describedby={errorId}
          className={`w-full min-h-11 md:min-h-0 pl-3 pr-16 py-2 text-body border rounded-control bg-white placeholder:text-ink-400 focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-colors ${error ? "border-danger" : "border-card-border"}`}
        />
        <button
          type="button"
          onClick={() => setVisible((current) => !current)}
          aria-label={visible ? `ซ่อน${label}` : `แสดง${label}`}
          aria-pressed={visible}
          className="absolute inset-y-0 right-0 flex items-center px-3 text-label text-ink-500 hover:text-ink-700"
        >
          {visible ? "ซ่อน" : "แสดง"}
        </button>
      </div>
      {error && (
        <p id={errorId} className="mt-1 text-label text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

interface PasswordFieldErrors {
  currentPassword?: string;
  newPassword?: string;
  newPasswordConfirm?: string;
}

export default function SettingsAccountPage() {
  const navigate = useNavigate();

  const [email, setEmail] = useState("");
  const [changingPassword, setChangingPassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newPasswordConfirm, setNewPasswordConfirm] = useState("");
  const [passwordSaved, setPasswordSaved] = useState(false);
  const [passwordError, setPasswordError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<PasswordFieldErrors>({});
  const [logoutOpen, setLogoutOpen] = useState(false);

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      if (data?.user?.email) setEmail(data.user.email);
    });
  }, []);

  async function resolveAuthEmail() {
    if (email) return email;
    const { data } = await supabase.auth.getUser();
    const nextEmail = data?.user?.email || "";
    if (nextEmail) setEmail(nextEmail);
    return nextEmail;
  }

  async function handleChangePassword() {
    setPasswordSaved(false);
    setPasswordError("");

    const nextErrors: PasswordFieldErrors = {};
    if (!currentPassword) {
      nextErrors.currentPassword = "กรุณากรอกรหัสผ่านปัจจุบัน";
    }
    if (!newPassword || newPassword.length < 6) {
      nextErrors.newPassword = "รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร";
    }
    if (newPassword !== newPasswordConfirm) {
      nextErrors.newPasswordConfirm = "รหัสผ่านใหม่ไม่ตรงกัน";
    }
    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setChangingPassword(true);
    try {
      const authEmail = await resolveAuthEmail();
      if (!authEmail) {
        setPasswordError("ไม่พบอีเมลของบัญชีนี้ กรุณาลองใหม่อีกครั้ง");
        return;
      }

      const { error: signInErr } = await supabase.auth.signInWithPassword({
        email: authEmail,
        password: currentPassword,
      });
      if (signInErr) {
        setFieldErrors({ currentPassword: "รหัสผ่านปัจจุบันไม่ถูกต้อง" });
        return;
      }

      const { error: updateErr } = await supabase.auth.updateUser({
        password: newPassword,
      });
      if (updateErr) {
        setPasswordError(updateErr.message);
      } else {
        setCurrentPassword("");
        setNewPassword("");
        setNewPasswordConfirm("");
        setPasswordSaved(true);
      }
    } finally {
      setChangingPassword(false);
    }
  }

  async function handleLogout() {
    await supabase.auth.signOut();
    navigate("/login");
  }

  return (
    <AppShell width="form" title="ตั้งค่า > บัญชี">
      <div className="space-y-4">
        <SettingsTabs activePath="/settings/account" />

        <SectionCard title="บัญชีผู้ใช้" description="อีเมลเข้าใช้งานและรหัสผ่าน">
          <div className="space-y-4">
            <div>
              <p className="text-label text-ink-300">อีเมล</p>
              <p className="text-body text-ink-900">{email}</p>
            </div>

            <div className="border-t border-line-faint pt-4">
              <p className="text-label font-medium text-ink-700 mb-2">เปลี่ยนรหัสผ่าน</p>
              <form
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleChangePassword();
                }}
              >
                <div className="space-y-3 max-w-sm">
                  <PasswordField
                    id="currentPassword"
                    label="รหัสผ่านปัจจุบัน"
                    value={currentPassword}
                    onChange={(value) => {
                      setCurrentPassword(value);
                      setFieldErrors((prev) => ({ ...prev, currentPassword: undefined }));
                      setPasswordError("");
                      setPasswordSaved(false);
                    }}
                    placeholder="รหัสผ่านปัจจุบัน"
                    autoComplete="current-password"
                    error={fieldErrors.currentPassword}
                  />
                  <PasswordField
                    id="newPassword"
                    label="รหัสผ่านใหม่"
                    value={newPassword}
                    onChange={(value) => {
                      setNewPassword(value);
                      setFieldErrors((prev) => ({ ...prev, newPassword: undefined }));
                      setPasswordError("");
                      setPasswordSaved(false);
                    }}
                    placeholder="รหัสผ่านอย่างน้อย 6 ตัวอักษร"
                    autoComplete="new-password"
                    error={fieldErrors.newPassword}
                  />
                  <PasswordField
                    id="newPasswordConfirm"
                    label="ยืนยันรหัสผ่านใหม่"
                    value={newPasswordConfirm}
                    onChange={(value) => {
                      setNewPasswordConfirm(value);
                      setFieldErrors((prev) => ({ ...prev, newPasswordConfirm: undefined }));
                      setPasswordError("");
                      setPasswordSaved(false);
                    }}
                    placeholder="ใส่รหัสผ่านอีกครั้ง"
                    autoComplete="new-password"
                    error={fieldErrors.newPasswordConfirm}
                  />
                </div>

                {passwordError && (
                  <p role="alert" className="mt-3 text-label text-danger-text">
                    {passwordError}
                  </p>
                )}
                {passwordSaved && (
                  <p className="mt-3 text-label text-success-text">เปลี่ยนรหัสผ่านเรียบร้อยแล้ว</p>
                )}

                <Button
                  type="submit"
                  disabled={changingPassword}
                  className="mt-4"
                >
                  {changingPassword ? "กำลังเปลี่ยน..." : "เปลี่ยนรหัสผ่าน"}
                </Button>
              </form>
            </div>

            <div className="border-t border-line-faint pt-4">
              <button
                type="button"
                onClick={() => setLogoutOpen(true)}
                className="inline-flex min-h-11 items-center text-danger-text text-body font-medium hover:underline md:min-h-0"
              >
                ออกจากระบบ
              </button>
            </div>
          </div>
        </SectionCard>
      </div>

      <Modal open={logoutOpen} onClose={() => setLogoutOpen(false)} title="ออกจากระบบ">
        <div className="space-y-4">
          <p className="text-body text-ink-600">คุณแน่ใจว่าต้องการออกจากระบบใช่หรือไม่?</p>
          <div className="flex gap-2 justify-end">
            <Button variant="secondary" onClick={() => setLogoutOpen(false)}>
              ยกเลิก
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                void handleLogout();
              }}
            >
              ออกจากระบบ
            </Button>
          </div>
        </div>
      </Modal>
    </AppShell>
  );
}
