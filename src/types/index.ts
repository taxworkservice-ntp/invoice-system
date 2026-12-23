export type UserRole = "admin" | "client";
export type ClientMemberRole = "owner" | "manager" | "officer";
export type ClientMemberStatus = "active" | "disabled";

export type DocumentType =
  | "quotation"
  | "invoice"
  | "billing_note"
  | "receipt"
  | "delivery_note"
  | "credit_note"
  // Requires sql/20260824_credit_note_guards_and_debit_note.sql to be applied
  // (extends the DB document_type enum) before creating debit notes.
  | "debit_note";

export type DocumentStatus =
  | "draft"
  | "sent"
  | "converted"
  | "in_billing"
  | "paid"
  | "partially_paid"
  | "overdue"
  | "voided"
  | "generated"
  | "issued";

export type ItemType = "product" | "service";
export type JobDetailPresetField = string;
export type JobDetailFieldType = "text" | "dimension";
export type ClientFeatureKey =
  | "service_job_details"
  | "classic_v2_template"
  | "dn_appendix"
  | "payroll"
  | "payroll_runs"
  | "payroll_employees";

export type StockMovementType = "manual_in" | "manual_out" | "auto_out" | "auto_in" | "return_in";

export type PaymentMethod = "cash" | "bank_transfer" | "cheque";

export type WhtRate = "0" | "1" | "2" | "3" | "5";

export type StoragePurpose =
  "logos" | "signatures" | "stamps" | "pdfs" | "exports" | "attachments" | "line-images";

export type WhtFormType = "pnd1" | "pnd1_special" | "pnd2" | "pnd3" | "pnd2a" | "pnd3a" | "pnd53";

export interface Profile {
  id: string;
  auth_user_id?: string;
  role: UserRole;
  workspace_role?: ClientMemberRole | null;
  workspace_user_id?: string | null;
  workspace_permissions?: Partial<Record<string, boolean>> | null;
  /** Session-only marker: admin viewing this workspace via view-as (never stored). */
  viewing_as?: boolean;
  created_at: string;
}

export interface ClientMember {
  id: string;
  workspace_user_id: string;
  member_user_id: string;
  role: ClientMemberRole;
  status: ClientMemberStatus;
  permissions: Partial<Record<string, boolean>> | null;
  custom_role_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface BankAccount {
  id: string;
  user_id: string;
  bank_name: string;
  account_number: string;
  account_holder_name: string | null;
  is_primary: boolean;
  is_active: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface ClientProfile {
  id: string;
  user_id: string;
  /**
   * Whether discount inputs are offered in this workspace (Settings ›
   * Documents). Display-only — never zeroes or hides a stored discount.
   * Undefined/null on workspaces that predate the column = enabled.
   */
  discounts_enabled?: boolean | null;
  /**
   * Year system for this client's dates — `ce` (ค.ศ., "2026") or `be`
   * (พ.ศ., "2569"). Set by the platform administrator only (guard trigger);
   * absence reads as `be`, the historical behaviour.
   */
  year_era?: "ce" | "be" | null;
  company_name_th: string;
  company_name_en: string | null;
  tax_id: string | null;
  address: string | null;
  phone: string | null;
  contact_name: string | null;
  logo_url: string | null;
  logo_size: string | null;
  vat_registered: boolean;
  vat_rate: number;
  default_wht_rate: WhtRate;
  credit_term_days: number;
  stock_deduct_trigger: string;
  pdf_template: "modern" | "classic_v2";
  classic_terms: string | null;
  /** Per-document-type closing-terms text (null = fall back to classic_terms).
   * Keys: quotation/invoice/billing_note/receipt/credit_note/debit_note. */
  classic_terms_by_type?: Record<string, string> | null;
  /** Workspace default printed titles per document type (phase 1: invoice). */
  print_titles_by_type?: {
    invoice?: { preset?: string | null } | null;
  } | null;
  bank_name: string | null;
  bank_account: string | null;
  /** SSO employer identifiers for สปส.1-10 filing (branch defaults to head office). */
  sso_account_no: string | null;
  sso_branch_no: string | null;
  signature_url: string | null;
  stamp_url: string | null;
  signature_scale?: string | null;
  stamp_scale?: string | null;
  /** @deprecated superseded by pdf_font_scale (shared by Modern + Classic V2). */
  classic_v2_font_scale?: string | null;
  /** @deprecated superseded by pdf_section_font_scales. */
  classic_v2_section_font_scales?: Record<string, string> | null;
  /** @deprecated superseded by pdf_type_font_scales. */
  classic_v2_type_font_scales?: Record<string, Record<string, string>> | null;
  /** Shared document font-size preset for the active HTML template (Modern + Classic V2). */
  pdf_font_scale?: string | null;
  /** Shared per-section font-size overrides (jsonb: slot -> preset or 'inherit'). */
  pdf_section_font_scales?: Record<string, string> | null;
  /** Shared per-document-type font-size overrides (jsonb: doc_type -> { slot -> preset }). */
  pdf_type_font_scales?: Record<string, Record<string, string>> | null;
  /** Classic V2: repeat the full header + customer info on every page. */
  classic_v2_full_page_header?: boolean;
  /** Classic V2: hide English sub-labels (thead, meta, totals, signatures) to save vertical space. */
  classic_v2_hide_english_labels?: boolean;
  /** Classic V2: compact signature band (single-line titles, reduced fill heights). */
  classic_v2_compact_signature?: boolean;
  /** Classic V2: print a signature-initials strip at the bottom of every non-final page (default off). */
  classic_v2_sign_every_page?: boolean;
  /** Classic V2: render item-table text (headers, amounts, group labels) in regular weight (default off). */
  classic_v2_regular_item_font?: boolean;
  /**
   * Classic V2: how much of the items table's inner grid is drawn.
   *   "all"  — row separators + column rules (default)
   *   "rows" — row separators only
   *   "none" — no inner lines (the header separator, the divide between DN
   *            groups and the table frame still print)
   */
  classic_v2_table_lines?: "all" | "rows" | "none";
  /** Classic V2 delivery notes: tighten paddings/margins/line-height (no font change) to fit more lines per page. */
  classic_v2_compact_dn?: boolean;
  /**
   * Classic V2: run the items table's column rules through the merged band
   * rows (the DN group heading and the project heading). Their text moves
   * into the description column and wraps there, so a long heading takes more
   * lines. Default off — the band keeps the full row width.
   */
  classic_v2_column_rules_continuous?: boolean;
  show_signature_on_wht: boolean;
  show_stamp_on_wht: boolean;
  show_signature_on_docs?: Record<string, boolean> | null;
  show_stamp_on_docs?: Record<string, boolean> | null;
  delivery_note_show_full_totals?: boolean;
  /** Default amount-display mode for new delivery notes; null = user must choose each time. */
  delivery_note_amount_display?: "full" | "hidden" | "blank" | null;
  /** Catalog-price deviation warning threshold in % (0 = off, null = default 10). */
  price_deviation_warn_pct?: number | null;
  /** Mandatory per-line price review before a DN can be saved (opt-in, default off). */
  require_dn_price_review?: boolean;
  show_logo: boolean;
  show_company_name: boolean;
  /** Show customer avatars in lists (default off). Off = names only, no boxes. */
  show_customer_avatars: boolean;
  logo_layout?: "left" | "above" | null;
  dev_mode_enabled: boolean;
  dev_effective_date: string | null;
  created_at: string;
  updated_at: string;
}

export interface ClientFeature {
  id: string;
  user_id: string;
  feature_key: ClientFeatureKey;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface UserPreferences {
  user_id: string;
  new_deal_favorites: string[];
  created_at: string;
  updated_at: string;
}

export type DocNumberFormatPreset =
  | "year_month"
  | "year"
  | "running"
  | "slash_year_month"
  | "short_year_month";

export interface DocNumberSequence {
  id: string;
  user_id: string;
  doc_type: DocumentType;
  prefix: string;
  reset_yearly: boolean;
  last_year: number | null;
  last_month: number | null;
  last_sequence: number;
  start_sequence: number;
  format_preset: DocNumberFormatPreset;
  seq_padding: number;
  number_era: "be" | "ce";
  reset_period: "never" | "yearly" | "monthly";
  period_key: string | null;
  last_change_reason?: string | null;
}

export interface Customer {
  id: string;
  user_id: string;
  name: string;
  tax_id: string | null;
  address: string | null;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  note: string | null;
  code: string | null;
  is_active: boolean;
  is_favorite: boolean;
  avatar_initials: string | null;
  avatar_color: string | null;
  /** Hide this customer's avatar (blank placeholder box keeps list rows aligned). */
  avatar_hidden: boolean;
  credit_term_days: number | null;
  created_at: string;
  updated_at: string;
}

export interface WhtVendor {
  id: string;
  user_id: string;
  name: string;
  vendor_type: "company" | "individual";
  tax_id: string | null;
  address: string | null;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  note: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export type WhtStatus = "active" | "done";

export type WhtRecordSource = "manual" | "payroll";

export interface WhtRecord {
  id: string;
  user_id: string;
  vendor_id: string;
  form_type: WhtFormType;
  issue_date: string;
  amount: number;
  wht_rate: number;
  wht_amount: number;
  certificate_no: string | null;
  certificate_generated_at: string | null;
  description: string | null;
  note: string | null;
  status: WhtStatus;
  source: WhtRecordSource;
  payroll_run_id: string | null;
  employee_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface Item {
  id: string;
  user_id: string;
  name: string;
  sku: string | null;
  item_type: ItemType;
  unit_price: number;
  has_job_details: boolean;
  base_unit: string;
  carton_unit: string | null;
  qty_per_carton: number | null;
  stock_count: number;
  avg_cost: number;
  stock_value: number;
  low_stock_threshold: number;
  is_active: boolean;
  is_favorite: boolean;
  created_at: string;
  updated_at: string;
}

export interface ItemJobDetailPreset {
  id: string;
  user_id: string;
  item_id: string;
  field_key: JobDetailPresetField;
  value: string;
  sort_order: number;
  created_at: string;
}

export interface ItemJobDetailField {
  id: string;
  user_id: string;
  item_id: string;
  field_key: JobDetailPresetField;
  label: string;
  field_type: JobDetailFieldType;
  sort_order: number;
  is_enabled: boolean;
  is_custom: boolean;
  default_unit: string | null;
  created_at: string;
  updated_at: string;
}

export interface StockMovement {
  id: string;
  item_id: string;
  user_id: string;
  movement_type: StockMovementType;
  qty_base: number;
  qty_carton: number | null;
  carton_unit: string | null;
  balance_after: number;
  unit_cost: number | null;
  movement_value: number | null;
  balance_value_after: number | null;
  reason: string | null;
  document_id: string | null;
  parent_movement_id: string | null;
  created_at: string;
}

export interface DealActivity {
  id: string;
  deal_id?: string;
  document_id: string | null;
  user_id?: string | null;
  actor_name: string;
  actor_role: string;
  event_type: string;
  description: string;
  metadata: {
    doc_type?: string;
    doc_number?: string | null;
    status?: string;
    amount?: number | null;
    old_status?: string | null;
    amount_before?: number | null;
    voided_reason?: string | null;
  };
  created_at: string;
}

export interface Deal {
  id: string;
  user_id: string;
  customer_id: string;
  title: string | null;
  deal_number: string | null;
  manual_stage?: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  notes?: {
    content: string;
    user_id: string;
    author_name: string;
    author_role: string;
    created_at: string;
  }[];
}

export interface Document {
  id: string;
  user_id: string;
  deal_id: string | null;
  customer_id: string;
  doc_type: DocumentType;
  doc_number: string | null;
  status: DocumentStatus;
  issue_date: string;
  due_date: string | null;
  vat_registered: boolean;
  vat_rate: number;
  wht_rate: number;
  discount_percent: number;
  discount_amount: number;
  subtotal: number;
  vat_amount: number;
  total_amount: number;
  wht_amount: number;
  net_payable: number;
  note: string | null;
  /** Optional customer PO reference — prints as เลขที่ใบสั่งซื้อ / PO NO. (classic V2). */
  customer_po_number: string | null;
  /** Optional free-text SO group header (delivery notes, classic V2 only).
   * Printed verbatim as group "1." above the lines; empty = flat numbering. */
  dn_so_header: string | null;
  /** Optional project name — prints as ชื่อโครงการ / PROJECT (classic V2). */
  task_name: string | null;
  payment_method: PaymentMethod | null;
  bank_account_id: string | null;
  payment_detail?: {
    cheque_no?: string | null;
    cheque_bank?: string | null;
    cheque_date?: string | null;
  } | null;
  /** @deprecated DN appendix feature removed — stored value is ignored on print. */
  dn_appendix?: boolean;
  wht_certificate_no: string | null;
  paid_at: string | null;
  amount_received: number | null;
  backdated_at: string | null;
  backdated_by_user_id: string | null;
  backdated_reason: string | null;
  voided_at: string | null;
  voided_reason: string | null;
  copied_from_id: string | null;
  converted_from_id: string | null;
  hide_amounts_on_print?: boolean;
  is_blank_form?: boolean;
  show_full_totals?: boolean;
  show_dn_variance?: boolean;
  /** Classic V2 per-document font-scale override (null = workspace default). */
  print_font_scale?: string | null;
  /**
   * Tax invoice (ใบกำกับภาษี) printed-header title preset. PRINT-ONLY: doc_type
   * stays "invoice". null = standard type label. See PRINT_TITLE_PRESETS.
   */
  print_title_variant?: string | null;
  created_at: string;
  updated_at: string;
  /**
   * PDF cache version — bumped by every render input (line items, links,
   * customer, profile, bank account, derivatives). Separate from `updated_at`
   * so profile/customer edits don't move the user-facing "last edited".
   * See supabase/migrations/20260915120000_pdf_render_version.sql.
   */
  render_updated_at?: string | null;
  customer?: Customer;
  deal?: Deal;
  line_items?: DocumentLineItem[];
  billing_invoices?: BillingNoteInvoice[];
  receipt_invoices?: ReceiptInvoice[];
  invoice_delivery_notes?: InvoiceDeliveryNote[];
}

export interface StorageFile {
  id: string;
  user_id: string;
  document_id: string | null;
  r2_key: string;
  purpose: StoragePurpose;
  filename: string;
  content_type: string;
  size_bytes: number;
  created_at: string;
  updated_at: string;
}

export interface DocumentLineItem {
  id: string;
  document_id: string;
  user_id: string;
  item_id: string | null;
  item_name: string;
  line_note: string | null;
  item_sku: string | null;
  item_type: ItemType;
  unit: string;
  unit_price: number;
  quantity: number;
  base_quantity: number | null;
  discount_percent: number;
  discount_amount: number;
  qty_carton: number | null;
  carton_unit: string | null;
  source_document_id: string | null;
  source_line_item_id: string | null;
  /** Frozen DN section index (0-based among marker-led runs, null = ungrouped).
   * Set on invoice lines at billing time; the invoice prints one group per
   * section. Null keeps the legacy single-group path. */
  source_section?: number | null;
  source_delivered_qty: number | null;
  source_unit_price: number | null;
  /** Optional per-line example photo (R2 proxied URL) — printed on classic V2 quotations. */
  image_url: string | null;
  /** Display-only marker: collapsed into a โหมดอ้างอิง reference line at print time. */
  ref_collapsed?: boolean;
  line_total: number;
  hide_amounts_on_print: boolean;
  sort_order: number;
  created_at: string;
}

export interface BillingNoteInvoice {
  id: string;
  billing_note_id: string;
  invoice_id: string;
  user_id: string;
  invoice_number: string;
  issue_date: string | null;
  subtotal: number;
  vat_amount: number;
  total_amount: number;
  /** Set when the billing note was voided/unlinked; null/undefined = active link. */
  released_at?: string | null;
  created_at: string;
}

export interface ReceiptInvoice {
  id: string;
  receipt_id: string;
  invoice_id: string;
  source_billing_note_id: string | null;
  user_id: string;
  invoice_number: string;
  issue_date: string | null;
  subtotal: number;
  vat_amount: number;
  total_amount: number;
  paid_amount: number;
  created_at: string;
}

export interface InvoiceDeliveryNote {
  id: string;
  invoice_id: string;
  delivery_note_id: string;
  user_id: string;
  delivery_note_number: string;
  issue_date: string | null;
  /** Frozen snapshot of the DN's dn_so_header at billing time (nullable). */
  so_header: string | null;
  subtotal: number;
  vat_amount: number;
  total_amount: number;
  released_at: string | null;
  created_at: string;
}

export interface DealNote {
  id: string;
  deal_id: string;
  user_id: string;
  author_name: string;
  author_role: "owner" | "manager" | "officer";
  content: string;
  created_at: string;
}

export interface TaxResult {
  grossSubtotal: number;
  lineDiscountAmount: number;
  subtotalBeforeDiscount: number;
  discountAmount: number;
  subtotal: number;
  vatAmount: number;
  total: number;
  whtAmount: number;
  netPayable: number;
}

export interface DealCardData {
  deal_id: string;
  customer_name: string;
  item_summary: string;
  amount: number;
  status: DocumentStatus;
  stage: "quote" | "invoice" | "collect" | "done";
  doc_type: DocumentType;
  document_id: string;
  doc_number: string | null;
  updated_at: string;
}

export interface SummaryMetrics {
  unpaid: number;
  receivedThisMonth: number;
  overdue: number;
}

export interface Employee {
  id: string;
  user_id: string;
  employee_code: string;
  full_name: string;
  tax_id: string | null;
  address: string | null;
  position: string;
  department: string | null;
  salary_type: "monthly" | "daily";
  base_salary: number;
  bank_name: string | null;
  bank_account: string | null;
  sso_registered: boolean;
  start_date: string;
  date_of_birth: string | null;
  status: "active" | "inactive";
  end_date: string | null;
  resign_reason: string | null;
  resign_note: string | null;
  created_at: string;
  updated_at: string;
}

export type EmployeeResignReason =
  "resigned" | "contract_ended" | "terminated" | "retired" | "other";

export interface EmployeeDocument {
  id: string;
  user_id: string;
  employee_id: string;
  doc_type: "id_card" | "house_registration" | "bank_book" | "other";
  label: string | null;
  r2_key: string;
  file_name: string | null;
  mime_type: string | null;
  file_size: number | null;
  uploaded_at: string;
}

export interface PayrollRun {
  id: string;
  user_id: string;
  period_month: number;
  period_year: number;
  period_start: string;
  period_end: string;
  label: string | null;
  pay_date: string;
  status: "draft" | "finalized";
  batch_type: PayrollBatchType;
  /** Independent OT cut-off window (HumanSoft "งวดโอที"). Null = follows salary period. */
  ot_start: string | null;
  ot_end: string | null;
  revision: number;
  finalized_at: string | null;
  finalized_by: string | null;
  reopened_at: string | null;
  reopened_by: string | null;
  total_gross: number;
  total_net: number;
  employee_count: number;
  created_at: string;
  updated_at: string;
}

export interface OtEntry {
  hours: number;
  type: "normal" | "holiday";
  multiplier: number;
}

export interface PayrollAddition {
  label: string;
  amount: number;
  /** Typed category (HumanSoft-style income taxonomy). Null = legacy free-text row. */
  kind?: string | null;
}

export interface PayrollDeduction {
  label: string;
  amount: number;
  /** Typed category (advance / loan / fund / welfare …). Null = legacy free-text row. */
  kind?: string | null;
}

export interface PayrollLineItem {
  id: string;
  payroll_run_id: string;
  employee_id: string;
  days_worked: number | null;
  absent_days: number | null;
  absence_daily_rate: number | null;
  ot_entries: OtEntry[];
  additions: PayrollAddition[];
  deductions: PayrollDeduction[];
  gross_pay: number | null;
  sso_employee: number | null;
  sso_employer: number | null;
  withholding_tax: number | null;
  net_pay: number | null;
  employee_code_snapshot: string | null;
  full_name_snapshot: string | null;
  position_snapshot: string | null;
  salary_type_snapshot: "monthly" | "daily" | null;
  base_salary_snapshot: number | null;
}

export type PayrollRoundingRule = "round" | "floor" | "ceil";
export type PayrollProrateMode = "fixed_30" | "actual_days";
export type PayFrequency = "monthly" | "semimonthly" | "weekly" | "custom";

/** Disbursement batch kind: salary and OT settle on independent cadences
 *  sharing one statutory month; adjustments hold corrections. */
export type PayrollBatchType = "salary" | "ot" | "adjustment";

export interface ClientPayrollSettings {
  user_id: string;
  ot_divisor: number;
  normal_ot_multiplier: number;
  holiday_ot_multiplier: number;
  prorate_mode: PayrollProrateMode;
  absence_deduction: boolean;
  rounding_rule: PayrollRoundingRule;
  sso_ceiling_override: number | null;
  pay_frequency: PayFrequency;
  pay_anchor_day: number;
  pay_cycle_len_days: number | null;
  /** Expected OT disbursements per month (0 = ad-hoc). Salary expectation derives from pay_frequency. */
  ot_batches_per_month: number;
  /** OT cut-off: days before salary period end that OT earning stops (0 = same as salary). */
  ot_cutoff_days: number | null;
  /** Default paid leave days per year applied when attendance import marks leave. */
  paid_leave_days_per_year: number | null;
  updated_at: string;
}
