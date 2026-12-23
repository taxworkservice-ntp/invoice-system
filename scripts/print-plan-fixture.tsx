/**
 * Full-plan print fixture (Classic V2). Renders the SAME plan the preview and
 * the server PDF use — `buildPrintSheetPlan` → `PrintDocumentSheet` — for one
 * case described by the query string.
 *
 * Used by:
 *   - scripts/print-plan-check.mjs (full-plan A4 conformance gate)
 *   - scripts/print-fixed-block-measure.mjs (geometry calibration, scratch)
 *
 * Query parameters:
 *   docType      invoice | quotation | credit_note | debit_note | billing_note | receipt | delivery_note
 *   lines        number of line items (invoice/quotation/credit/debit/delivery)
 *   summaryRows  number of summary rows (billing note / receipt)
 *   vat          0 | 1 (default 1)
 *   scale        default | small | large | xlarge | xxlarge | xxxlarge | pt:13 | pt:13.5 ...
 *   fullHeader   1 (classic_v2_full_page_header)
 *   hideEn       1
 *   compactSig   1
 *   signEveryPage 1
 *   columnRules  1
 *   compactDn    1
 *   tableLines   rows | none
 *   blankForm    1
 *   projectPo    1
 *   dnMode       hidden | full | fullNoTotals | blank | soGroups | legacySoHeader
 *   billingPaid  1
 *   receiptMode  cash | chequePartial | bankTransfer | billingNote
 *   dnRefCount   number of invoice delivery-note links without inline refs (default 0)
 *   copy         original | copy
 */
import React from "react";
import { createRoot } from "react-dom/client";
import "../src/index.css";
import { PrintDocumentSheet } from "../src/components/print/PrintDocumentSheet";
import { buildPrintSheetPlan } from "../src/lib/printSheets";
import { DN_SECTION_TAG } from "../src/lib/dnGroups";
import type { CopyType } from "../src/components/print/PrintDocument";
import type { HtmlPrintTemplate, PrintDocumentData } from "../src/lib/print";
import type {
  BillingNoteInvoice,
  ClientProfile,
  Customer,
  Document,
  DocumentLineItem,
  DocumentType,
  InvoiceDeliveryNote,
  ReceiptInvoice,
} from "../src/types";

const now = "2026-07-01T00:00:00.000Z";

const image = (label: string, color: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="90" viewBox="0 0 220 90">
      <rect width="220" height="90" rx="10" fill="${color}"/>
      <text x="110" y="55" font-family="Arial, sans-serif" font-size="28" font-weight="700" fill="white" text-anchor="middle">${label}</text>
    </svg>`,
  )}`;

const photo = (label: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480" viewBox="0 0 640 480">
      <rect width="640" height="480" fill="#eef2f7"/>
      <rect x="60" y="120" width="300" height="220" fill="#378ADD" opacity="0.8"/>
      <rect x="420" y="180" width="160" height="160" fill="#f59e0b" opacity="0.8"/>
      <text x="320" y="440" font-family="Arial" font-size="28" fill="#475467" text-anchor="middle">${label}</text>
    </svg>`,
  )}`;

const params = new URLSearchParams(window.location.search);
const param = (key: string, fallback = "") => params.get(key) ?? fallback;
const flag = (key: string) => param(key) === "1";
const num = (key: string, fallback: number) => {
  const raw = params.get(key);
  if (raw == null || raw === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
};

const docType = (param("docType", "invoice") as DocumentType);
const lineCount = num("lines", 4);
const summaryRows = num("summaryRows", 4);
const vat = param("vat", "1") !== "0";
const scale = param("scale", "default");
const fullHeader = flag("fullHeader");
const hideEn = flag("hideEn");
const compactSig = flag("compactSig");
const signEveryPage = flag("signEveryPage");
const columnRules = flag("columnRules");
const compactDn = flag("compactDn");
const tableLines = param("tableLines", "");
const blankForm = flag("blankForm") || param("dnMode") === "blank";
const projectPo = flag("projectPo");
const dnMode = param("dnMode", "hidden");
const billingPaid = flag("billingPaid");
const receiptMode = param("receiptMode", "cash");
const dnRefCount = num("dnRefCount", 0);
const simple = flag("simple");
const noNote = flag("noNote");
const longNote = flag("longNote");
const longTerms = flag("longTerms");
const copyType: CopyType = param("copy", "original") === "copy" ? "copy" : "original";

const LONG_NOTE =
  "Deliver during business hours only. Contact accounting before collection. " +
  "Goods remain company property until paid in full; keep the signed delivery receipt on file.\n" +
  "For returns or discrepancies, notify us within seven days with the delivery note number and photos " +
  "of the packaging and affected items so the warehouse team can trace the batch.\n" +
  "Installation and training are scheduled separately; confirm the site access window at least two " +
  "business days in advance and make sure a responsible representative is available to sign off.\n" +
  "Any additional work outside the agreed scope, including weekend or after-hours visits, will be " +
  "quoted separately and requires written approval before scheduling.";

const LONG_TERMS = [
  "Payment is due within the stated credit term from the issue date.",
  "Goods remain company property until payment has been received in full.",
  "Returns or claims must be notified within seven days with the delivery note.",
  "Installation and training are scheduled separately by the project coordinator.",
  "Late payment may suspend further deliveries until the balance is settled.",
  "Please keep this document with the delivery note and tax invoice for records.",
];

const customer: Customer = {
  id: "customer-layout-baseline",
  user_id: "user-layout-baseline",
  name: "Siam Retail Group Co., Ltd.",
  tax_id: "0105559998888",
  address: "88 Test Road, Khlong Toei, Bangkok 10110",
  contact_name: "Accounts Payable",
  phone: "02-555-0188",
  email: "ap@example.test",
  note: null,
  code: "CUST-001",
  is_active: true,
  is_favorite: false,
  avatar_initials: "SR",
  avatar_color: "#378ADD",
  avatar_hidden: false,
  credit_term_days: 30,
  created_at: now,
  updated_at: now,
};

const clientProfile: ClientProfile = {
  id: "profile-layout-baseline",
  user_id: "user-layout-baseline",
  company_name_th: "Layout Baseline Company Limited",
  company_name_en: "Layout Baseline Co., Ltd.",
  tax_id: "0105566778899",
  address: "123 Fixed Template Avenue, Bang Rak, Bangkok 10500",
  phone: "02-123-4567",
  contact_name: "Finance Team",
  logo_url: image("LOGO", "#1f6feb"),
  logo_size: "rectangle",
  vat_registered: vat,
  vat_rate: vat ? 7 : 0,
  default_wht_rate: "3",
  credit_term_days: 30,
  stock_deduct_trigger: "invoice",
  pdf_template: "classic_v2",
  classic_terms:
    "Payment is due within the stated credit term.\nPlease quote invoice number with payment.\nGoods remain company property until paid in full.",
  bank_name: "Baseline Bank",
  bank_account: "123-4-56789-0",
  sso_account_no: null,
  sso_branch_no: null,
  signature_url: image("SIGN", "#475467"),
  stamp_url: image("PAID", "#dc2626"),
  show_signature_on_wht: false,
  show_stamp_on_wht: false,
  show_logo: true,
  show_company_name: true,
  show_customer_avatars: false,
  dev_mode_enabled: false,
  dev_effective_date: null,
  year_era: "ce",
  classic_v2_full_page_header: fullHeader,
  classic_v2_hide_english_labels: hideEn,
  classic_v2_compact_signature: compactSig,
  classic_v2_sign_every_page: signEveryPage,
  classic_v2_column_rules_continuous: columnRules,
  classic_v2_compact_dn: compactDn,
  classic_v2_table_lines:
    tableLines === "rows" || tableLines === "none" ? tableLines : undefined,
  pdf_font_scale: scale,
  created_at: now,
  updated_at: now,
};

const baseDocument: Document = {
  id: "document-layout-baseline",
  user_id: "user-layout-baseline",
  deal_id: "deal-layout-baseline",
  customer_id: customer.id,
  doc_type: docType,
  doc_number: "INV-2026-07-001",
  status: "sent",
  issue_date: "2026-07-01",
  due_date: "2026-07-31",
  vat_registered: vat,
  vat_rate: vat ? 7 : 0,
  wht_rate: 3,
  discount_percent: 5,
  discount_amount: 475,
  subtotal: 9025,
  vat_amount: vat ? 631.75 : 0,
  total_amount: vat ? 9656.75 : 9025,
  wht_amount: 270.75,
  net_payable: vat ? 9386 : 8754.25,
  note: "Deliver during business hours only.\nContact accounting before collection.",
  customer_po_number: projectPo ? "PO-2026-0451" : null,
  dn_so_header: null,
  task_name: projectPo
    ? "งานติดตั้งระบบไฟส่องสว่างและปรับปรุงห้องผลิต อาคาร 2 ชั้น 3 (เฟส 2)"
    : null,
  payment_method: "bank_transfer",
  bank_account_id: null,
  payment_detail: null,
  dn_appendix: false,
  wht_certificate_no: "WHT-2026-001",
  paid_at: null,
  amount_received: null,
  backdated_at: null,
  backdated_by_user_id: null,
  backdated_reason: null,
  voided_at: null,
  voided_reason: null,
  copied_from_id: null,
  converted_from_id: null,
  hide_amounts_on_print: false,
  is_blank_form: blankForm,
  show_full_totals: false,
  show_dn_variance: false,
  print_font_scale: null,
  print_title_variant: null,
  created_at: now,
  updated_at: now,
};

function makeLine(
  n: number,
  overrides: Partial<DocumentLineItem> = {},
): DocumentLineItem {
  if (simple) {
    return {
      id: `line-${n}`,
      document_id: baseDocument.id,
      user_id: baseDocument.user_id,
      item_id: `item-${n}`,
      item_name: `Item ${n}`,
      line_note: null,
      item_sku: `SKU-${String(n).padStart(3, "0")}`,
      item_type: "product",
      unit: "ชิ้น",
      unit_price: 100 + n,
      quantity: 1,
      base_quantity: 1,
      discount_percent: 0,
      discount_amount: 0,
      qty_carton: null,
      carton_unit: null,
      source_document_id: null,
      source_line_item_id: null,
      source_delivered_qty: null,
      source_unit_price: null,
      image_url: null,
      line_total: 100 + n,
      hide_amounts_on_print: false,
      sort_order: n,
      created_at: now,
      ...overrides,
    };
  }
  const longName = n % 3 === 0;
  const withNote = n % 2 === 0;
  const withDiscount = n % 4 === 0;
  const price = 100 + n;
  const qty = 1 + (n % 3);
  return {
    id: `line-${n}`,
    document_id: baseDocument.id,
    user_id: baseDocument.user_id,
    item_id: `item-${n}`,
    item_name: longName
      ? `Industrial packaging solution with extended specification line item number ${n} for warehouse operations`
      : `Item ${n} — standard service`,
    line_note: withNote
      ? `Note for item ${n}\nSecond note line with handling instructions`
      : null,
    item_sku: `SKU-${String(n).padStart(3, "0")}`,
    item_type: "product",
    unit: "ชิ้น",
    unit_price: price,
    quantity: qty,
    base_quantity: qty,
    discount_percent: withDiscount ? 5 : 0,
    discount_amount: withDiscount ? Math.round(price * qty * 5) / 100 : 0,
    qty_carton: null,
    carton_unit: null,
    source_document_id: null,
    source_line_item_id: null,
    source_delivered_qty: null,
    source_unit_price: null,
    image_url: null,
    line_total: Math.round(price * qty * (withDiscount ? 0.95 : 1) * 100) / 100,
    hide_amounts_on_print: false,
    sort_order: n,
    created_at: now,
    ...overrides,
  };
}

function makeLines(count: number, opts: { photos?: boolean } = {}): DocumentLineItem[] {
  return Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    return makeLine(n, {
      image_url: opts.photos && n === 1 ? photo("ตัวอย่างงานติดตั้ง") : null,
    });
  });
}

function makeDeliveryLines(count: number, mode: string): DocumentLineItem[] {
  const lines: DocumentLineItem[] = [];
  if (mode === "soGroups" || mode === "legacySoHeader") {
    const groupCount = 2;
    const perGroup = Math.max(1, Math.ceil(count / groupCount));
    let n = 0;
    for (let g = 0; g < groupCount && n < count; g += 1) {
      lines.push(
        makeLine(900 + g, {
          id: `dn-marker-${g + 1}`,
          item_name:
            g === 0
              ? "SO7944758301/Z033248905 Part no.25120021 (เห็ด)"
              : "SO7948302/Z033248906 Part no.25120022 (เห็ด)",
          line_note: DN_SECTION_TAG,
          unit_price: 0,
          quantity: 0,
          base_quantity: null,
          discount_percent: 0,
          discount_amount: 0,
          line_total: 0,
          sort_order: n,
        }),
      );
      for (let j = 0; j < perGroup && n < count; j += 1) {
        n += 1;
        lines.push(
          makeLine(n, {
            id: `del-line-${n}`,
            item_name:
              n % 2 === 1
                ? "เคลือบด้าน / เคลือบเงา (Lamination)"
                : `เจาะรู + ติดตาไก่ (${n})`,
            line_note:
              n % 2 === 1
                ? "สี / ฟอยล์: ฟอยล์ทองด้าน\nขนาดใบพิมพ์ 33 x 44 มม.\nวัสดุ: อาร์ตการ์ด 260g"
                : "สี / ฟอยล์: ฟอยล์เงินด้าน\nขนาด 44 x 33 มม.",
            unit_price: 4 + (n % 3),
            quantity: 1,
            base_quantity: 1,
            discount_percent: 0,
            discount_amount: 0,
            line_total: 4 + (n % 3),
            sort_order: n,
          }),
        );
      }
    }
    return lines;
  }
  for (let i = 0; i < count; i += 1) {
    const n = i + 1;
    lines.push(
      makeLine(n, {
        id: `del-line-${n}`,
        item_name:
          n % 2 === 1
            ? "เคลือบด้าน / เคลือบเงา (Lamination)"
            : `เจาะรู + ติดตาไก่ (${n})`,
        line_note:
          n % 2 === 1
            ? "สี / ฟอยล์: ฟอยล์ทองด้าน\nขนาดใบพิมพ์ 33 x 44 มม.\nวัสดุ: อาร์ตการ์ด 260g"
            : "สี / ฟอยล์: ฟอยล์เงินด้าน\nขนาด 44 x 33 มม.",
        unit_price: 4 + (n % 3),
        quantity: 1,
        base_quantity: 1,
        discount_percent: 0,
        discount_amount: 0,
        line_total: 4 + (n % 3),
        sort_order: n,
      }),
    );
  }
  return lines;
}

function makeBillingInvoices(count: number): BillingNoteInvoice[] {
  return Array.from({ length: count }, (_, i) => {
    const subtotal = 1000 + i;
    const vatAmount = vat ? Math.round(subtotal * 0.07 * 100) / 100 : 0;
    return {
      id: `bn-link-${i + 1}`,
      billing_note_id: "doc-billing",
      invoice_id: `inv-${i + 1}`,
      user_id: "user-layout-baseline",
      invoice_number: `INV-2026-07-${String(i + 1).padStart(3, "0")}`,
      issue_date: "2026-07-01",
      subtotal,
      vat_amount: vatAmount,
      total_amount: subtotal + vatAmount,
      released_at: null,
      created_at: now,
    };
  });
}

function makeReceiptInvoices(count: number): ReceiptInvoice[] {
  return Array.from({ length: count }, (_, i) => {
    const subtotal = 1000 + i;
    const vatAmount = vat ? Math.round(subtotal * 0.07 * 100) / 100 : 0;
    return {
      id: `ri-link-${i + 1}`,
      receipt_id: "doc-receipt",
      invoice_id: `inv-${i + 1}`,
      source_billing_note_id: null,
      user_id: "user-layout-baseline",
      invoice_number: `INV-2026-07-${String(i + 1).padStart(3, "0")}`,
      issue_date: "2026-07-01",
      subtotal,
      vat_amount: vatAmount,
      total_amount: subtotal + vatAmount,
      paid_amount: subtotal + vatAmount,
      created_at: now,
    };
  });
}

const invoiceDeliveryNotes: InvoiceDeliveryNote[] = Array.from(
  { length: dnRefCount },
  (_, i) => ({
    id: `invoice-delivery-note-${i + 1}`,
    invoice_id: "document-layout-baseline",
    delivery_note_id: `delivery-note-${i + 1}`,
    user_id: "user-layout-baseline",
    delivery_note_number: `DN-2026-07-${String(i + 1).padStart(3, "0")}`,
    issue_date: `2026-06-${String(20 + (i % 8)).padStart(2, "0")}`,
    so_header: null,
    subtotal: 2200,
    vat_amount: vat ? 154 : 0,
    total_amount: vat ? 2354 : 2200,
    released_at: null,
    created_at: now,
  }),
);

let doc: Document = { ...baseDocument };
let lineItems: DocumentLineItem[] = [];
let billingNoteInvoices: BillingNoteInvoice[] = [];
let receiptInvoices: ReceiptInvoice[] = [];
let referenceDoc: Document | undefined;
let receiptOutstanding: number | undefined;
let receiptCumulativePaid: number | undefined;
let receiptPaidViaBillingNote = false;

if (docType === "invoice") {
  lineItems = makeLines(lineCount);
  doc = {
    ...doc,
    id: "doc-invoice",
    doc_number: "INV-2026-07-001",
  };
  if (dnRefCount > 0) {
    // Links exist but the line items carry no source refs (the state that
    // triggers the separate DN reference table).
    lineItems = makeLines(lineCount).map((line) => ({
      ...line,
      source_document_id: null,
      source_line_item_id: null,
    }));
  }
} else if (docType === "quotation") {
  lineItems = makeLines(lineCount, { photos: lineCount <= 6 });
  doc = {
    ...doc,
    id: "doc-quotation",
    doc_type: "quotation",
    doc_number: "QT-2026-07-001",
    due_date: null,
    wht_rate: 0,
    wht_amount: 0,
    discount_percent: 0,
    discount_amount: 0,
    subtotal: 83000,
    vat_amount: vat ? 5810 : 0,
    total_amount: vat ? 88810 : 83000,
    net_payable: vat ? 88810 : 83000,
    note: null,
    payment_method: null,
  };
} else if (docType === "credit_note" || docType === "debit_note") {
  lineItems = makeLines(lineCount);
  referenceDoc = {
    ...baseDocument,
    id: "doc-original-invoice",
    doc_type: "invoice",
    doc_number: "INV-2026-06-001",
    subtotal: 10000,
    vat_amount: vat ? 700 : 0,
    total_amount: vat ? 10700 : 10000,
    net_payable: vat ? 10700 : 10000,
  };
  doc = {
    ...doc,
    id: docType === "credit_note" ? "doc-credit" : "doc-debit",
    doc_type: docType,
    doc_number: docType === "credit_note" ? "CN-2026-07-001" : "DB-2026-07-001",
    wht_rate: 0,
    wht_amount: 0,
    discount_percent: 0,
    discount_amount: 0,
    subtotal: 500,
    vat_amount: vat ? 35 : 0,
    total_amount: vat ? 535 : 500,
    net_payable: vat ? 535 : 500,
  };
} else if (docType === "billing_note") {
  billingNoteInvoices = makeBillingInvoices(summaryRows);
  const subtotal = billingNoteInvoices.reduce((s, inv) => s + inv.subtotal, 0);
  const vatAmount = billingNoteInvoices.reduce((s, inv) => s + inv.vat_amount, 0);
  const total = subtotal + vatAmount;
  doc = {
    ...doc,
    id: "doc-billing",
    doc_type: "billing_note",
    doc_number: "BN-2026-07-001",
    status: billingPaid ? "paid" : "sent",
    vat_registered: vat,
    vat_rate: vat ? 7 : 0,
    wht_rate: 0,
    wht_amount: 0,
    discount_percent: 0,
    discount_amount: 0,
    subtotal,
    vat_amount: vatAmount,
    total_amount: total,
    net_payable: total,
    note: null,
  };
} else if (docType === "receipt") {
  receiptInvoices = makeReceiptInvoices(summaryRows);
  const subtotal = receiptInvoices.reduce((s, inv) => s + inv.subtotal, 0);
  const vatAmount = receiptInvoices.reduce((s, inv) => s + inv.vat_amount, 0);
  const total = subtotal + vatAmount;
  const isCheque = receiptMode === "chequePartial" || receiptMode === "cheque";
  const partial = receiptMode === "chequePartial";
  receiptOutstanding = partial ? Math.round(total * 0.4 * 100) / 100 : 0;
  receiptCumulativePaid = partial ? Math.round(total * 0.6 * 100) / 100 : total;
  receiptPaidViaBillingNote = receiptMode === "billingNote";
  doc = {
    ...doc,
    id: "doc-receipt",
    doc_type: "receipt",
    doc_number: "RC-2026-07-001",
    status: partial ? "sent" : "paid",
    vat_registered: vat,
    vat_rate: vat ? 7 : 0,
    wht_rate: 0,
    wht_amount: 0,
    discount_percent: 0,
    discount_amount: 0,
    subtotal,
    vat_amount: vatAmount,
    total_amount: total,
    net_payable: total,
    amount_received: partial ? Math.round(total * 0.6 * 100) / 100 : total,
    payment_method: isCheque
      ? "cheque"
      : receiptMode === "bankTransfer"
        ? "bank_transfer"
        : "cash",
    payment_detail: isCheque
      ? {
          cheque_no: "0098765",
          cheque_bank: "ธ.กรุงไทย",
          cheque_date: "2026-07-01",
        }
      : null,
    paid_at: partial ? null : now,
    note: null,
  };
} else if (docType === "delivery_note") {
  lineItems = makeDeliveryLines(lineCount, dnMode);
  const hideAmounts = dnMode === "hidden" || dnMode === "soGroups" || dnMode === "legacySoHeader";
  doc = {
    ...doc,
    id: "doc-delivery",
    doc_type: "delivery_note",
    doc_number: "DN-2026-07-107",
    due_date: null,
    vat_registered: false,
    vat_rate: 0,
    wht_rate: 0,
    wht_amount: 0,
    discount_percent: 0,
    discount_amount: 0,
    vat_amount: 0,
    subtotal: 100,
    total_amount: 100,
    net_payable: 100,
    hide_amounts_on_print: hideAmounts,
    show_full_totals: dnMode === "full",
    dn_so_header: dnMode === "legacySoHeader" ? "SO-LEGACY-001" : null,
    task_name: projectPo
      ? "กล่อง Amazon cafe"
      : dnMode === "soGroups" || dnMode === "legacySoHeader"
        ? "กล่อง Amazon cafe"
        : null,
    customer_po_number: projectPo ? "PO-2026-0451" : null,
    note: null,
    payment_method: null,
    wht_certificate_no: null,
  };
}

if (noNote) {
  doc = { ...doc, note: null };
}
if (longNote) {
  doc = { ...doc, note: LONG_NOTE };
}
if (longTerms) {
  clientProfile.classic_terms = LONG_TERMS.join("\n");
}
// Optional per-section font scales (mirrors the settings UI slots).
const sectionEntries: Record<string, string | null> = {
  header: params.get("secHeader"),
  header_company: params.get("secCompany"),
  header_title: params.get("secTitle"),
  header_info: params.get("secInfo"),
  items: params.get("secItems"),
  num: params.get("secNum"),
  thead: params.get("secThead"),
  totals: params.get("secTotals"),
  totals_net: params.get("secNet"),
  payment: params.get("secPayment"),
  terms: params.get("secTerms"),
  footer: params.get("secFooter"),
  en: params.get("secEn"),
};
const sectionScales: Record<string, string> = {};
for (const [key, value] of Object.entries(sectionEntries)) {
  if (value && value !== "inherit") sectionScales[key] = value;
}
if (Object.keys(sectionScales).length > 0) {
  clientProfile.pdf_section_font_scales = sectionScales;
}

const data: PrintDocumentData = {
  document: doc,
  lineItems,
  billingNoteInvoices,
  receiptInvoices,
  invoiceDeliveryNotes,
  clientProfile,
  customer,
  referenceDoc,
  template: "classic_v2" as HtmlPrintTemplate,
  lineDiscountTotal: 0,
  grossSubtotal: doc.subtotal,
  lineDeliveryNoteMap: {},
  showInlineDeliveryNotes: dnRefCount === 0 && docType === "invoice" ? true : false,
  isDeliveryNoteSummaryInvoice: false,
  invoiceNumberMap: {},
  receiptOutstanding,
  receiptCumulativePaid,
  receiptPaidViaBillingNote,
};

const entries = buildPrintSheetPlan(data, {
  copyTypes: [copyType],
  interleave: true,
  blankForm,
});

// Exposed for checks / measurements.
(window as unknown as { __printPlanFixture?: unknown }).__printPlanFixture = {
  spec: {
    docType,
    lineCount,
    summaryRows,
    vat,
    scale,
    fullHeader,
    hideEn,
    compactSig,
    signEveryPage,
    columnRules,
    compactDn,
    tableLines,
    blankForm,
    projectPo,
    dnMode,
    billingPaid,
    receiptMode,
    dnRefCount,
    simple,
    longNote,
    longTerms,
    sectionScales,
  },
  data,
  entries: entries.map((entry) => ({
    key: entry.key,
    copyType: entry.copyType,
    pageIndex: entry.pageIndex,
    totalPages: entry.totalPages,
    batchIndex: entry.batchIndex,
    kind: entry.batch.kind,
    mode: entry.batch.batch.mode,
    itemCount: entry.batch.batch.items.length,
  })),
};

document.documentElement.classList.add("print-export-document");
document.body.classList.add("print-export-document");
document.documentElement.dataset.accentMode = "element";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <div className="print-export-stack" data-print-export="true">
      {entries.map((entry) => (
        <div className="print-export-page" key={entry.key}>
          <PrintDocumentSheet data={data} entry={entry} />
        </div>
      ))}
    </div>
  </React.StrictMode>,
);
