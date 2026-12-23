import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  buildDnSectionPlan,
  buildDnSoHeaderPlan,
  DN_SECTION_TAG,
  filterDnRenderLines,
} from "../../src/lib/dnGroups";
import { documentTypeLabel, printTitle } from "../../src/lib/docLabels";
import { paymentMethodText } from "../../src/lib/format";
import { getPrintBatches } from "../../src/lib/printBatches";
import { buildPrintSheetPlan } from "../../src/lib/printSheets";
import { PrintDocumentSheet } from "../../src/components/print/PrintDocumentSheet";
import type { HtmlPrintTemplate, PrintDocumentData } from "../../src/lib/print";
import type {
  BillingNoteInvoice,
  ClientProfile,
  Customer,
  Document,
  DocumentLineItem,
  DocumentType,
  ReceiptInvoice,
} from "../../src/types";

const now = "2026-09-13T00:00:00.000Z";

const customer: Customer = {
  id: "customer-1",
  user_id: "user-1",
  name: "Siam Retail Group Co., Ltd.",
  tax_id: "0105559998888",
  address: "88 Test Road, Bangkok 10110",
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

function makeProfile(overrides: Partial<ClientProfile> = {}): ClientProfile {
  return {
    id: "profile-1",
    user_id: "user-1",
    company_name_th: "Test Company Limited",
    company_name_en: "Test Company Co., Ltd.",
    tax_id: "0105566778899",
    address: "123 Test Avenue, Bangkok 10500",
    phone: "02-123-4567",
    contact_name: "Finance Team",
    logo_url: null,
    logo_size: null,
    vat_registered: true,
    vat_rate: 7,
    default_wht_rate: "3",
    credit_term_days: 30,
    stock_deduct_trigger: "invoice",
    pdf_template: "classic_v2",
    classic_terms: "ชำระภายใน 30 วัน",
    bank_name: "Test Bank",
    bank_account: "123-4-56789-0",
    sso_account_no: null,
    sso_branch_no: null,
    signature_url: null,
    stamp_url: null,
    show_signature_on_wht: false,
    show_stamp_on_wht: false,
    show_logo: false,
    show_company_name: true,
    show_customer_avatars: false,
    dev_mode_enabled: false,
    dev_effective_date: null,
    year_era: "be",
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

function makeDocument(overrides: Partial<Document> = {}): Document {
  return {
    id: "doc-1",
    user_id: "user-1",
    deal_id: null,
    customer_id: customer.id,
    doc_type: "invoice",
    doc_number: "INV-2026-09-001",
    status: "sent",
    issue_date: "2026-09-13",
    due_date: "2026-10-13",
    vat_registered: true,
    vat_rate: 7,
    wht_rate: 0,
    discount_percent: 0,
    discount_amount: 0,
    subtotal: 1000,
    vat_amount: 70,
    total_amount: 1070,
    wht_amount: 0,
    net_payable: 1070,
    note: null,
    customer_po_number: null,
    dn_so_header: null,
    task_name: null,
    payment_method: "bank_transfer",
    bank_account_id: null,
    payment_detail: null,
    dn_appendix: false,
    wht_certificate_no: null,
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
    is_blank_form: false,
    show_full_totals: false,
    show_dn_variance: false,
    print_font_scale: null,
    print_title_variant: null,
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

function makeData(
  overrides: {
    document?: Partial<Document>;
    template?: HtmlPrintTemplate;
    profile?: Partial<ClientProfile>;
    lineItems?: DocumentLineItem[];
    billingNoteInvoices?: BillingNoteInvoice[];
    receiptInvoices?: ReceiptInvoice[];
    referenceDoc?: Document;
    lineDeliveryNoteMap?: PrintDocumentData["lineDeliveryNoteMap"];
    receiptOutstanding?: number;
    receiptCumulativePaid?: number;
    receiptPaidViaBillingNote?: boolean;
  } = {},
): PrintDocumentData {
  const template = overrides.template ?? "classic_v2";
  const document = makeDocument(overrides.document);
  const clientProfile = makeProfile({
    pdf_template: template,
    ...overrides.profile,
  });
  return {
    document,
    lineItems: overrides.lineItems ?? [],
    billingNoteInvoices: overrides.billingNoteInvoices ?? [],
    receiptInvoices: overrides.receiptInvoices ?? [],
    invoiceDeliveryNotes: [],
    clientProfile,
    customer,
    referenceDoc: overrides.referenceDoc,
    template,
    lineDiscountTotal: 0,
    grossSubtotal: document.subtotal,
    lineDeliveryNoteMap: overrides.lineDeliveryNoteMap ?? {},
    showInlineDeliveryNotes: false,
    isDeliveryNoteSummaryInvoice: false,
    invoiceNumberMap: {},
    receiptOutstanding: overrides.receiptOutstanding,
    receiptCumulativePaid: overrides.receiptCumulativePaid,
    receiptPaidViaBillingNote: overrides.receiptPaidViaBillingNote,
  };
}

function line(
  overrides: Partial<DocumentLineItem> & { id: string },
): DocumentLineItem {
  return {
    document_id: "doc-1",
    user_id: "user-1",
    item_id: null,
    item_name: "งานเคลือบ",
    line_note: null,
    item_sku: null,
    item_type: "service",
    unit: "ชิ้น",
    unit_price: 100,
    quantity: 1,
    base_quantity: null,
    discount_percent: 0,
    discount_amount: 0,
    qty_carton: null,
    carton_unit: null,
    source_document_id: null,
    source_line_item_id: null,
    source_delivered_qty: null,
    source_unit_price: null,
    image_url: null,
    line_total: 100,
    hide_amounts_on_print: false,
    sort_order: 0,
    created_at: now,
    ...overrides,
  };
}

function sectionMarker(id: string, header: string): DocumentLineItem {
  return line({
    id,
    item_name: header,
    line_note: DN_SECTION_TAG,
    unit_price: 0,
    quantity: 0,
    line_total: 0,
  });
}

function renderPlan(data: PrintDocumentData) {
  const plan = buildPrintSheetPlan(data, { copyTypes: ["original"] });
  return plan.map((entry) => ({
    entry,
    html: renderToStaticMarkup(
      React.createElement(PrintDocumentSheet, { data, entry }),
    ),
  }));
}

function renderFirst(data: PrintDocumentData): string {
  return renderPlan(data)[0]?.html ?? "";
}

function pageNumberMatches(html: string): string[] {
  return html.match(/หน้า(?:\s|&nbsp;|\u00a0)*\d+\s*\/\s*\d+/g) ?? [];
}

/* ============================================================
 * B4 — Debit note printed title
 * ============================================================ */

describe("B4 — debit note printed title", () => {
  const ALL_TYPES: DocumentType[] = [
    "quotation",
    "invoice",
    "billing_note",
    "receipt",
    "delivery_note",
    "credit_note",
    "debit_note",
  ];

  it("labels every DocumentType (debit_note included)", () => {
    expect(documentTypeLabel("debit_note", true)).toEqual({
      thai: "ใบเพิ่มหนี้",
      en: "Debit Note",
    });
    expect(documentTypeLabel("debit_note", false)).toEqual({
      thai: "ใบเพิ่มหนี้",
      en: "Debit Note",
    });

    const expected: Record<DocumentType, { thai: string; en: string }> = {
      quotation: { thai: "ใบเสนอราคา", en: "Quotation" },
      invoice: { thai: "ใบกำกับภาษี", en: "Tax Invoice" },
      billing_note: { thai: "ใบวางบิล", en: "Billing Note" },
      receipt: { thai: "ใบเสร็จรับเงิน", en: "Receipt" },
      delivery_note: { thai: "ใบส่งของ", en: "Delivery Note" },
      credit_note: { thai: "ใบลดหนี้", en: "Credit Note" },
      debit_note: { thai: "ใบเพิ่มหนี้", en: "Debit Note" },
    };
    for (const type of ALL_TYPES) {
      expect(documentTypeLabel(type, true)).toMatchObject(expected[type]);
      expect(documentTypeLabel(type, false)).not.toEqual({ thai: type, en: type });
    }
    expect(documentTypeLabel("invoice", false)).toMatchObject({
      thai: "ใบแจ้งหนี้",
      en: "Invoice",
    });
  });

  it("prints the debit note title in Classic V2, Modern and continuation headers", () => {
    for (const template of ["classic_v2", "modern"] as const) {
      const doc = makeDocument({
        id: "doc-debit",
        doc_type: "debit_note",
        doc_number: "DB-2026-001",
        vat_registered: false,
        vat_rate: 0,
        subtotal: 1000,
        vat_amount: 0,
        total_amount: 1000,
        net_payable: 1000,
      });
      const lines = Array.from({ length: 40 }, (_, i) =>
        line({ id: `db-l-${i + 1}`, item_name: `รายการ ${i + 1}` }),
      );
      const data = makeData({
        template,
        document: doc,
        lineItems: lines,
        referenceDoc: makeDocument({ doc_type: "invoice" }),
      });
      const pages = renderPlan(data);
      expect(pages.length).toBeGreaterThan(1);
      const merged = pages.map((page) => page.html).join("\n");
      expect(merged).toContain("ใบเพิ่มหนี้");
      expect(merged).toContain("DEBIT NOTE");
      expect(merged).not.toContain("debit_note");
      expect(merged).not.toContain("DEBIT_NOTE");
      // Continuation page carries the Thai label + doc number in the header.
      expect(pages[1].html).toContain("ใบเพิ่มหนี้");
      expect(pages[1].html).toContain("DB-2026-001");
      expect(pages[1].html).not.toContain("debit_note");
    }
    expect(printTitle({ doc_type: "debit_note", vat_registered: true })).toEqual({
      thai: "ใบเพิ่มหนี้",
      en: "Debit Note",
    });
  });
});

/* ============================================================
 * B6 — Non-VAT billing note invoice list + pagination
 * ============================================================ */

function makeBillingInvoices(
  count: number,
  vat: boolean,
): BillingNoteInvoice[] {
  return Array.from({ length: count }, (_, i) => {
    const subtotal = 1000 + i;
    const vatAmount = vat ? Math.round(subtotal * 0.07 * 100) / 100 : 0;
    return {
      id: `bn-link-${i + 1}`,
      billing_note_id: "doc-billing",
      invoice_id: `inv-${i + 1}`,
      user_id: "user-1",
      invoice_number: `INV-2026-09-${String(i + 1).padStart(3, "0")}`,
      issue_date: "2026-09-01",
      subtotal,
      vat_amount: vatAmount,
      total_amount: subtotal + vatAmount,
      released_at: null,
      created_at: now,
    };
  });
}

function makeBillingData(
  count: number,
  vat: boolean,
  template: HtmlPrintTemplate = "classic_v2",
  profile: Partial<ClientProfile> = {},
): PrintDocumentData {
  const invoices = makeBillingInvoices(count, vat);
  const subtotal = invoices.reduce((sum, inv) => sum + inv.subtotal, 0);
  const vatAmount = invoices.reduce((sum, inv) => sum + inv.vat_amount, 0);
  const total = subtotal + vatAmount;
  return makeData({
    template,
    document: {
      id: "doc-billing",
      doc_type: "billing_note",
      doc_number: "BN-2026-001",
      vat_registered: vat,
      vat_rate: vat ? 7 : 0,
      subtotal,
      vat_amount: vatAmount,
      total_amount: total,
      net_payable: total,
    },
    billingNoteInvoices: invoices,
    lineItems: [],
    profile: { vat_registered: vat, classic_terms: null, ...profile },
  });
}

describe("B6 — non-VAT billing note renders its invoice list", () => {
  it("Classic V2 renders invoice rows and totals without the VAT column", () => {
    const data = makeBillingData(2, false);
    const batches = getPrintBatches(data, false);
    expect(batches).toHaveLength(1);
    expect(batches[0].kind).toBe("billing_invoices");
    if (batches[0].kind !== "billing_invoices") return;
    expect(batches[0].batch.items).toHaveLength(2);

    const html = renderFirst(data);
    expect(html).toContain("รายการใบแจ้งหนี้");
    expect(html).toContain("INV-2026-09-001");
    expect(html).toContain("INV-2026-09-002");
    expect(html).toContain("1,000.00");
    expect(html).toContain("1,001.00");
    expect(html).not.toContain("รายการสินค้าและบริการ");
    expect(html).not.toContain("ภาษีมูลค่าเพิ่ม");
    // No VAT header cell in the invoice-list table; SUBTOTAL/AMOUNT stay.
    expect(html).toContain("มูลค่า");
    expect(html).toContain("รวม");
  });

  it("Modern renders invoice rows without VAT for a non-VAT billing note", () => {
    const data = makeBillingData(2, false, "modern");
    const batches = getPrintBatches(data, false);
    expect(batches).toHaveLength(1);
    expect(batches[0].kind).toBe("billing_invoices");

    const html = renderFirst(data);
    expect(html).toContain("รายการใบแจ้งหนี้");
    expect(html).toContain("INV-2026-09-001");
    expect(html).toContain("INV-2026-09-002");
    expect(html).not.toContain("รายการสินค้าและบริการ");
    expect(html).not.toContain("ภาษีมูลค่าเพิ่ม");
  });

  it("keeps the VAT column for a VAT billing note in both templates", () => {
    for (const template of ["classic_v2", "modern"] as const) {
      const html = renderFirst(makeBillingData(2, true, template));
      expect(html).toContain("รายการใบแจ้งหนี้");
      expect(html).toContain("INV-2026-09-001");
      expect(html).toContain("ภาษีมูลค่าเพิ่ม");
      expect(html).toContain("70.00");
    }
  });

  it("paginates non-VAT billing-note summary rows on both templates", () => {
    for (const template of ["classic_v2", "modern"] as const) {
      for (const vat of [false, true]) {
        const count = 60;
        const data = makeBillingData(count, vat, template);
        const batches = getPrintBatches(data, false);
        expect(batches.length).toBeGreaterThan(1);
        expect(batches.every((batch) => batch.kind === "billing_invoices")).toBe(true);
        const allItems = batches.flatMap((batch) => batch.batch.items);
        expect(allItems).toHaveLength(count);
        expect(allItems.map((inv) => inv.id)).toEqual(
          makeBillingInvoices(count, vat).map((inv) => inv.id),
        );

        const pages = renderPlan(data);
        expect(pages).toHaveLength(batches.length);
        const merged = pages.map((page) => page.html).join("\n");
        for (const inv of makeBillingInvoices(count, vat)) {
          expect(merged).toContain(inv.invoice_number);
        }
        expect(merged).not.toContain("รายการสินค้าและบริการ");
      }
    }
  });
});

/* ============================================================
 * S2 — dn_so_header + section markers
 * ============================================================ */

function makeDnSingleHeaderData(lineCount = 40): PrintDocumentData {
  const lines: DocumentLineItem[] = [];
  lines.push(sectionMarker("dn-marker-1", "SECTION-A"));
  for (let i = 0; i < lineCount; i += 1) {
    if (i === Math.floor(lineCount / 2)) {
      lines.push(sectionMarker("dn-marker-2", "SECTION-B"));
    }
    lines.push(
      line({
        id: `dn-line-${i + 1}`,
        item_name: `งานส่งมอบ ${i + 1}`,
        source_document_id: "qt-1",
        source_line_item_id: `qt-line-${i + 1}`,
        line_total: 100,
      }),
    );
  }
  const map: PrintDocumentData["lineDeliveryNoteMap"] = {};
  for (let i = 1; i <= lineCount; i += 1) {
    map[`dn-line-${i}`] = {
      number: "QT-2026-001",
      issue_date: "2026-09-01",
      kind: "quotation",
    };
  }
  return makeData({
    document: {
      id: "doc-dn",
      doc_type: "delivery_note",
      doc_number: "DN-2026-09-107",
      vat_registered: false,
      vat_rate: 0,
      vat_amount: 0,
      subtotal: lineCount * 100,
      total_amount: lineCount * 100,
      net_payable: lineCount * 100,
      dn_so_header: "SO-LEGACY-001",
      hide_amounts_on_print: true,
      show_full_totals: false,
    },
    lineItems: lines,
    lineDeliveryNoteMap: map,
    profile: { classic_terms: null },
  });
}

describe("S2 — legacy dn_so_header wins over section markers", () => {
  it("builds the single-header plan from render-filtered lines", () => {
    const data = makeDnSingleHeaderData(4);
    const renderLines = filterDnRenderLines(data.lineItems);
    const plan = buildDnSoHeaderPlan(renderLines, "SO-LEGACY-001");
    expect(renderLines).toHaveLength(4);
    expect(plan.map((p) => p.number)).toEqual(["1.1", "1.2", "1.3", "1.4"]);
    expect(plan.filter((p) => p.header !== null)).toHaveLength(1);
    expect(plan[0].header).toMatchObject({ g: 1, number: "", soHeader: "SO-LEGACY-001" });

    // Without the render filter, markers would consume slots and attach the
    // header to a row that never renders (the bug this guards).
    const oldPlan = buildDnSoHeaderPlan(data.lineItems, "SO-LEGACY-001");
    expect(oldPlan).toHaveLength(6);
    expect(oldPlan[0].item.id).toBe("dn-marker-1");
    expect(oldPlan[0].header).toMatchObject({ soHeader: "SO-LEGACY-001" });
    // Section-marker plan would create two 2-item groups instead.
    const sectionPlan = buildDnSectionPlan(data.lineItems, {});
    expect(sectionPlan.map((p) => p.number)).toEqual(["1.1", "1.2", "2.1", "2.2"]);
  });

  it("paginates only real lines and renders continuous 1.x numbering across pages", () => {
    const lineCount = 40;
    const data = makeDnSingleHeaderData(lineCount);
    const batches = getPrintBatches(data, false);
    expect(batches.length).toBeGreaterThan(1);
    expect(batches.every((batch) => batch.kind === "line_items")).toBe(true);
    const flatIds = batches.flatMap((batch) =>
      batch.kind === "line_items" ? batch.batch.items.map((item) => item.id) : [],
    );
    expect(flatIds).toEqual(
      Array.from({ length: lineCount }, (_, i) => `dn-line-${i + 1}`),
    );
    expect(flatIds.some((id) => id.startsWith("dn-marker"))).toBe(false);

    const pages = renderPlan(data);
    expect(pages).toHaveLength(batches.length);
    const merged = pages.map((page) => page.html).join("\n");
    const childNumbers = Array.from(
      merged.matchAll(/print-classic-dn-child-no">([^<]+)<\/span>/g),
    ).map((match) => match[1].trim());
    expect(childNumbers).toEqual(
      Array.from({ length: lineCount }, (_, i) => `1.${i + 1}`),
    );
    expect(merged.match(/print-classic-dn-group-row/g) ?? []).toHaveLength(1);
    expect(merged).toContain("SO-LEGACY-001");
    expect(merged).not.toContain("SECTION-A");
    expect(merged).not.toContain("SECTION-B");
    expect(merged).not.toContain("QT-2026-001");
    expect(pages[0].html).toContain("SO-LEGACY-001");
    expect(pages[1].html).not.toContain("SO-LEGACY-001");
    expect(pages[pages.length - 1].html).toContain(`งานส่งมอบ ${lineCount}`);
  });
});

/* ============================================================
 * S5 — single page number per page
 * ============================================================ */

function makeManyInvoiceData(
  profile: Partial<ClientProfile> = {},
  lineCount = 40,
): PrintDocumentData {
  return makeData({
    document: { id: "doc-many", doc_number: "INV-2026-09-100" },
    lineItems: Array.from({ length: lineCount }, (_, i) =>
      line({ id: `many-${i + 1}`, item_name: `รายการ ${i + 1}` }),
    ),
    profile: { classic_terms: null, ...profile },
  });
}

describe("S5 — only one page number per Classic V2 page", () => {
  it("dedupes continuation header + absolute page number", () => {
    const data = makeManyInvoiceData();
    const pages = renderPlan(data);
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      expect(pageNumberMatches(page.html)).toHaveLength(1);
      expect(page.html).toContain(
        `หน้า ${page.entry.pageIndex}/${page.entry.totalPages}`,
      );
      expect(page.html).toContain("print-classic-page-no");
    }
    // Continuation page still has the compact continuation header, without
    // its own page number.
    const continuation = pages[1].html;
    expect(continuation).toContain("print-continuation-header");
    const headerHtml = continuation.slice(
      continuation.indexOf("print-continuation-header"),
      continuation.indexOf("</header>"),
    );
    expect(headerHtml).not.toContain("หน้า");
  });

  it("dedupes initials strip + absolute page number with sign-every-page", () => {
    const data = makeManyInvoiceData({ classic_v2_sign_every_page: true });
    const pages = renderPlan(data);
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      const html = page.html;
      expect(pageNumberMatches(html)).toHaveLength(1);
      const isLast = page.entry.pageIndex === page.entry.totalPages;
      if (isLast) {
        expect(html).not.toContain("print-classic-initials-strip");
        expect(html).toContain("print-classic-page-no");
      } else {
        expect(html).toContain("print-classic-initials-strip");
        expect(html).toContain("print-classic-initials-page");
        expect(html).not.toContain("print-classic-page-no");
      }
    }
  });

  it("keeps one page number with a full page header on continuation pages", () => {
    const data = makeManyInvoiceData({ classic_v2_full_page_header: true });
    const pages = renderPlan(data);
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      expect(pageNumberMatches(page.html)).toHaveLength(1);
      expect(page.html).toContain("print-classic-page-no");
    }
  });
});

/* ============================================================
 * S3 text / S4 — hide English labels completeness
 * ============================================================ */

function expectWrapped(html: string, english: string) {
  expect(html).toMatch(
    new RegExp(
      `class="print-en-label">${english.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}<\\/span>`,
    ),
  );
}

describe("S3 text + S4 — hide_english_labels covers remaining Classic V2 strings", () => {
  it("wraps billing-note title, toast, remark/payment, continuation BILL TO", () => {
    const data = makeBillingData(2, true, "classic_v2", {
      classic_v2_hide_english_labels: true,
      classic_terms: "ชำระภายใน 30 วัน",
      bank_name: "Test Bank",
      bank_account: "123-4-56789-0",
    });
    data.document = {
      ...data.document,
      payment_method: "bank_transfer",
    };
    const html = renderFirst(data);
    expect(html).toContain("print-hide-en");
    expectWrapped(html, "(INVOICES)");
    expectWrapped(html, "(REMARK)");
    expectWrapped(html, "(PAYMENT)");

    // Continuation header on a multi-page document wraps BILL TO too.
    const many = makeBillingData(60, true, "classic_v2", {
      classic_v2_hide_english_labels: true,
    });
    const continuation = renderPlan(many)[1].html;
    expect(continuation).toContain("print-hide-en");
    expect(continuation).toContain("print-continuation-header");
    expect(continuation).toContain('print-en-label">BILL TO </span>');
  });

  it("wraps receipt paid title, settlement rows, original tax invoice and pay-cell title", () => {
    const receiptInvoices: ReceiptInvoice[] = [
      {
        id: "ri-1",
        receipt_id: "doc-receipt",
        invoice_id: "inv-1",
        source_billing_note_id: null,
        user_id: "user-1",
        invoice_number: "INV-2026-09-001",
        issue_date: "2026-09-01",
        subtotal: 1000,
        vat_amount: 70,
        total_amount: 1070,
        paid_amount: 1070,
        created_at: now,
      },
    ];
    const receipt = makeData({
      document: {
        id: "doc-receipt",
        doc_type: "receipt",
        doc_number: "RC-2026-001",
        vat_registered: true,
        subtotal: 1000,
        vat_amount: 70,
        total_amount: 1070,
        amount_received: 1070,
        payment_method: "cash",
      },
      receiptInvoices,
      receiptOutstanding: 0,
      receiptCumulativePaid: 1070,
      profile: {
        classic_v2_hide_english_labels: true,
        classic_terms: null,
      },
    });
    const receiptHtml = renderFirst(receipt);
    expect(receiptHtml).toContain("print-hide-en");
    expectWrapped(receiptHtml, "(PAID INVOICES)");
    expectWrapped(receiptHtml, "(SETTLEMENT)");
    expectWrapped(receiptHtml, "(REFERENCE AMOUNT)");
    expectWrapped(receiptHtml, "(TOTAL SETTLED)");
    expectWrapped(receiptHtml, "(BALANCE DUE)");
    expectWrapped(receiptHtml, "(PAYMENT)");

    const credit = makeData({
      document: {
        id: "doc-credit",
        doc_type: "credit_note",
        doc_number: "CN-2026-001",
        vat_registered: true,
        subtotal: 500,
        vat_amount: 35,
        total_amount: 535,
        net_payable: 535,
      },
      referenceDoc: makeDocument({
        id: "doc-orig",
        doc_type: "invoice",
        doc_number: "INV-2026-08-001",
        vat_registered: true,
        subtotal: 1000,
        vat_amount: 70,
        total_amount: 1070,
      }),
      profile: {
        classic_v2_hide_english_labels: true,
        classic_terms: null,
      },
    });
    const creditHtml = renderFirst(credit);
    expectWrapped(creditHtml, "(ORIGINAL TAX INVOICE)");
  });

  it("keeps the English strings visible by default (no print-hide-en class)", () => {
    const data = makeBillingData(2, true, "classic_v2", {
      classic_v2_hide_english_labels: false,
      classic_terms: "ชำระภายใน 30 วัน",
    });
    data.document = { ...data.document, payment_method: "bank_transfer" };
    const html = renderFirst(data);
    expect(html).not.toContain("print-hide-en");
    expect(html).toContain("(INVOICES)");
    expect(html).toContain("(REMARK)");
    expect(html).toContain("(PAYMENT)");

    const receipt = makeData({
      document: {
        id: "doc-receipt",
        doc_type: "receipt",
        doc_number: "RC-2026-001",
        vat_registered: true,
        subtotal: 1000,
        vat_amount: 70,
        total_amount: 1070,
        amount_received: 1070,
        payment_method: "cash",
      },
      profile: {
        classic_v2_hide_english_labels: false,
        classic_terms: null,
      },
    });
    const receiptHtml = renderFirst(receipt);
    expect(receiptHtml).not.toContain("print-hide-en");
    expect(receiptHtml).toContain("(SETTLEMENT)");
  });
});

/* ============================================================
 * N2 — cheque date formatting in paymentMethodText / printed docs
 * ============================================================ */

describe("N2 — paymentMethodText formats cheque dates", () => {
  const chequeDoc = {
    payment_method: "cheque",
    payment_detail: {
      cheque_no: "0098765",
      cheque_bank: "ธ.กรุงไทย",
      cheque_date: "2026-09-13",
    },
  };

  it("formats ISO cheque dates in the requested era", () => {
    expect(paymentMethodText("เช็คธนาคาร", chequeDoc)).toBe(
      "เช็คธนาคาร 0098765 · ธ.กรุงไทย · ลงวันที่ 13 ก.ย. 2569",
    );
    expect(paymentMethodText("เช็คธนาคาร", chequeDoc, "ce")).toBe(
      "เช็คธนาคาร 0098765 · ธ.กรุงไทย · ลงวันที่ 13 ก.ย. 2026",
    );
  });

  it("passes raw non-ISO dates through and leaves non-cheque methods alone", () => {
    expect(
      paymentMethodText("เช็คธนาคาร", {
        ...chequeDoc,
        payment_detail: { ...chequeDoc.payment_detail, cheque_date: "next friday" },
      }),
    ).toBe("เช็คธนาคาร 0098765 · ธ.กรุงไทย · ลงวันที่ next friday");
    expect(
      paymentMethodText("โอนเงิน", {
        payment_method: "bank_transfer",
        payment_detail: chequeDoc.payment_detail,
      }),
    ).toBe("โอนเงิน");
    expect(
      paymentMethodText("เช็คธนาคาร", {
        payment_method: "cheque",
        payment_detail: { cheque_date: "2026-09-13" },
      }),
    ).toBe("เช็คธนาคาร");
  });

  it("prints the era-formatted cheque date in Classic V2 and Modern documents", () => {
    for (const template of ["classic_v2", "modern"] as const) {
      const data = makeData({
        template,
        document: {
          id: "doc-cheque",
          doc_type: "invoice",
          doc_number: "INV-2026-09-050",
          payment_method: "cheque",
          payment_detail: {
            cheque_no: "0098765",
            cheque_bank: "ธ.กรุงไทย",
            cheque_date: "2026-09-13",
          },
        },
        profile: { classic_terms: null },
      });
      const html = renderFirst(data);
      expect(html).toContain("13 ก.ย. 2569");
      expect(html).not.toContain("2026-09-13");
    }
  });
});
