import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  Plus,
  Trash2,
  History,
  Pencil,
  UserRoundX,
  AlertCircle,
  Repeat,
  Check,
  Circle,
  Paperclip,
  ExternalLink,
  Download,
  RotateCcw,
} from "lucide-react";
import { AppShell } from "../../../components/layout/AppShell";
import { Button } from "../../../components/ui/Button";
import { Input, Select } from "../../../components/ui/Input";
import { DateInput } from "../../../components/ui/DateInput";
import { EmptyState } from "../../../components/ui/EmptyState";
import { SearchInput } from "../../../components/ui/SearchInput";
import { StatusBadge } from "../../../components/ui/StatusBadge";
import { Spinner } from "../../../components/ui/Spinner";
import { Modal } from "../../../components/ui/Modal";
import { ActionMenu, type ActionMenuSection } from "../../../components/ui/ActionMenu";
import { Money } from "../../../components/ui/Money";
import { TabList } from "../../../components/ui/TabList";
import { Toolbar } from "../../../components/ui/Toolbar";
import { Skeleton, SkeletonTable } from "../../../components/ui/Skeleton";
import { SummaryRow } from "../../../components/home/SummaryRow";
import { PayrollTabs } from "../../../components/payroll/PayrollTabs";
import { resolvePayrollTabsVisibility } from "../../../lib/payroll/visibility";
import { isValidThaiId, splitInsuredName } from "../../../lib/payroll/ssoExport";
import { currentAgeYears, wasSixtyAtHire } from "../../../lib/payroll/ssoEligibility";
import { TABLE } from "../../../lib/tableStyles";
import { formatCurrency } from "../../../lib/format";
import { daysSinceDate, formatDocDate, toEraYear, type YearEra } from "../../../lib/dates";
import { useDocDate } from "../../../components/YearEraProvider";
import { useTableSort } from "../../../components/ui/useTableSort";
import { SortableTh } from "../../../components/ui/SortableTh";
import { supabase } from "../../../lib/supabase";
import { deleteFromR2, getR2PresignedUrl } from "../../../lib/r2";
import { ImageUpload, type UploadedFileMeta } from "../../../components/ui/ImageUpload";
import { downloadBlob } from "../../../lib/download/download";
import {
  buildEmployeeReportRows,
  buildEmployeeReportWorkbook,
} from "../../../lib/payroll/employeeReport";
import { workbookToBlob } from "../../../lib/payroll/reportXlsx";
import { useWorkspaceFeatures, useWorkspaceRole } from "../../../hooks/useAuth";
import { getWorkspacePermissions } from "../../../lib/permissions";
import { useToast } from "../../../hooks/useToast";
import {
  logAuditEvent,
  AUDIT_ACTIONS,
  AUDIT_ENTITY_TYPES,
  getAuditLogForEntity,
  getActionLabel,
  getActionIcon,
  type AuditLogEntry,
} from "../../../lib/payroll/audit";
import type { Employee, EmployeeDocument } from "../../../types";
import type { RecurringTemplate } from "../../../lib/payroll/recurring";

interface EmployeeForm {
  id: string;
  employee_code: string;
  full_name: string;
  tax_id: string;
  address: string;
  position: string;
  department: string;
  salary_type: "monthly" | "daily";
  base_salary: string;
  bank_name: string;
  bank_account: string;
  sso_registered: boolean;
  start_date: string;
  date_of_birth: string;
  status: "active" | "inactive";
  end_date: string;
  resign_reason: string;
  resign_note: string;
}

const RESIGN_REASONS: { value: string; label: string }[] = [
  { value: "resigned", label: "ลาออกเอง" },
  { value: "contract_ended", label: "สิ้นสุดสัญญาจ้าง" },
  { value: "terminated", label: "เลิกจ้าง" },
  { value: "retired", label: "เกษียณอายุ" },
  { value: "other", label: "อื่น ๆ" },
];

export function resignReasonLabel(reason: string | null | undefined): string {
  return RESIGN_REASONS.find((r) => r.value === reason)?.label || "—";
}

type ModalState = { mode: "create"; form: EmployeeForm } | { mode: "edit"; form: EmployeeForm };

const REPORT_MONTHS = [
  { value: 1, label: "มกราคม" },
  { value: 2, label: "กุมภาพันธ์" },
  { value: 3, label: "มีนาคม" },
  { value: 4, label: "เมษายน" },
  { value: 5, label: "พฤษภาคม" },
  { value: 6, label: "มิถุนายน" },
  { value: 7, label: "กรกฎาคม" },
  { value: 8, label: "สิงหาคม" },
  { value: 9, label: "กันยายน" },
  { value: 10, label: "ตุลาคม" },
  { value: 11, label: "พฤศจิกายน" },
  { value: 12, label: "ธันวาคม" },
];

type EmployeeFilter = "active" | "inactive" | "incomplete" | "all" | "sso" | "nonsso";

function isIncompleteProfile(emp: Employee): boolean {
  if (emp.status !== "active") return false;
  if (!(emp.tax_id ?? "").trim()) return true;
  if (!(emp.bank_account ?? "").trim()) return true;
  // SSO needs the birthdate for the age-60 eligibility rule.
  return emp.sso_registered !== false && !emp.date_of_birth;
}

/** "2 ปี 3 เดือน" / "18 วัน" — the tenure column reads at a glance. */
function tenureLabel(days: number | null | undefined): string {
  if (days === null || days === undefined) return "—";
  if (days < 31) return `${Math.max(days, 0).toLocaleString("en-US")} วัน`;
  const years = Math.floor(days / 365);
  const months = Math.floor((days % 365) / 30);
  if (years === 0) return `${months} เดือน`;
  return months > 0 ? `${years} ปี ${months} เดือน` : `${years} ปี`;
}

function emptyForm(): EmployeeForm {
  return {
    id: "",
    employee_code: "",
    full_name: "",
    tax_id: "",
    address: "",
    position: "",
    department: "",
    salary_type: "monthly",
    base_salary: "",
    bank_name: "",
    bank_account: "",
    sso_registered: true,
    start_date: new Date().toISOString().split("T")[0],
    date_of_birth: "",
    status: "active",
    end_date: "",
    resign_reason: "",
    resign_note: "",
  };
}

function employeeToForm(emp: Employee): EmployeeForm {
  return {
    id: emp.id,
    employee_code: emp.employee_code,
    full_name: emp.full_name,
    tax_id: emp.tax_id ?? "",
    address: emp.address ?? "",
    position: emp.position,
    department: emp.department ?? "",
    salary_type: emp.salary_type,
    base_salary: String(emp.base_salary),
    bank_name: emp.bank_name ?? "",
    bank_account: emp.bank_account ?? "",
    sso_registered: emp.sso_registered !== false,
    start_date: emp.start_date,
    date_of_birth: emp.date_of_birth ?? "",
    status: emp.status,
    end_date: emp.end_date ?? "",
    resign_reason: emp.resign_reason ?? "",
    resign_note: emp.resign_note ?? "",
  };
}

export default function EmployeesPage() {
  const docDate = useDocDate();
  const toast = useToast();
  const { workspaceUserId, workspaceRole, workspacePermissions } = useWorkspaceRole();
  const canManagePayroll = getWorkspacePermissions(
    workspaceRole,
    workspacePermissions,
  ).canManagePayroll;
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [modal, setModal] = useState<ModalState | null>(null);
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState<EmployeeFilter>("active");
  const [department, setDepartment] = useState("all");
  const [offboardingEmployee, setOffboardingEmployee] = useState<Employee | null>(null);
  const [offboardingDate, setOffboardingDate] = useState(new Date().toISOString().split("T")[0]);
  const [offboardingReason, setOffboardingReason] = useState("");
  const [offboardingNote, setOffboardingNote] = useState("");
  const [deletingEmployee, setDeletingEmployee] = useState<Employee | null>(null);
  const now = new Date();
  const [reportMonth, setReportMonth] = useState(now.getMonth() + 1);
  const [reportYear, setReportYear] = useState(now.getFullYear());
  const [showExportModal, setShowExportModal] = useState(false);
  const [lineCounts, setLineCounts] = useState<Record<string, number>>({});
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [initialForm, setInitialForm] = useState<EmployeeForm | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const userId = workspaceUserId;
  const payrollTabs = resolvePayrollTabsVisibility(useWorkspaceFeatures(userId).features);

  const fetchEmployees = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    const [{ data, error }, lineResult] = await Promise.all([
      supabase
        .from("employees")
        .select("*")
        .eq("user_id", userId)
        .order("employee_code", { ascending: true }),
      // One query for the whole registry: who has payroll history (cannot be deleted).
      supabase.from("payroll_line_items").select("employee_id"),
    ]);
    if (error) {
      toast.error("ไม่สามารถโหลดข้อมูลพนักงานได้");
    } else {
      setEmployees((data ?? []) as Employee[]);
    }
    if (!lineResult.error) {
      const counts: Record<string, number> = {};
      for (const row of (lineResult.data ?? []) as { employee_id: string }[]) {
        counts[row.employee_id] = (counts[row.employee_id] ?? 0) + 1;
      }
      setLineCounts(counts);
    }
    setLoading(false);
  }, [userId, toast]);

  useEffect(() => {
    fetchEmployees();
  }, [fetchEmployees]);

  const departments = Array.from(
    new Set(employees.map((emp) => (emp.department ?? "").trim()).filter(Boolean)),
  ).sort((a, b) => a.localeCompare(b, "th"));

  const filtered = employees.filter((emp) => {
    if (filter === "active" && emp.status !== "active") return false;
    if (filter === "inactive" && emp.status !== "inactive") return false;
    if (filter === "incomplete" && !isIncompleteProfile(emp)) return false;
    if (filter === "sso" && !(emp.status === "active" && emp.sso_registered !== false))
      return false;
    if (filter === "nonsso" && !(emp.status === "active" && emp.sso_registered === false))
      return false;
    if (department !== "all" && (emp.department ?? "").trim() !== department) return false;
    if (!search) return true;
    const q = search.toLowerCase();
    return (
      emp.full_name.toLowerCase().includes(q) ||
      emp.employee_code.toLowerCase().includes(q) ||
      emp.position.toLowerCase().includes(q) ||
      (emp.department ?? "").toLowerCase().includes(q) ||
      (emp.tax_id ?? "").includes(q)
    );
  });

  const activeCount = employees.filter((e) => e.status === "active").length;
  const inactiveCount = employees.filter((e) => e.status === "inactive").length;
  const incompleteCount = employees.filter(isIncompleteProfile).length;
  const ssoCount = employees.filter(
    (e) => e.status === "active" && e.sso_registered !== false,
  ).length;
  const nonSsoCount = employees.filter(
    (e) => e.status === "active" && e.sso_registered === false,
  ).length;

  type EmployeeSortKey =
    "full_name" | "tenureDays" | "position" | "salary_type" | "base_salary" | "status";
  const rowsWithTenure = filtered.map((emp) => ({
    ...emp,
    tenureDays: daysSinceDate(emp.start_date),
  }));
  const empSort = useTableSort<(typeof rowsWithTenure)[number], EmployeeSortKey>(rowsWithTenure, {
    key: "full_name",
    dir: "asc",
  });
  const sortedEmployees = empSort.sorted;

  const hasActiveFilters = filter !== "active" || department !== "all" || search.trim() !== "";

  function clearEmployeeFilters() {
    setFilter("active");
    setDepartment("all");
    setSearch("");
  }

  const title = modal
    ? modal.mode === "create"
      ? "เพิ่มพนักงาน"
      : `แก้ไขพนักงาน — ${modal.form.full_name || modal.form.employee_code}`
    : "";

  const [modalTab, setModalTab] = useState<"info" | "job" | "documents" | "recurring" | "history">(
    "info",
  );

  function openCreate() {
    const form = emptyForm();
    // Next code after the highest existing EMPnnn — never reuse a deleted code.
    let next = 1;
    for (const e of employees) {
      const m = /^EMP(\d+)$/.exec(e.employee_code.trim());
      if (m) next = Math.max(next, parseInt(m[1], 10) + 1);
    }
    form.employee_code = `EMP${String(next).padStart(3, "0")}`;
    setModalTab("info");
    setFormErrors({});
    setInitialForm(form);
    setModal({ mode: "create", form });
  }

  function openEdit(emp: Employee) {
    const form = employeeToForm(emp);
    setModalTab("info");
    setFormErrors({});
    setInitialForm(form);
    setModal({ mode: "edit", form });
  }

  function ssoAgeTag(emp: Employee): { text: string; warn: boolean } | null {
    if (wasSixtyAtHire(emp)) return { text: "ไม่นำส่งประกันสังคม", warn: true };
    const age = currentAgeYears(emp.date_of_birth);
    if (age !== null && age >= 60) return { text: `อายุ ${age}`, warn: false };
    return null;
  }

  function initialsOf(name: string): string {
    // Strip glued titles first (นายทดสอบ → ทดสอบ) so avatars never show them.
    const { firstName, lastName } = splitInsuredName(name);
    const parts = `${firstName} ${lastName}`.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) {
      const fallback = name.trim().split(/\s+/).filter(Boolean);
      if (fallback.length === 0) return "–";
      if (fallback.length === 1) return fallback[0].slice(0, 2).toUpperCase();
      return (fallback[0][0] + fallback[fallback.length - 1][0]).toUpperCase();
    }
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function isFormDirty(): boolean {
    if (!modal || !initialForm) return false;
    return JSON.stringify(modal.form) !== JSON.stringify(initialForm);
  }

  function closeModal() {
    if (!modal) return;
    if (saving) return;
    if (isFormDirty()) {
      setConfirmDiscard(true);
      return;
    }
    forceCloseModal();
  }

  function forceCloseModal() {
    setModal(null);
    setInitialForm(null);
    setConfirmDiscard(false);
    setFormErrors({});
  }

  function updateField<K extends keyof EmployeeForm>(field: K, value: EmployeeForm[K]) {
    updateFields({ [field]: value } as Partial<EmployeeForm>);
  }

  function updateFields(patch: Partial<EmployeeForm>) {
    setModal((prev) => (prev ? { ...prev, form: { ...prev.form, ...patch } } : prev));
    setFormErrors((prev) => {
      const keys = Object.keys(patch);
      if (!keys.some((key) => prev[key])) return prev;
      const next = { ...prev };
      for (const key of keys) delete next[key];
      return next;
    });
  }

  const REQUIRED_FIELDS: (keyof EmployeeForm)[] = [
    "employee_code",
    "full_name",
    "position",
    "start_date",
    "base_salary",
  ];

  function getValidationErrors(form: EmployeeForm): Record<string, string> {
    const errors: Record<string, string> = {};
    const duplicateCode = employees.some(
      (emp) =>
        emp.id !== form.id &&
        emp.employee_code.trim().toLowerCase() === form.employee_code.trim().toLowerCase(),
    );
    if (!form.employee_code.trim()) errors.employee_code = "กรุณากรอกรหัสพนักงาน";
    else if (duplicateCode) errors.employee_code = "รหัสพนักงานนี้ถูกใช้แล้ว";

    if (!form.full_name.trim()) errors.full_name = "กรุณากรอกชื่อ-นามสกุล";
    if (!form.position.trim()) errors.position = "กรุณากรอกตำแหน่ง";
    if (!form.start_date) errors.start_date = "กรุณาเลือกวันที่เริ่มงาน";

    if (!form.id && form.sso_registered && !form.date_of_birth)
      errors.date_of_birth = "พนักงานที่ขึ้นทะเบียนประกันสังคมต้องมีวันเกิด";

    const salary = parseFloat(form.base_salary);
    if (form.base_salary.trim() === "" || Number.isNaN(salary))
      errors.base_salary = "กรุณากรอกจำนวนเงิน";
    else if (salary <= 0) errors.base_salary = "จำนวนเงินต้องมากกว่า 0";

    const taxId = form.tax_id.trim();
    if (taxId && !isValidThaiId(taxId))
      errors.tax_id = "เลขบัตรประชาชนไม่ถูกต้อง (ต้องครบ 13 หลักและผ่านการตรวจสอบ)";

    return errors;
  }

  async function handleSave() {
    if (!modal || !userId) return;
    const form = modal.form;
    const errors = getValidationErrors(form);
    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      const first = REQUIRED_FIELDS.find((field) => errors[field]) ?? Object.keys(errors)[0];
      const infoFields = ["employee_code", "full_name", "position", "date_of_birth", "tax_id"];
      setModalTab(infoFields.includes(first) ? "info" : "job");
      window.setTimeout(() => document.getElementById(`employee-${first}`)?.focus(), 0);
      toast.error("กรุณาตรวจสอบข้อมูลที่จำเป็น");
      return;
    }
    setFormErrors({});

    setSaving(true);
    const payload = {
      user_id: userId,
      employee_code: form.employee_code.trim(),
      full_name: form.full_name.trim(),
      tax_id: form.tax_id.trim() || null,
      address: form.address.trim() || null,
      position: form.position.trim(),
      department: form.department.trim() || null,
      salary_type: form.salary_type,
      base_salary: parseFloat(form.base_salary) || 0,
      bank_name: form.bank_name.trim() || null,
      bank_account: form.bank_account.trim() || null,
      sso_registered: form.sso_registered,
      start_date: form.start_date,
      date_of_birth: form.date_of_birth || null,
      status: form.status,
      end_date: form.status === "inactive" ? form.end_date || null : null,
      resign_reason: form.status === "inactive" ? form.resign_reason || null : null,
      resign_note: form.status === "inactive" ? form.resign_note.trim() || null : null,
    };

    const prevEmployee = employees.find((e) => e.id === form.id);

    if (modal.mode === "create") {
      const { data, error } = await supabase.from("employees").insert(payload).select("*").single();
      if (error) {
        toast.error("ไม่สามารถเพิ่มพนักงานได้");
        setSaving(false);
        return;
      }
      setEmployees((prev) => [...prev, data as Employee]);
      await logAuditEvent({
        action: AUDIT_ACTIONS.EMPLOYEE_CREATED,
        entity_type: AUDIT_ENTITY_TYPES.EMPLOYEE,
        entity_id: data.id,
        details: { employee_code: data.employee_code },
      });
      toast.success("เพิ่มพนักงานแล้ว");
    } else {
      const { error } = await supabase
        .from("employees")
        .update(payload)
        .eq("id", form.id)
        .eq("user_id", userId);
      if (error) {
        toast.error("บันทึกไม่สำเร็จ");
        setSaving(false);
        return;
      }
      const updated = employees.map((e) =>
        e.id === form.id ? ({ ...e, ...payload } as Employee) : e,
      );
      setEmployees(updated);

      if (prevEmployee) {
        await logDetailedChanges(prevEmployee, payload, form, prevEmployee.id);
      }
      toast.success("บันทึกแล้ว");
    }

    setSaving(false);
    forceCloseModal();
  }

  async function logDetailedChanges(
    prevEmployee: Employee,
    payload: Record<string, unknown>,
    form: EmployeeForm,
    employeeId: string,
  ) {
    if (prevEmployee.full_name !== form.full_name.trim()) {
      await logAuditEvent({
        action: AUDIT_ACTIONS.EMPLOYEE_UPDATED,
        entity_type: AUDIT_ENTITY_TYPES.EMPLOYEE,
        entity_id: employeeId,
        details: {
          field: "full_name",
          old_value: prevEmployee.full_name,
          new_value: form.full_name.trim(),
        },
      });
    }
    if (prevEmployee.position !== form.position.trim()) {
      await logAuditEvent({
        action: AUDIT_ACTIONS.POSITION_CHANGED,
        entity_type: AUDIT_ENTITY_TYPES.EMPLOYEE,
        entity_id: employeeId,
        details: {
          field: "position",
          old_value: prevEmployee.position,
          new_value: form.position.trim(),
        },
      });
    }
    if ((prevEmployee.department ?? "") !== form.department.trim()) {
      await logAuditEvent({
        action: AUDIT_ACTIONS.EMPLOYEE_UPDATED,
        entity_type: AUDIT_ENTITY_TYPES.EMPLOYEE,
        entity_id: employeeId,
        details: {
          field: "department",
          old_value: prevEmployee.department ?? "",
          new_value: form.department.trim(),
        },
      });
    }
    if (prevEmployee.base_salary !== (parseFloat(form.base_salary) || 0)) {
      await logAuditEvent({
        action: AUDIT_ACTIONS.SALARY_CHANGED,
        entity_type: AUDIT_ENTITY_TYPES.EMPLOYEE,
        entity_id: employeeId,
        details: {
          field: "base_salary",
          old_value: prevEmployee.base_salary,
          new_value: payload.base_salary,
        },
      });
    }
    if ((prevEmployee.address ?? "") !== form.address.trim()) {
      await logAuditEvent({
        action: AUDIT_ACTIONS.EMPLOYEE_UPDATED,
        entity_type: AUDIT_ENTITY_TYPES.EMPLOYEE,
        entity_id: employeeId,
        details: {
          field: "address",
          old_value: prevEmployee.address ?? "",
          new_value: form.address.trim(),
        },
      });
    }
    if ((prevEmployee.bank_name ?? "") !== form.bank_name.trim()) {
      await logAuditEvent({
        action: AUDIT_ACTIONS.EMPLOYEE_UPDATED,
        entity_type: AUDIT_ENTITY_TYPES.EMPLOYEE,
        entity_id: employeeId,
        details: {
          field: "bank_name",
          old_value: prevEmployee.bank_name ?? "",
          new_value: form.bank_name.trim(),
        },
      });
    }
    if ((prevEmployee.bank_account ?? "") !== form.bank_account.trim()) {
      await logAuditEvent({
        action: AUDIT_ACTIONS.EMPLOYEE_UPDATED,
        entity_type: AUDIT_ENTITY_TYPES.EMPLOYEE,
        entity_id: employeeId,
        details: {
          field: "bank_account",
          old_value: maskAccount(prevEmployee.bank_account ?? ""),
          new_value: maskAccount(form.bank_account.trim()),
        },
      });
    }
    if ((prevEmployee.date_of_birth ?? "") !== form.date_of_birth) {
      await logAuditEvent({
        action: AUDIT_ACTIONS.EMPLOYEE_UPDATED,
        entity_type: AUDIT_ENTITY_TYPES.EMPLOYEE,
        entity_id: employeeId,
        details: {
          field: "date_of_birth",
          old_value: prevEmployee.date_of_birth ?? "",
          new_value: form.date_of_birth,
        },
      });
    }
    if (prevEmployee.status !== form.status) {
      await logAuditEvent({
        action:
          form.status === "active"
            ? AUDIT_ACTIONS.EMPLOYEE_ACTIVATED
            : AUDIT_ACTIONS.EMPLOYEE_TERMINATED,
        entity_type: AUDIT_ENTITY_TYPES.EMPLOYEE,
        entity_id: employeeId,
        details: { field: "status", old_value: prevEmployee.status, new_value: form.status },
      });
    }
    if (prevEmployee.end_date !== (form.status === "inactive" ? form.end_date || null : null)) {
      await logAuditEvent({
        action: AUDIT_ACTIONS.EMPLOYEE_UPDATED,
        entity_type: AUDIT_ENTITY_TYPES.EMPLOYEE,
        entity_id: employeeId,
        details: {
          field: "end_date",
          old_value: prevEmployee.end_date ?? "",
          new_value: form.status === "inactive" ? form.end_date || "" : "",
        },
      });
    }
    if (
      (prevEmployee.resign_reason ?? "") !==
      (form.status === "inactive" ? form.resign_reason || "" : "")
    ) {
      await logAuditEvent({
        action: AUDIT_ACTIONS.RESIGN_REASON_CHANGED,
        entity_type: AUDIT_ENTITY_TYPES.EMPLOYEE,
        entity_id: employeeId,
        details: {
          field: "resign_reason",
          old_value: resignReasonLabel(prevEmployee.resign_reason),
          new_value: resignReasonLabel(form.status === "inactive" ? form.resign_reason || "" : ""),
        },
      });
    }
    if (
      (prevEmployee.resign_note ?? "") !==
      (form.status === "inactive" ? form.resign_note.trim() : "")
    ) {
      await logAuditEvent({
        action: AUDIT_ACTIONS.EMPLOYEE_UPDATED,
        entity_type: AUDIT_ENTITY_TYPES.EMPLOYEE,
        entity_id: employeeId,
        details: {
          field: "resign_note",
          old_value: prevEmployee.resign_note ?? "",
          new_value: form.status === "inactive" ? form.resign_note.trim() : "",
        },
      });
    }
  }

  async function handleOffboard() {
    if (!offboardingEmployee || !userId) return;
    if (offboardingDate < offboardingEmployee.start_date) {
      toast.error("วันที่ลาออกต้องไม่ก่อนวันที่เริ่มงาน");
      return;
    }
    if (!offboardingReason) {
      toast.error("กรุณาเลือกเหตุผลการลาออก");
      return;
    }
    if (offboardingReason === "other" && !offboardingNote.trim()) {
      toast.error("กรุณาระบุรายละเอียดเหตุผลการลาออก");
      return;
    }
    const reason = offboardingReason;
    const note = offboardingNote.trim() || null;
    const { error } = await supabase
      .from("employees")
      .update({
        status: "inactive",
        end_date: offboardingDate,
        resign_reason: reason,
        resign_note: note,
      })
      .eq("id", offboardingEmployee.id)
      .eq("user_id", userId);
    if (error) {
      toast.error("ไม่สามารถบันทึกได้");
    } else {
      setEmployees((prev) =>
        prev.map((e) =>
          e.id === offboardingEmployee.id
            ? {
                ...e,
                status: "inactive",
                end_date: offboardingDate,
                resign_reason: reason,
                resign_note: note,
              }
            : e,
        ),
      );
      toast.success(`จบการจ้างงาน ${offboardingEmployee.full_name} แล้ว`);
      await logAuditEvent({
        action: AUDIT_ACTIONS.EMPLOYEE_TERMINATED,
        entity_type: AUDIT_ENTITY_TYPES.EMPLOYEE,
        entity_id: offboardingEmployee.id,
        details: {
          employee_code: offboardingEmployee.employee_code,
          end_date: offboardingDate,
          resign_reason: resignReasonLabel(reason),
          resign_note: note ?? "",
        },
      });
      setOffboardingEmployee(null);
      setOffboardingReason("");
      setOffboardingNote("");
      // The employee editor may be open underneath — refresh/close it so the
      // stale "active" status cannot be saved back over the offboarding.
      if (modal) forceCloseModal();
    }
  }

  function startOffboard(emp: Employee) {
    setOffboardingEmployee(emp);
    setOffboardingDate(new Date().toISOString().split("T")[0]);
    setOffboardingReason("");
    setOffboardingNote("");
  }

  async function handleDelete() {
    if (!deletingEmployee || !userId) return;
    const emp = deletingEmployee;
    // History protection: staff with saved payroll lines cannot be deleted
    // (DB RESTRICTs it too) — offboard them so finalized runs stay intact.
    if ((lineCounts[emp.id] ?? 0) > 0) {
      toast.error("พนักงานมีประวัติในรอบเงินเดือน — ใช้ จบการจ้างงาน แทนการลบ");
      return;
    }
    const { error } = await supabase
      .from("employees")
      .delete()
      .eq("id", emp.id)
      .eq("user_id", userId);
    if (error) {
      toast.error("ไม่สามารถลบพนักงานได้");
    } else {
      // Best-effort R2 cleanup for personal documents (rows cascade).
      const { data: docs } = await supabase
        .from("employee_documents")
        .select("r2_key")
        .eq("employee_id", emp.id)
        .eq("user_id", userId);
      for (const doc of docs || []) {
        if (doc.r2_key) await deleteFromR2(doc.r2_key).catch(() => undefined);
      }
      setEmployees((prev) => prev.filter((e) => e.id !== emp.id));
      toast.success("ลบพนักงานแล้ว");
      await logAuditEvent({
        action: AUDIT_ACTIONS.EMPLOYEE_DELETED,
        entity_type: AUDIT_ENTITY_TYPES.EMPLOYEE,
        entity_id: emp.id,
        details: { employee_code: emp.employee_code, full_name: emp.full_name },
      });
    }
    setDeletingEmployee(null);
  }

  async function handleExportEmployeeReport() {
    if (employees.length === 0) {
      toast.error("ยังไม่มีพนักงาน");
      setShowExportModal(false);
      return;
    }
    const built = buildEmployeeReportRows(employees, reportYear, reportMonth);
    const wb = buildEmployeeReportWorkbook(built, {
      year: reportYear,
      month: reportMonth,
      era: docDate.era,
    });
    const blob = await workbookToBlob(wb);
    const mm = String(reportMonth).padStart(2, "0");
    downloadBlob(blob, `employee-report-${reportYear}-${mm}.xlsx`);
    toast.success(
      `ส่งออกรายงานพนักงาน ${built.all.length} คน (SSO ${built.sso.length} · นอก SSO ${built.nonSso.length} · เข้า ${built.joiners.length} · ออก ${built.leavers.length})`,
    );
    setShowExportModal(false);
  }

  function maskAccount(account: string): string {
    if (account.length <= 4) return account ? "•••" : "";
    return `•••-${account.slice(-4)}`;
  }

  const emptyCopy =
    employees.length === 0
      ? { title: "ยังไม่มีพนักงาน", description: "เริ่มต้นด้วยการเพิ่มพนักงานคนแรก" }
      : filter === "inactive"
        ? { title: "ยังไม่มีพนักงานลาออก", description: "ดีแล้ว — ทุกคนยังอยู่ครบ" }
        : filter === "incomplete"
          ? {
              title: "ข้อมูลครบทุกคน",
              description: "ดีแล้ว — ไม่มีพนักงานที่ขาดเลขภาษี บัญชีธนาคาร หรือวันเกิดสำหรับ SSO",
            }
          : filter === "sso"
            ? { title: "ไม่มีพนักงานประกันสังคม", description: "ลองเปลี่ยนคำค้นหาหรือล้างตัวกรอง" }
            : filter === "nonsso"
              ? {
                  title: "ไม่มีพนักงานนอกประกันสังคม",
                  description: "ลองเปลี่ยนคำค้นหาหรือล้างตัวกรอง",
                }
              : { title: "ไม่พบพนักงาน", description: "ลองเปลี่ยนคำค้นหาหรือล้างตัวกรอง" };

  function employeeActions(emp: Employee): ActionMenuSection[] {
    const hasHistory = (lineCounts[emp.id] ?? 0) > 0;
    return [
      {
        key: "actions",
        items: [
          {
            key: "edit",
            label: "แก้ไขข้อมูล",
            icon: <Pencil className="h-3.5 w-3.5" />,
            onSelect: () => openEdit(emp),
          },
          ...(emp.status === "active"
            ? [
                {
                  key: "offboard",
                  label: "จบการจ้างงาน",
                  icon: <UserRoundX className="h-3.5 w-3.5" />,
                  onSelect: () => startOffboard(emp),
                },
              ]
            : []),
          {
            key: "delete",
            label: hasHistory ? "ลบพนักงาน — มีประวัติในรอบเงินเดือน" : "ลบพนักงาน",
            icon: <Trash2 className="h-3.5 w-3.5" />,
            danger: true,
            disabled: hasHistory,
            onSelect: () => setDeletingEmployee(emp),
          },
        ],
      },
    ];
  }

  function employeeMeta(emp: Employee): ReactNode {
    const tag = ssoAgeTag(emp);
    const bits: ReactNode[] = [];
    if (emp.department) bits.push(emp.department);
    if (emp.sso_registered === false) bits.push("ภ.ง.ด.3");
    if (tag) {
      bits.push(
        <span key="age" className={tag.warn ? "font-medium text-warning-text" : undefined}>
          {tag.text}
        </span>,
      );
    }
    if (bits.length === 0) return "";
    return (
      <>
        {bits.map((bit, index) => (
          <span key={index}>
            {index > 0 ? " · " : ""}
            {bit}
          </span>
        ))}
      </>
    );
  }

  // Defense-in-depth: route guard in App.tsx is the first gate; this blocks
  // salary data even if the route check is ever bypassed.
  if (!canManagePayroll) {
    return (
      <AppShell title="พนักงาน">
        <EmptyState
          title="ไม่มีสิทธิ์เข้าถึง"
          description="หน้านี้สำหรับผู้ที่มีสิทธิ์จัดการเงินเดือนเท่านั้น กรุณาติดต่อเจ้าของกิจการ"
        />
      </AppShell>
    );
  }

  return (
    <AppShell
      title="พนักงาน"
      action={
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setShowExportModal(true)}
            className="!rounded-control"
            aria-label="ส่งออกรายงาน"
          >
            <Download className="w-4 h-4" />
            <span className="hidden sm:inline">ส่งออก</span>
          </Button>
          <Button
            size="sm"
            onClick={openCreate}
            className="!rounded-control"
            aria-label="เพิ่มพนักงาน"
          >
            <Plus className="w-4 h-4" />
            <span className="hidden sm:inline">เพิ่ม</span>
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <PayrollTabs
          showRuns={payrollTabs.showRuns}
          showEmployees={payrollTabs.showEmployees}
          employeesCount={employees.length}
        />

        <SummaryRow
          activePreset={filter}
          density="compact"
          gridClassName="grid-cols-3 sm:grid-cols-3 lg:grid-cols-6"
          items={[
            {
              label: "กำลังทำงาน",
              value: activeCount,
              count: activeCount,
              primary: "count",
              hint: "พนักงานปัจจุบัน",
              preset: "active",
            },
            {
              label: "ประกันสังคม",
              value: ssoCount,
              count: ssoCount,
              primary: "count",
              hint: "ขึ้นทะเบียน SSO",
              preset: "sso",
            },
            {
              label: "ไม่ขึ้นประกันสังคม",
              value: nonSsoCount,
              count: nonSsoCount,
              primary: "count",
              hint: "ภ.ง.ด.3 / สัญญาจ้าง",
              preset: "nonsso",
            },
            {
              label: "ลาออกแล้ว",
              value: inactiveCount,
              count: inactiveCount,
              primary: "count",
              hint: "เก็บประวัติไว้",
              preset: "inactive",
            },
            {
              label: "ข้อมูลไม่ครบ",
              value: incompleteCount,
              count: incompleteCount,
              primary: "count",
              alert: incompleteCount > 0,
              hint: "เลขภาษี/บัญชี/วันเกิด",
              preset: "incomplete",
            },
            {
              label: "ทั้งหมด",
              value: employees.length,
              count: employees.length,
              primary: "count",
              hint: "ทุกคนในระบบ",
              preset: "all",
            },
          ]}
          onCardTap={(preset) =>
            setFilter((current) => (current === preset ? "active" : (preset as EmployeeFilter)))
          }
        />

        <Toolbar
          actions={
            <div className="flex items-center gap-2 text-label text-ink-500">
              <span className="tabular-nums">{filtered.length} คน</span>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={clearEmployeeFilters}
                  className="font-medium text-primary hover:underline"
                >
                  ล้างตัวกรอง
                </button>
              )}
            </div>
          }
        >
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="ค้นหาชื่อ รหัส ตำแหน่ง แผนก หรือเลขภาษี..."
            className="w-full sm:w-72"
          />
          <Select
            aria-label="กรองตามแผนก"
            value={department}
            onChange={(event) => setDepartment(event.target.value)}
            containerClassName="w-full sm:w-44"
          >
            <option value="all">ทุกแผนก</option>
            {departments.map((dept) => (
              <option key={dept} value={dept}>
                {dept}
              </option>
            ))}
          </Select>
        </Toolbar>

        {loading ? (
          <>
            <div className="space-y-2 sm:hidden">
              {Array.from({ length: 4 }).map((_, index) => (
                <div
                  key={index}
                  className="rounded-card border-[0.5px] border-card-border bg-white p-3"
                >
                  <div className="flex items-center gap-2.5">
                    <Skeleton className="h-8 w-8 rounded-full" />
                    <div className="flex-1 space-y-1.5">
                      <Skeleton className="h-3.5 w-1/2" />
                      <Skeleton className="h-3 w-2/3" />
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="hidden sm:block">
              <SkeletonTable />
            </div>
          </>
        ) : filtered.length === 0 ? (
          <EmptyState
            title={emptyCopy.title}
            description={emptyCopy.description}
            action={
              employees.length === 0 ? (
                <Button size="sm" onClick={openCreate}>
                  <Plus className="w-4 h-4" /> เพิ่มพนักงาน
                </Button>
              ) : hasActiveFilters ? (
                <Button size="sm" variant="secondary" onClick={clearEmployeeFilters}>
                  ล้างตัวกรอง
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <div className="space-y-2 sm:hidden">
              {sortedEmployees.map((emp) => (
                <div
                  key={emp.id}
                  className="rounded-card border-[0.5px] border-card-border bg-white"
                >
                  <div className="flex items-start gap-1.5 p-3">
                    <button
                      type="button"
                      onClick={() => openEdit(emp)}
                      className="flex min-w-0 flex-1 items-start gap-2.5 rounded-control text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    >
                      <span
                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-label font-semibold ${emp.status === "inactive" ? "bg-ink-50 text-ink-400" : "bg-primary-soft text-primary-deep"}`}
                      >
                        {initialsOf(emp.full_name || emp.employee_code)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-body font-medium text-ink-900">
                          {emp.full_name || "—"}
                        </div>
                        <div className="truncate text-label tabular-nums text-ink-500">
                          {emp.employee_code}
                          {employeeMeta(emp) ? <> · {employeeMeta(emp)}</> : null}
                        </div>
                      </div>
                    </button>
                    <div className="flex shrink-0 items-center gap-1">
                      <StatusBadge
                        tone={emp.status === "active" ? "green" : "gray"}
                        label={emp.status === "active" ? "ทำงาน" : "ลาออก"}
                      />
                      <ActionMenu
                        triggerLabel={`จัดการ ${emp.full_name || emp.employee_code}`}
                        sections={employeeActions(emp)}
                        align="right"
                      />
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2 border-t border-line-faint px-3 py-2">
                    <span className="min-w-0 truncate text-label text-ink-500">
                      {emp.position || "—"} ·{" "}
                      {emp.salary_type === "monthly" ? "รายเดือน" : "รายวัน"} ·{" "}
                      {tenureLabel(emp.tenureDays)}
                    </span>
                    <Money
                      value={emp.base_salary}
                      className="shrink-0 text-body font-medium text-ink-900"
                    />
                  </div>
                </div>
              ))}
            </div>
            <div className="hidden rounded-card border border-card-border bg-white sm:block">
              <div className="max-h-[70vh] overflow-auto">
                <table className={`${TABLE.table} min-w-[760px]`} aria-label="ทะเบียนพนักงาน">
                  <thead className="sticky top-0 z-10 bg-paper-field">
                    <tr className={TABLE.theadTr}>
                      <SortableTh
                        label="พนักงาน"
                        align="left"
                        active={empSort.sort.key === "full_name"}
                        dir={empSort.sort.dir}
                        onClick={() => empSort.handleSort("full_name")}
                        className={`${TABLE.thSortable} ${TABLE.thSticky} whitespace-nowrap`}
                      />
                      <SortableTh
                        label="อายุงาน"
                        align="left"
                        active={empSort.sort.key === "tenureDays"}
                        dir={empSort.sort.dir}
                        onClick={() => empSort.handleSort("tenureDays")}
                        className={`${TABLE.thSortable} whitespace-nowrap`}
                      />
                      <SortableTh
                        label="ตำแหน่ง"
                        align="left"
                        active={empSort.sort.key === "position"}
                        dir={empSort.sort.dir}
                        onClick={() => empSort.handleSort("position")}
                        className={`${TABLE.thSortable} whitespace-nowrap`}
                      />
                      <SortableTh
                        label="ประเภท"
                        align="left"
                        active={empSort.sort.key === "salary_type"}
                        dir={empSort.sort.dir}
                        onClick={() => empSort.handleSort("salary_type")}
                        className={`${TABLE.thSortable} whitespace-nowrap`}
                      />
                      <SortableTh
                        label="เงินเดือน"
                        align="right"
                        active={empSort.sort.key === "base_salary"}
                        dir={empSort.sort.dir}
                        onClick={() => empSort.handleSort("base_salary")}
                        className={TABLE.thSortable}
                      />
                      <SortableTh
                        label="สถานะ"
                        align="left"
                        active={empSort.sort.key === "status"}
                        dir={empSort.sort.dir}
                        onClick={() => empSort.handleSort("status")}
                        className={`${TABLE.thSortable} whitespace-nowrap`}
                      />
                      <th className={`${TABLE.thStatic} text-right`}>จัดการ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedEmployees.map((emp) => (
                      <tr
                        key={emp.id}
                        onClick={() => openEdit(emp)}
                        onKeyDown={(event) => {
                          if (event.target instanceof HTMLElement && event.target.closest("button"))
                            return;
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            openEdit(emp);
                          }
                        }}
                        tabIndex={0}
                        aria-label={`แก้ไขพนักงาน ${emp.full_name || emp.employee_code}`}
                        className={`${TABLE.tbodyTr} group cursor-pointer transition-colors hover:bg-paper-field/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40`}
                      >
                        <td className={`${TABLE.tdSticky} min-w-[200px] px-3 py-2`}>
                          <div className="flex items-center gap-2.5">
                            <span
                              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-label font-semibold ${emp.status === "inactive" ? "bg-ink-50 text-ink-400" : "bg-primary-soft text-primary-deep"}`}
                            >
                              {initialsOf(emp.full_name || emp.employee_code)}
                            </span>
                            <div className="flex min-w-0 flex-col">
                              <span className="truncate font-medium text-ink-900">
                                {emp.full_name || "—"}
                              </span>
                              <span className="truncate text-label text-ink-500">
                                <span className="tabular-nums">{emp.employee_code}</span>
                                {employeeMeta(emp) ? (
                                  <>
                                    <span className="text-ink-300"> · </span>
                                    {employeeMeta(emp)}
                                  </>
                                ) : null}
                              </span>
                            </div>
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2">
                          <div className="text-ink-700">{tenureLabel(emp.tenureDays)}</div>
                          <div className="text-label tabular-nums text-ink-400">
                            เริ่ม {emp.start_date ? docDate.numeric(emp.start_date) : "—"}
                          </div>
                        </td>
                        <td className="min-w-[120px] px-3 py-2">
                          <span className="text-ink-500">{emp.position || "—"}</span>
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`inline-flex rounded-control px-2 py-0.5 text-label font-medium ${emp.salary_type === "monthly" ? "bg-primary-soft text-primary-deep" : "bg-warning-soft text-warning-text"}`}
                          >
                            {emp.salary_type === "monthly" ? "รายเดือน" : "รายวัน"}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right">
                          <Money value={emp.base_salary} className="font-medium text-ink-900" />
                        </td>
                        <td className="px-3 py-2">
                          <StatusBadge
                            tone={emp.status === "active" ? "green" : "gray"}
                            label={emp.status === "active" ? "ทำงาน" : "ลาออก"}
                          />
                        </td>
                        <td className="px-3 py-2 text-right">
                          <div
                            className="flex justify-end"
                            onClick={(event) => event.stopPropagation()}
                          >
                            <ActionMenu
                              triggerLabel={`จัดการ ${emp.full_name || emp.employee_code}`}
                              sections={employeeActions(emp)}
                              align="right"
                            />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </div>

      <Modal open={modal !== null} onClose={closeModal} title={title} size="xl">
        {modal && (
          <div className="space-y-4">
            <TabList
              ariaLabel="ข้อมูลพนักงาน"
              idPrefix="employee-modal"
              value={modalTab}
              onChange={setModalTab}
              tabs={
                [
                  { value: "info", label: "ข้อมูลทั่วไป" },
                  { value: "job", label: "การจ้างงาน" },
                  { value: "documents", label: "เอกสาร", disabled: modal.mode === "create" },
                  { value: "recurring", label: "รายการประจำ", disabled: modal.mode === "create" },
                  { value: "history", label: "ประวัติ", disabled: modal.mode === "create" },
                ] as const
              }
            />
            {modal.mode === "create" && (
              <p className="-mt-2 text-label text-ink-400">
                บันทึกพนักงานก่อน แล้วจึงเพิ่มเอกสาร รายการประจำ และดูประวัติได้
              </p>
            )}

            {modalTab === "info" && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Input
                  id="employee-employee_code"
                  label="รหัสพนักงาน *"
                  value={modal.form.employee_code}
                  onChange={(e) => updateField("employee_code", e.target.value)}
                  placeholder="EMP001"
                  error={formErrors.employee_code}
                />
                <Input
                  id="employee-full_name"
                  label="ชื่อ-นามสกุล *"
                  value={modal.form.full_name}
                  onChange={(e) => updateField("full_name", e.target.value)}
                  placeholder="ชื่อ นามสกุล"
                  error={formErrors.full_name}
                />
                <Input
                  id="employee-position"
                  label="ตำแหน่ง *"
                  value={modal.form.position}
                  onChange={(e) => updateField("position", e.target.value)}
                  placeholder="เช่น พนักงานขาย"
                  error={formErrors.position}
                />
                <Input
                  label="แผนก"
                  value={modal.form.department}
                  onChange={(e) => updateField("department", e.target.value)}
                  placeholder="เช่น บัญชี, ขาย"
                />
                <div>
                  <DateInput
                    id="employee-date_of_birth"
                    label={
                      modal.mode === "create" && modal.form.sso_registered ? "วันเกิด *" : "วันเกิด"
                    }
                    value={modal.form.date_of_birth}
                    onChange={(e) => updateField("date_of_birth", e.target.value)}
                    error={formErrors.date_of_birth}
                  />
                  <p
                    className={`mt-1 text-label ${
                      modal.mode === "edit" &&
                      modal.form.sso_registered &&
                      !modal.form.date_of_birth
                        ? "text-warning-text"
                        : "text-ink-400"
                    }`}
                  >
                    ใช้ตรวจสิทธิประกันสังคม (เข้างานตอนอายุ 60 ขึ้นไปไม่ต้องนำส่ง)
                    {modal.mode === "create" && modal.form.sso_registered
                      ? " — ต้องกรอกเมื่อขึ้นทะเบียน SSO"
                      : modal.form.sso_registered && !modal.form.date_of_birth
                        ? " — ยังไม่มีวันเกิด ระบบจะไม่ตรวจอายุ 60"
                        : ""}
                  </p>
                </div>
                <div>
                  <Input
                    id="employee-tax_id"
                    label="เลขบัตรประชาชน / เลขผู้เสียภาษี"
                    value={modal.form.tax_id}
                    onChange={(e) => updateField("tax_id", e.target.value)}
                    placeholder="0000000000000"
                    maxLength={13}
                    inputMode="numeric"
                    error={formErrors.tax_id}
                  />
                  <p className="mt-1 text-label text-ink-400">
                    ไม่บังคับ — ต้องมีเมื่อซิงก์ภาษีหัก ณ ที่จ่ายหรือยื่นประกันสังคม
                  </p>
                </div>
                <div className="sm:col-span-2">
                  <Input
                    label="ที่อยู่"
                    value={modal.form.address}
                    onChange={(e) => updateField("address", e.target.value)}
                    placeholder="บ้านเลขที่ ถนน ตำบล/แขวง อำเภอ/เขต จังหวัด รหัสไปรษณีย์"
                  />
                  <p className="mt-1 text-label text-ink-400">
                    ไม่บังคับ — ใช้เป็นที่อยู่ผู้รับเงินบนใบรับรองหักภาษี ณ ที่จ่าย
                  </p>
                </div>
                <Input
                  label="ธนาคาร"
                  value={modal.form.bank_name}
                  onChange={(e) => updateField("bank_name", e.target.value)}
                  placeholder="เช่น กสิกรไทย"
                />
                <div>
                  <Input
                    label="เลขบัญชีธนาคาร"
                    value={modal.form.bank_account}
                    onChange={(e) => updateField("bank_account", e.target.value)}
                    placeholder="000-0-00000-0"
                    inputMode="numeric"
                  />
                  <p className="mt-1 text-label text-ink-400">
                    ไม่บังคับ — ต้องมีเมื่อจ่ายเงินผ่านไฟล์โอนธนาคาร
                  </p>
                </div>
              </div>
            )}

            {modalTab === "job" && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Select
                  label="ประเภทเงินเดือน *"
                  value={modal.form.salary_type}
                  onChange={(e) =>
                    updateField("salary_type", e.target.value as "monthly" | "daily")
                  }
                >
                  <option value="monthly">รายเดือน</option>
                  <option value="daily">รายวัน</option>
                </Select>
                <Input
                  id="employee-base_salary"
                  label={
                    modal.form.salary_type === "monthly"
                      ? "เงินเดือน (บาท) *"
                      : "อัตรารายวัน (บาท) *"
                  }
                  type="number"
                  min="0"
                  value={modal.form.base_salary}
                  onChange={(e) => updateField("base_salary", e.target.value)}
                  placeholder="0"
                  error={formErrors.base_salary}
                />
                <DateInput
                  id="employee-start_date"
                  label="วันที่เริ่มงาน *"
                  value={modal.form.start_date}
                  onChange={(e) => updateField("start_date", e.target.value)}
                  error={formErrors.start_date}
                />
                <div>
                  <Select
                    label="ประกันสังคม"
                    value={modal.form.sso_registered ? "registered" : "unregistered"}
                    onChange={(e) => updateField("sso_registered", e.target.value === "registered")}
                  >
                    <option value="registered">ลงทะเบียนแล้ว (ภ.ง.ด.1)</option>
                    <option value="unregistered">ไม่ลงทะเบียน (ภ.ง.ด.3 · ค่าจ้างทำของ 3%)</option>
                  </Select>
                  <p className="mt-1 text-label text-ink-400">
                    ปิด = ฟรีแลนซ์/สัญญาจ้าง — ไม่มี SSO, ภาษี 3% ทุกงวด, ไม่รวมยอดรายเดือน
                  </p>
                </div>

                {modal.mode === "edit" && (
                  <div className="rounded-control border border-card-border bg-paper-field/60 p-3 sm:col-span-2">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-label font-medium text-ink-600">สถานะการจ้างงาน</div>
                        {modal.form.status === "active" ? (
                          <p className="mt-0.5 text-body text-ink-900">ทำงานอยู่</p>
                        ) : (
                          <>
                            <p className="mt-0.5 text-body text-ink-900">
                              ลาออกเมื่อ{" "}
                              {modal.form.end_date
                                ? docDate.numeric(modal.form.end_date)
                                : "ไม่ระบุวันที่"}
                              {modal.form.resign_reason
                                ? ` · ${resignReasonLabel(modal.form.resign_reason)}`
                                : ""}
                            </p>
                            {modal.form.resign_note && (
                              <p className="mt-0.5 text-label text-ink-500">
                                {modal.form.resign_note}
                              </p>
                            )}
                          </>
                        )}
                      </div>
                      {modal.form.status === "active" ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            const emp = employees.find((item) => item.id === modal.form.id);
                            if (emp) startOffboard(emp);
                          }}
                        >
                          <UserRoundX className="h-3.5 w-3.5" /> จบการจ้างงาน
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() =>
                            updateFields({
                              status: "active",
                              end_date: "",
                              resign_reason: "",
                              resign_note: "",
                            })
                          }
                        >
                          <RotateCcw className="h-3.5 w-3.5" /> เปิดใช้งานอีกครั้ง
                        </Button>
                      )}
                    </div>
                    {modal.form.status === "inactive" && (
                      <p className="mt-2 text-label text-ink-400">
                        กดบันทึกเพื่อยืนยันการเปิดใช้งาน — พนักงานจะกลับเข้าสู่รอบเงินเดือนถัดไป
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {modalTab === "documents" &&
              (modal.mode === "edit" ? (
                <EmployeeDocumentsPanel userId={userId ?? ""} employeeId={modal.form.id} />
              ) : (
                <p className="text-label text-ink-400">
                  บันทึกพนักงานก่อน แล้วค่อยอัปโหลดเอกสาร (บัตรประชาชน, ทะเบียนบ้าน, สมุดบัญชี)
                  ในภายหลัง
                </p>
              ))}

            {modalTab === "recurring" &&
              (modal.mode === "edit" ? (
                <RecurringPanel employeeId={modal.form.id} />
              ) : (
                <p className="text-label text-ink-400">
                  บันทึกรายการพนักงานก่อน แล้วค่อยเพิ่มรายการประจำ (เช่น เงินกู้, ค่างวด) ในภายหลัง
                </p>
              ))}

            {modalTab === "history" &&
              (modal.mode === "edit" ? (
                <ActivityPanel entityType="employee" entityId={modal.form.id} />
              ) : (
                <p className="text-label text-ink-400">ประวัติจะแสดงหลังจากบันทึกพนักงานแล้ว</p>
              ))}

            <div className="sticky bottom-0 -mx-1 bg-white/95 backdrop-blur pt-2 pb-1">
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  onClick={closeModal}
                  className="flex-1"
                  disabled={saving}
                >
                  ยกเลิก
                </Button>
                <Button onClick={handleSave} className="flex-1" disabled={saving}>
                  {saving ? "กำลังบันทึก..." : "บันทึก"}
                </Button>
              </div>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={offboardingEmployee !== null}
        onClose={() => setOffboardingEmployee(null)}
        title="จบการจ้างงาน"
      >
        {offboardingEmployee && (
          <div className="space-y-4">
            <p className="text-body text-ink-600">
              ยืนยันการจบการจ้างงาน <strong>{offboardingEmployee.full_name}</strong> (รหัส{" "}
              {offboardingEmployee.employee_code})
            </p>
            <div className="bg-primary-soft border border-primary-border rounded-control p-3 flex items-start gap-2">
              <AlertCircle className="w-5 h-5 text-primary shrink-0 mt-0.5" />
              <p className="text-label text-primary-deep">
                ข้อมูลในรอบเงินเดือนก่อนหน้าและสลิปเงินเดือนจะถูกเก็บไว้ตามเดิม
                พนักงานจะไม่แสดงในรอบเงินเดือนถัดไป
              </p>
            </div>
            <DateInput
              label="วันที่ลาออก"
              value={offboardingDate}
              onChange={(e) => setOffboardingDate(e.target.value)}
            />
            <Select
              label="เหตุผลการลาออก"
              value={offboardingReason}
              onChange={(e) => setOffboardingReason(e.target.value)}
            >
              <option value="">เลือกเหตุผล</option>
              {RESIGN_REASONS.map((reason) => (
                <option key={reason.value} value={reason.value}>
                  {reason.label}
                </option>
              ))}
            </Select>
            {offboardingReason === "other" && (
              <Input
                label="รายละเอียดเหตุผล (บังคับ)"
                value={offboardingNote}
                onChange={(e) => setOffboardingNote(e.target.value)}
                placeholder="รายละเอียดเพิ่มเติม"
              />
            )}
            <div className="flex gap-2 pt-1">
              <Button
                variant="secondary"
                onClick={() => setOffboardingEmployee(null)}
                className="flex-1"
              >
                ยกเลิก
              </Button>
              <Button variant="danger" onClick={handleOffboard} className="flex-1">
                จบการจ้างงาน
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={deletingEmployee !== null}
        onClose={() => setDeletingEmployee(null)}
        title="ลบพนักงาน"
      >
        {deletingEmployee && (
          <div className="space-y-4">
            <div className="bg-danger-soft border border-danger-border rounded-control p-3 flex items-start gap-2">
              <AlertCircle className="w-5 h-5 text-danger shrink-0 mt-0.5" />
              <p className="text-body text-danger-text">
                ต้องการลบพนักงาน <strong>{deletingEmployee.full_name}</strong> ทั้งหมด?
                การดำเนินการนี้ไม่สามารถย้อนกลับได้ ถ้าพนักงานเคยมีประวัติในรอบเงินเดือน จะลบไม่ได้
                — ให้ใช้ จบการจ้างงาน แทนเพื่อเก็บประวัติไว้
              </p>
            </div>
            <div className="flex gap-2 pt-1">
              <Button
                variant="secondary"
                onClick={() => setDeletingEmployee(null)}
                className="flex-1"
              >
                ยกเลิก
              </Button>
              <Button variant="danger" onClick={handleDelete} className="flex-1">
                ลบพนักงาน
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={showExportModal}
        onClose={() => setShowExportModal(false)}
        title="ส่งออกรายงานพนักงาน"
      >
        <div className="space-y-4">
          <p className="text-body text-ink-600">
            ทะเบียนพนักงานประจำเดือน พร้อมสถานะประกันสังคมและรายการเข้า–ออก ดาวน์โหลดเป็นไฟล์ Excel
            (.xlsx)
          </p>
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="เดือนรายงาน"
              value={reportMonth}
              onChange={(event) => setReportMonth(Number(event.target.value))}
            >
              {REPORT_MONTHS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </Select>
            <Select
              label="ปีรายงาน"
              value={reportYear}
              onChange={(event) => setReportYear(Number(event.target.value))}
            >
              {Array.from(new Set([reportYear - 2, reportYear - 1, reportYear, reportYear + 1]))
                .sort((a, b) => b - a)
                .map((y) => (
                  <option key={y} value={y}>
                    {toEraYear(y, docDate.era)}
                  </option>
                ))}
            </Select>
          </div>
          <div className="rounded-control border border-card-border bg-paper-field px-3 py-2 text-label text-ink-500">
            พนักงานทั้งหมด {employees.length} คน · กำลังทำงาน {activeCount} คน · ข้อมูลไม่ครบ{" "}
            {incompleteCount} คน
          </div>
          <div className="flex gap-2 pt-1">
            <Button
              variant="secondary"
              onClick={() => setShowExportModal(false)}
              className="flex-1"
            >
              ยกเลิก
            </Button>
            <Button onClick={handleExportEmployeeReport} className="flex-1">
              <Download className="h-4 w-4" /> ดาวน์โหลด Excel
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={confirmDiscard} onClose={() => setConfirmDiscard(false)} title="ทิ้งการแก้ไข?">
        <div className="space-y-4">
          <p className="text-body text-ink-600">
            มีข้อมูลที่ยังไม่ได้บันทึกในฟอร์มนี้ หากปิดตอนนี้ การแก้ไขจะหายไป
          </p>
          <div className="flex gap-2 pt-1">
            <Button variant="secondary" onClick={() => setConfirmDiscard(false)} className="flex-1">
              แก้ไขต่อ
            </Button>
            <Button variant="danger" onClick={forceCloseModal} className="flex-1">
              ทิ้งการแก้ไข
            </Button>
          </div>
        </div>
      </Modal>
    </AppShell>
  );
}

interface ActivityPanelProps {
  entityType: string;
  entityId: string;
}

function ActivityPanel({ entityType, entityId }: ActivityPanelProps) {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const docDate = useDocDate();
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    getAuditLogForEntity(entityType, entityId).then((data) => {
      setLogs(data);
      setLoading(false);
    });
  }, [entityType, entityId]);

  return (
    <div>
      <div className="flex items-center gap-2 mb-3">
        <History className="w-4 h-4 text-ink-500" />
        <span className="text-label font-semibold text-ink-700">ประวัติการเปลี่ยนแปลง</span>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-ink-400">
          <Spinner />
          <span className="text-label">กำลังโหลด...</span>
        </div>
      ) : logs.length === 0 ? (
        <div className="flex items-center gap-2 text-ink-400">
          <History className="w-4 h-4" />
          <span className="text-label">ไม่มีประวัติการเปลี่ยนแปลง</span>
        </div>
      ) : (
        <div className="space-y-2 max-h-40 overflow-y-auto">
          {logs.map((log) => (
            <div key={log.id} className="flex items-start gap-2 text-label">
              <span className="text-title leading-none">{getActionIcon(log.action)}</span>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-ink-700">{getActionLabel(log.action)}</span>
                  <span className="text-ink-400">{formatAuditDetail(log)}</span>
                </div>
                <div className="text-ink-400 text-label">
                  {formatAuditTime(log.created_at, docDate.era)}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function formatAuditDetail(log: AuditLogEntry): string {
  const d = log.details;
  if (log.action === "salary_changed") {
    return `${formatCurrency(Number(d.old_value) || 0)} → ${formatCurrency(Number(d.new_value) || 0)}`;
  }
  if (log.action === "employee_activated") return "เปิดใช้งานใหม่";
  if (log.action === "employee_terminated") return "สิ้นสุดการจ้างงาน";
  if (log.action === "employee_created") return d.employee_code ? `รหัส ${d.employee_code}` : "";
  if (log.action === "employee_deleted") return d.employee_code ? `รหัส ${d.employee_code}` : "";
  if (d.field) {
    const from = d.old_value ? String(d.old_value) : "";
    const to = d.new_value ? String(d.new_value) : "";
    if (from && to && from !== to) {
      return `${from} → ${to}`;
    }
    return `ฟิลด์ ${d.field}`;
  }
  return "";
}

function formatAuditTime(dateStr: string, era: YearEra): string {
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  const diffHr = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHr / 24);

  if (diffMin < 1) return "เมื่อสักครู่";
  if (diffMin < 60) return `${diffMin} นาทีที่แล้ว`;
  if (diffHr < 24) return `${diffHr} ชั่วโมงที่แล้ว`;
  if (diffDay < 7) return `${diffDay} วันที่แล้ว`;
  return formatDocDate(date.toISOString(), era);
}

interface RecurringPanelProps {
  employeeId: string;
}

function RecurringPanel({ employeeId }: RecurringPanelProps) {
  const toast = useToast();
  const { workspaceUserId } = useWorkspaceRole();
  const [items, setItems] = useState<RecurringTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [schemaMissing, setSchemaMissing] = useState(false);
  // Text fields are committed on blur: typing must never fire a PATCH per key
  // (or race the busy guard and silently drop characters).
  const [drafts, setDrafts] = useState<Record<string, { label?: string; amount?: string }>>({});

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    supabase
      .from("payroll_recurring_items")
      .select("*")
      .eq("employee_id", employeeId)
      .order("sort_order", { ascending: true })
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          setSchemaMissing(true);
          setItems([]);
        } else {
          setSchemaMissing(false);
          setItems((data ?? []) as RecurringTemplate[]);
        }
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [employeeId]);

  async function addItem() {
    if (!workspaceUserId || busy) return;
    setBusy(true);
    const nextSort = items.reduce((m, i) => Math.max(m, i.sort_order), 0) + 1;
    const { data, error } = await supabase
      .from("payroll_recurring_items")
      .insert({
        user_id: workspaceUserId,
        employee_id: employeeId,
        direction: "deduction",
        label: "",
        amount: 0,
        active: true,
        sort_order: nextSort,
      })
      .select("*")
      .single();
    if (error) {
      toast.error("ไม่สามารถเพิ่มรายการได้");
    } else {
      setItems((prev) => [...prev, data as RecurringTemplate]);
    }
    setBusy(false);
  }

  async function patchItem(id: string, patch: Partial<RecurringTemplate>) {
    if (!workspaceUserId) return;
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, ...patch } : i)));
    const { error } = await supabase.from("payroll_recurring_items").update(patch).eq("id", id);
    if (error) toast.error("บันทึกไม่สำเร็จ");
  }

  function clearDraft(id: string, field: "label" | "amount") {
    setDrafts((prev) => {
      const current = prev[id];
      if (!current || current[field] === undefined) return prev;
      const next = { ...prev, [id]: { ...current, [field]: undefined } };
      return next;
    });
  }

  async function removeItem(id: string) {
    if (!workspaceUserId || busy) return;
    setBusy(true);
    setItems((prev) => prev.filter((i) => i.id !== id));
    const { error } = await supabase.from("payroll_recurring_items").delete().eq("id", id);
    if (error) toast.error("ลบไม่สำเร็จ");
    setBusy(false);
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Repeat className="w-4 h-4 text-ink-500" />
          <span className="text-label font-semibold text-ink-700">
            รายการประจำ (เติมอัตโนมัติในรอบใหม่)
          </span>
        </div>
        <Button
          size="sm"
          variant="ghost"
          onClick={addItem}
          disabled={busy}
          className="!px-2 !py-1 !h-7"
        >
          <Plus className="w-3 h-3" /> เพิ่ม
        </Button>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-ink-400">
          <Spinner />
          <span className="text-label">กำลังโหลด...</span>
        </div>
      ) : schemaMissing ? (
        <p className="text-label text-warning-text flex items-start gap-1">
          <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          ฟีเจอร์นี้ต้องอัปเดตฐานข้อมูลก่อน (migration: payroll_recurring_items)
        </p>
      ) : items.length === 0 ? (
        <p className="text-label text-ink-400">
          เช่น ค่างวดรถ/บ้าน, เงินกู้สหกรณ์, ค่าอาหาร —
          รายการจะถูกเติมให้พนักงานคนนี้อัตโนมัติในทุกรอบใหม่
        </p>
      ) : (
        <div className="space-y-2 overflow-x-auto">
          <div className="grid min-w-max grid-cols-[92px_1fr_96px_46px_32px] gap-2 text-label text-ink-400 font-medium px-1">
            <span>ประเภท</span>
            <span>รายการ</span>
            <span className="text-right">จำนวน (฿)</span>
            <span>ใช้งาน</span>
            <span></span>
          </div>
          {items.map((item) => (
            <div
              key={item.id}
              className="grid min-w-max grid-cols-[92px_1fr_96px_46px_32px] gap-2 items-center"
            >
              <Select
                value={item.direction}
                onChange={(e) =>
                  patchItem(item.id, { direction: e.target.value as "addition" | "deduction" })
                }
                className="!h-8 !text-label"
              >
                <option value="addition">เงินเพิ่ม</option>
                <option value="deduction">เงินหัก</option>
              </Select>
              <Input
                value={drafts[item.id]?.label ?? item.label}
                onChange={(e) =>
                  setDrafts((prev) => ({
                    ...prev,
                    [item.id]: { ...prev[item.id], label: e.target.value },
                  }))
                }
                onBlur={(e) => {
                  const value = e.target.value;
                  if (value !== item.label) patchItem(item.id, { label: value });
                  clearDraft(item.id, "label");
                }}
                placeholder="เช่น เงินกู้ยืมสหกรณ์"
                className="!h-8 !text-label"
              />
              <Input
                type="number"
                min="0"
                value={drafts[item.id]?.amount ?? item.amount ?? ""}
                onChange={(e) =>
                  setDrafts((prev) => ({
                    ...prev,
                    [item.id]: { ...prev[item.id], amount: e.target.value },
                  }))
                }
                onBlur={(e) => {
                  const amount = parseFloat(e.target.value) || 0;
                  if (amount !== item.amount) patchItem(item.id, { amount });
                  clearDraft(item.id, "amount");
                }}
                placeholder="฿"
                className="!h-8 !text-label text-right"
              />
              <button
                onClick={() => patchItem(item.id, { active: !item.active })}
                aria-label={item.active ? "ปิดการใช้งาน" : "เปิดการใช้งาน"}
                className={`flex h-11 w-11 items-center justify-center rounded-control transition-colors md:h-7 md:w-7 ${item.active ? "bg-success-soft text-success-text hover:bg-success-soft" : "bg-paper-field text-ink-300 hover:text-ink-500"}`}
                title={item.active ? "กำลังใช้งาน" : "ปิดไว้"}
              >
                {item.active ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Circle className="w-3.5 h-3.5" />
                )}
              </button>
              <button
                onClick={() => removeItem(item.id)}
                disabled={busy}
                className="flex h-11 w-11 items-center justify-center rounded-control hover:bg-danger-soft text-ink-400 hover:text-danger transition-colors md:h-7 md:w-7"
                aria-label="ลบรายการ"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const DOC_SLOTS = [
  { type: "id_card", label: "บัตรประชาชน" },
  { type: "house_registration", label: "ทะเบียนบ้าน" },
  { type: "bank_book", label: "สมุดบัญชี" },
] as const;

type DocSlotType = (typeof DOC_SLOTS)[number]["type"] | "other";

function EmployeeDocumentsPanel({ userId, employeeId }: { userId: string; employeeId: string }) {
  const toast = useToast();
  const [docs, setDocs] = useState<EmployeeDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [schemaMissing, setSchemaMissing] = useState(false);
  const [otherLabel, setOtherLabel] = useState("");
  const [addCount, setAddCount] = useState(0);
  const [openingId, setOpeningId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    supabase
      .from("employee_documents")
      .select("*")
      .eq("employee_id", employeeId)
      .order("uploaded_at", { ascending: true })
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          setSchemaMissing(true);
          setDocs([]);
        } else {
          setSchemaMissing(false);
          setDocs((data ?? []) as EmployeeDocument[]);
        }
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [employeeId]);

  function slotKey(docType: string, ext: string): string {
    return `employees/${employeeId}/${docType}-${Date.now()}.${ext}`;
  }

  async function auditDoc(action: string, docType: string, label: string, fileName: string) {
    await logAuditEvent({
      action: action as typeof AUDIT_ACTIONS.EMPLOYEE_DOCUMENT_ADDED,
      entity_type: AUDIT_ENTITY_TYPES.EMPLOYEE,
      entity_id: employeeId,
      details: { doc_type: docType, label, file_name: fileName },
    });
  }

  async function handleSlotChange(
    docType: DocSlotType,
    label: string,
    key: string | null,
    file?: UploadedFileMeta | null,
  ) {
    if (!userId) return;
    const previous = docs.filter((d) => d.doc_type === docType && (d.label ?? "") === label);
    if (key === null) {
      if (previous.length === 0) return;
      const { error } = await supabase
        .from("employee_documents")
        .delete()
        .in(
          "id",
          previous.map((d) => d.id),
        );
      if (error) {
        toast.error("ลบเอกสารไม่สำเร็จ");
        return;
      }
      setDocs((prev) => prev.filter((d) => !previous.some((p) => p.id === d.id)));
      await auditDoc(
        AUDIT_ACTIONS.EMPLOYEE_DOCUMENT_REMOVED,
        docType,
        label,
        previous[0].file_name ?? "",
      );
      return;
    }
    const { data, error } = await supabase
      .from("employee_documents")
      .insert({
        user_id: userId,
        employee_id: employeeId,
        doc_type: docType,
        label: label || null,
        r2_key: key,
        file_name: file?.name ?? null,
        mime_type: file?.type ?? null,
        file_size: file?.size ?? null,
      })
      .select("*")
      .single();
    if (error || !data) {
      toast.error("บันทึกเอกสารไม่สำเร็จ");
      return;
    }
    setDocs((prev) => [
      ...prev.filter((d) => !previous.some((p) => p.id === d.id)),
      data as EmployeeDocument,
    ]);
    // Fixed slots hold one row: drop the replaced predecessor row (its R2
    // object was already deleted by the uploader on replace).
    if (docType !== "other" && previous.length > 0) {
      await supabase
        .from("employee_documents")
        .delete()
        .in(
          "id",
          previous.map((d) => d.id),
        );
      setDocs((prev) => [
        ...prev.filter((d) => !previous.some((p) => p.id === d.id)),
        data as EmployeeDocument,
      ]);
    }
    await auditDoc(
      previous.length > 0 ? AUDIT_ACTIONS.EMPLOYEE_UPDATED : AUDIT_ACTIONS.EMPLOYEE_DOCUMENT_ADDED,
      docType,
      label,
      file?.name ?? "",
    );
    if (docType === "other") {
      setOtherLabel("");
      setAddCount((c) => c + 1);
    }
  }

  async function removeOtherDoc(doc: EmployeeDocument) {
    if (!userId) return;
    await deleteFromR2(doc.r2_key).catch(() => undefined);
    const { error } = await supabase.from("employee_documents").delete().eq("id", doc.id);
    if (error) {
      toast.error("ลบเอกสารไม่สำเร็จ");
      return;
    }
    setDocs((prev) => prev.filter((d) => d.id !== doc.id));
    await auditDoc(
      AUDIT_ACTIONS.EMPLOYEE_DOCUMENT_REMOVED,
      doc.doc_type,
      doc.label ?? "",
      doc.file_name ?? "",
    );
  }

  async function openDoc(doc: EmployeeDocument) {
    if (openingId) return;
    setOpeningId(doc.id);
    try {
      const url = await getR2PresignedUrl(doc.r2_key);
      window.open(url, "_blank", "noopener");
    } catch {
      toast.error("เปิดเอกสารไม่สำเร็จ");
    } finally {
      setOpeningId(null);
    }
  }

  const otherDocs = docs.filter((d) => d.doc_type === "other");

  return (
    <div>
      <div className="flex items-center gap-2 mb-3">
        <Paperclip className="w-4 h-4 text-ink-500" />
        <span className="text-label font-semibold text-ink-700">
          เอกสารส่วนตัว (เก็บเป็นความลับ — แสดงเฉพาะในหน้านี้)
        </span>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-ink-400">
          <Spinner />
          <span className="text-label">กำลังโหลด...</span>
        </div>
      ) : schemaMissing ? (
        <p className="text-label text-warning-text flex items-start gap-1">
          <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          ฟีเจอร์นี้ต้องอัปเดตฐานข้อมูลก่อน (migration: employee_documents)
        </p>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {DOC_SLOTS.map((slot) => {
              const existing = docs.find((d) => d.doc_type === slot.type);
              return (
                <ImageUpload
                  key={slot.type}
                  userId={userId}
                  storageKeyFn={(_uid, ext) => slotKey(slot.type, ext)}
                  currentKey={existing?.r2_key ?? null}
                  onKeyChange={(key, file) => handleSlotChange(slot.type, "", key, file)}
                  label={slot.label}
                  accept="image/*,.pdf"
                  loadPreview
                />
              );
            })}
          </div>

          <div>
            <div className="text-label font-semibold text-ink-700 mb-2">เอกสารอื่น ๆ</div>
            {otherDocs.length > 0 && (
              <div className="space-y-2 mb-3">
                {otherDocs.map((doc) => (
                  <div
                    key={doc.id}
                    className="flex items-center gap-2 rounded-control border border-card-border bg-white px-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-body font-medium text-ink-900">
                        {doc.label || doc.file_name || "เอกสาร"}
                      </div>
                      {doc.file_name && doc.label && (
                        <div className="truncate text-label text-ink-400">{doc.file_name}</div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => openDoc(doc)}
                      disabled={openingId !== null}
                      className="flex items-center gap-1 text-label font-medium text-primary hover:underline disabled:text-ink-300"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      เปิดดู
                    </button>
                    <button
                      type="button"
                      onClick={() => removeOtherDoc(doc)}
                      aria-label="ลบเอกสาร"
                      className="flex h-7 w-7 items-center justify-center rounded-control hover:bg-danger-soft text-ink-400 hover:text-danger transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="ชื่อเอกสาร"
                value={otherLabel}
                onChange={(e) => setOtherLabel(e.target.value)}
                placeholder="เช่น สัญญาจ้าง, วุฒิการศึกษา"
              />
              <ImageUpload
                key={`other-${addCount}`}
                userId={userId}
                storageKeyFn={(_uid, ext) => slotKey("other", ext)}
                currentKey={null}
                onKeyChange={(key, file) => handleSlotChange("other", otherLabel.trim(), key, file)}
                label="ไฟล์เอกสาร"
                accept="image/*,.pdf"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
