import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/api", () => {
  class ApiRequestError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.name = "ApiRequestError";
      this.status = status;
    }
  }
  return { ApiRequestError, apiFetchBlob: vi.fn() };
});

import { apiFetchBlob } from "../../src/lib/api";
import { PRINT_LAYOUT_VERSION } from "../../src/constants";
import { fetchDocumentPdfs } from "../../src/lib/download/pdfBatch";
import { documentPdfFilename } from "../../src/lib/download/filename";
import { getPrintBatches } from "../../src/lib/printBatches";
import { buildPrintSheetPlan } from "../../src/lib/printSheets";
import { PrintDocumentSheet } from "../../src/components/print/PrintDocumentSheet";
import type { PrintDocumentData } from "../../src/lib/print";
import type {
  ClientProfile,
  Customer,
  Document,
  DocumentLineItem,
  InvoiceDeliveryNote,
} from "../../src/types";

const mockApiFetchBlob = vi.mocked(apiFetchBlob);

function readSource(relativePath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relativePath), "utf8");
}

const now = "2026-09-13T00:00:00.000Z";

const customer: Customer = {
  id: "customer-p3",
  user_id: "user-p3",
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
    id: "profile-p3",
    user_id: "user-p3",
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
    classic_terms: null,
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
    id: "doc-p3",
    user_id: "user-p3",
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

function line(overrides: Partial<DocumentLineItem> & { id: string }): DocumentLineItem {
  return {
    document_id: "doc-p3",
    user_id: "user-p3",
    item_id: null,
    item_name: "รายการ",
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

function makeDnLink(): InvoiceDeliveryNote {
  return {
    id: "dn-link-1",
    invoice_id: "doc-p3",
    delivery_note_id: "dn-1",
    user_id: "user-p3",
    delivery_note_number: "DN-2026-09-001",
    issue_date: "2026-09-01",
    so_header: null,
    subtotal: 100,
    vat_amount: 7,
    total_amount: 107,
    released_at: null,
    created_at: now,
  };
}

function makeData(
  options: { dnAppendix?: boolean; template?: PrintDocumentData["template"] } = {},
): PrintDocumentData {
  const template = options.template ?? "classic_v2";
  const lines: DocumentLineItem[] = [
    line({
      id: "dn-header",
      item_name: "ใบส่งของ DN-2026-09-001",
      source_document_id: "dn-1",
      quantity: 0,
      unit_price: 0,
      line_total: 0,
      sort_order: 0,
    }),
    line({
      id: "item-1",
      item_name: "รายการ 1",
      source_document_id: "dn-1",
      source_line_item_id: "dn-line-1",
      line_total: 100,
      sort_order: 1,
    }),
    ...Array.from({ length: 40 }, (_, i) =>
      line({ id: `item-${i + 2}`, item_name: `รายการ ${i + 2}`, sort_order: i + 2 }),
    ),
  ];
  return {
    document: makeDocument({ dn_appendix: options.dnAppendix }),
    lineItems: lines,
    billingNoteInvoices: [],
    receiptInvoices: [],
    invoiceDeliveryNotes: [makeDnLink()],
    clientProfile: makeProfile({ pdf_template: template }),
    customer,
    template,
    lineDiscountTotal: 0,
    grossSubtotal: 1000,
    lineDeliveryNoteMap: {},
    showInlineDeliveryNotes: false,
    isDeliveryNoteSummaryInvoice: false,
    invoiceNumberMap: {},
  };
}

describe("Phase 3 — B5 documents-list bulk PDF uses the server pipeline", () => {
  it("bulk download calls fetchDocumentPdfs and never the legacy client renderer", () => {
    const page = readSource("src/app/(client)/documents/index.tsx");
    expect(page).toContain("fetchDocumentPdfs(");
    expect(page).toContain("buildZipBlob(");
    expect(page).toContain("logDownload(");
    expect(page).not.toContain("generatePDFBlob");
    expect(page).not.toContain("getPrintableDocumentDataBase");
    expect(page).not.toContain("renderClassicV2PrintPages");
    expect(page).not.toContain("generateClassicV2PDFDocument");
    expect(page).not.toContain("isHtmlPrintTemplate");
    expect(page).not.toContain("new JSZip");
  });

  it("removes the legacy client-side PDF renderers from lib/print", () => {
    const source = readSource("src/lib/print.ts");
    for (const removed of [
      "generatePDFBlob",
      "generatePDFDocument",
      "generateModernPDFDocument",
      "generateModernPDFBlob",
      "generateClassicV2PDFDocument",
      "generateClassicV2PDFBlob",
      "renderClassicV2PrintPages",
      "renderClassicV2PrintCanvas",
      "renderModernPrintPages",
      "renderModernPrintCanvas",
      "appendAppendixToPdf",
      "renderAppendixCanvas",
      "html2canvas",
      "jspdf",
    ]) {
      expect(source, `print.ts still contains ${removed}`).not.toContain(removed);
    }
    expect(source).toContain("export async function getPrintableDocumentDataBase");
    expect(source).toContain("export async function getPrintDocumentData");
  });

  it("bulk fetch POSTs the cached server route with the same layout version as preview", async () => {
    mockApiFetchBlob.mockReset();
    mockApiFetchBlob.mockResolvedValue(new Blob(["pdf"], { type: "application/pdf" }));
    const source = {
      id: "doc-1",
      doc_number: "INV-2026-09-001",
      issue_date: "2026-09-13",
      customer: { code: "CUST-001", name: "Siam Retail Group Co., Ltd." },
    };
    const results = await fetchDocumentPdfs([source], { concurrency: 1 });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      id: "doc-1",
      ok: true,
      filename: documentPdfFilename({
        docNumber: source.doc_number,
        customerCode: source.customer.code,
        customerName: source.customer.name,
        issueDate: source.issue_date,
        variant: "original",
      }),
    });
    expect(mockApiFetchBlob).toHaveBeenCalledTimes(1);
    const [url, init] = mockApiFetchBlob.mock.calls[0];
    expect(url).toBe("/api/documents/doc-1/pdf");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      copyTypes: ["original"],
      interleave: 1,
      layoutVersion: PRINT_LAYOUT_VERSION,
    });
  });

  it("preview and server export share the same page plan", () => {
    const preview = readSource("src/app/(client)/documents/print.tsx");
    const exportRoot = readSource("src/components/print/PrintExportDocument.tsx");
    expect(preview).toContain("buildPrintSheetPlan(data");
    expect(exportRoot).toContain("buildPrintSheetPlan(data");
    expect(preview).toContain("PrintDocumentSheet");
    expect(exportRoot).toContain("PrintDocumentSheet");
    // The lean export root feeds the server headless render; it must not
    // append a separate client-side appendix page.
    expect(exportRoot).not.toContain("PrintAppendix");
  });
});

describe("Phase 3 — dead DN appendix removed", () => {
  it("removes appendix files, plumbing and copy from the app", () => {
    expect(fs.existsSync(path.join(process.cwd(), "src/components/print/PrintAppendix.tsx"))).toBe(
      false,
    );

    const print = readSource("src/lib/print.ts");
    expect(print).not.toContain("PrintAppendix");
    expect(print).not.toContain("applyAppendixToData");
    expect(print).not.toContain("shouldSuppressVarianceForAppendix");
    expect(print).not.toContain("isDnHeaderRow");

    const exportDoc = readSource("src/components/print/PrintExportDocument.tsx");
    expect(exportDoc).not.toContain("dnAppendix");
    expect(exportDoc).not.toContain("applyAppendix");

    const exportRoot = readSource("src/app/(client)/documents/print-export.tsx");
    expect(exportRoot).not.toContain("dnAppendix");

    const preview = readSource("src/app/(client)/documents/print.tsx");
    expect(preview).not.toContain("dnAppendix");
    expect(preview).not.toContain("dn_appendix");
    expect(preview).not.toContain('hasFeature("dn_appendix")');
    expect(preview).not.toContain("แนบภาคผนวก");
    expect(preview).not.toContain("<Switch");

    const form = readSource("src/components/documents/InvoiceFromDeliveryNotesForm.tsx");
    expect(form).not.toContain("dnAppendix");
    expect(form).not.toContain("dn_appendix");
    expect(form).not.toContain("แนบภาคผนวก");
    expect(form).not.toContain("DocumentOptionRow");

    const modal = readSource("src/components/documents/InvoiceCreateConfirmModal.tsx");
    expect(modal).not.toContain("appendix");

    const wizard = readSource("src/lib/invoiceFromDeliveryNotesWizard.ts");
    expect(wizard).not.toContain("appendix");

    const features = readSource("src/lib/features.ts");
    expect(features).not.toContain("dn_appendix");

    const css = readSource("src/index.css");
    expect(css).not.toContain(".print-appendix");
  });

  it("ignores dn_appendix=true on old documents (same plan and content as false)", () => {
    const legacy = makeData({ dnAppendix: true });
    const normal = makeData({ dnAppendix: false });

    const legacyBatches = getPrintBatches(legacy, false);
    const normalBatches = getPrintBatches(normal, false);
    expect(legacyBatches.length).toBe(normalBatches.length);
    expect(legacyBatches.map((batch) => batch.kind)).toEqual(
      normalBatches.map((batch) => batch.kind),
    );

    const legacyPlan = buildPrintSheetPlan(legacy, { copyTypes: ["original"] });
    const normalPlan = buildPrintSheetPlan(normal, { copyTypes: ["original"] });
    expect(legacyPlan.length).toBe(normalPlan.length);
    expect(legacyPlan.length).toBeGreaterThan(1);
    for (let index = 0; index < legacyPlan.length; index += 1) {
      const legacyHtml = renderToStaticMarkup(
        React.createElement(PrintDocumentSheet, { data: legacy, entry: legacyPlan[index] }),
      );
      const normalHtml = renderToStaticMarkup(
        React.createElement(PrintDocumentSheet, { data: normal, entry: normalPlan[index] }),
      );
      expect(legacyHtml).toBe(normalHtml);
    }

    // The flag no longer strips DN header rows from the Modern item list.
    const legacyModern = makeData({ dnAppendix: true, template: "modern" });
    const normalModern = makeData({ dnAppendix: false, template: "modern" });
    const legacyModernPlan = buildPrintSheetPlan(legacyModern, { copyTypes: ["original"] });
    const normalModernPlan = buildPrintSheetPlan(normalModern, { copyTypes: ["original"] });
    expect(legacyModernPlan.length).toBe(normalModernPlan.length);
    const modernItems = legacyModernPlan.flatMap((entry) =>
      entry.batch.kind === "line_items" ? entry.batch.batch.items.map((item) => item.id) : [],
    );
    expect(modernItems).toContain("dn-header");
    expect(modernItems).toContain("item-1");
    expect(legacyPlan.length).toBeGreaterThan(1);
  });
});
