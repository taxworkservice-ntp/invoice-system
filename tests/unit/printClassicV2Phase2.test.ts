import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  CLASSIC_V2_CONTENT_BOX_MM,
  classicV2FixedFooterOverflowMm,
  classicV2FullHeaderLastFits,
  getClassicV2FixedStackMm,
} from "../../src/lib/classicV2Geometry";
import { getRowBudgets, paginateRows } from "../../src/lib/pagination";
import {
  estimateClassicV2TermsExtraReserveMm,
  estimateLineItemHeight,
  estimateSummaryRowHeight,
} from "../../src/lib/printRowHeight";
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

const now = "2026-09-13T00:00:00.000Z";

const customer: Customer = {
  id: "customer-p2",
  user_id: "user-p2",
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
    id: "profile-p2",
    user_id: "user-p2",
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
    id: "doc-p2",
    user_id: "user-p2",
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

function line(overrides: Partial<DocumentLineItem> & { id: string }): DocumentLineItem {
  return {
    document_id: "doc-p2",
    user_id: "user-p2",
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

function makeLinks(count: number): InvoiceDeliveryNote[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `dn-link-${i + 1}`,
    invoice_id: "doc-p2",
    delivery_note_id: `dn-${i + 1}`,
    user_id: "user-p2",
    delivery_note_number: `DN-2026-09-${String(i + 1).padStart(3, "0")}`,
    issue_date: "2026-09-01",
    so_header: null,
    subtotal: 100,
    vat_amount: 7,
    total_amount: 107,
    released_at: null,
    created_at: now,
  }));
}

function makeData(
  overrides: {
    document?: Partial<Document>;
    profile?: Partial<ClientProfile>;
    lineItems?: DocumentLineItem[];
    invoiceDeliveryNotes?: InvoiceDeliveryNote[];
    showInlineDeliveryNotes?: boolean;
  } = {},
): PrintDocumentData {
  const document = makeDocument(overrides.document);
  const profile = makeProfile(overrides.profile);
  return {
    document,
    lineItems: overrides.lineItems ?? [],
    billingNoteInvoices: [],
    receiptInvoices: [],
    invoiceDeliveryNotes: overrides.invoiceDeliveryNotes ?? [],
    clientProfile: profile,
    customer,
    template: "classic_v2",
    lineDiscountTotal: 0,
    grossSubtotal: document.subtotal,
    lineDeliveryNoteMap: {},
    showInlineDeliveryNotes: overrides.showInlineDeliveryNotes ?? false,
    isDeliveryNoteSummaryInvoice: false,
    invoiceNumberMap: {},
  };
}

function renderPlan(data: PrintDocumentData) {
  const plan = buildPrintSheetPlan(data, { copyTypes: ["original"] });
  return plan.map((entry) => ({
    entry,
    html: renderToStaticMarkup(React.createElement(PrintDocumentSheet, { data, entry })),
  }));
}

describe("Phase 2 — measured fixed-block geometry", () => {
  it("covers the rendered fixed stack at 1.2–1.8× and blocks impossible single/full-header pages", () => {
    const at14 = getClassicV2FixedStackMm({ profile: "invoice", mode: "single", scales: 1.4 });
    const at16 = getClassicV2FixedStackMm({ profile: "invoice", mode: "single", scales: 1.6 });
    const at18 = getClassicV2FixedStackMm({ profile: "invoice", mode: "single", scales: 1.8 });
    expect(at14).toBeLessThan(CLASSIC_V2_CONTENT_BOX_MM);
    expect(at16).toBeGreaterThan(CLASSIC_V2_CONTENT_BOX_MM);
    expect(at18).toBeGreaterThan(at16);
    // Multi-page last page (compact continuation header, no full header) fits.
    expect(
      getClassicV2FixedStackMm({ profile: "invoice", mode: "last", scales: 1.8 }),
    ).toBeLessThan(CLASSIC_V2_CONTENT_BOX_MM);
    expect(classicV2FullHeaderLastFits({ profile: "invoice", scales: 1.4 })).toBe(true);
    expect(classicV2FullHeaderLastFits({ profile: "invoice", scales: 1.6 })).toBe(false);
    expect(classicV2FullHeaderLastFits({ profile: "credit_note", scales: 1.6 })).toBe(false);
    expect(classicV2FullHeaderLastFits({ profile: "receipt", scales: 1.6 })).toBe(false);
  });

  it("shrinks budgets at large scales and splits a short invoice instead of clipping", () => {
    const plain = getRowBudgets("classic_v2", 1, "line_items");
    const xlarge = getRowBudgets("classic_v2", 1.4, "line_items");
    expect(xlarge.first).toBeLessThan(plain.first);
    const data = makeData({
      document: {
        id: "doc-xl",
        print_font_scale: "xlarge",
        note: "Deliver during business hours only.",
      },
      lineItems: Array.from({ length: 4 }, (_, i) => line({ id: `l-${i + 1}` })),
    });
    const batches = getPrintBatches(data);
    expect(batches.length).toBeGreaterThan(1);
    expect(batches[0].kind).toBe("line_items");
    if (batches[0].kind !== "line_items") return;
    expect(batches[0].batch.mode).toBe("first");
    expect(batches[batches.length - 1].kind).toBe("line_items");
    if (batches[batches.length - 1].kind !== "line_items") return;
    expect(batches[batches.length - 1].batch.mode).toBe("last");
    // Every planned sheet renders, and no page is the impossible single layout.
    const plan = buildPrintSheetPlan(data, { copyTypes: ["original"] });
    expect(plan.length).toBe(batches.length);
    expect(plan.every((entry) => entry.batch.batch.mode !== "single")).toBe(true);
  });

  it("uses the compact continuation header on a full-header last page when the full stack cannot fit", () => {
    const data = makeData({
      document: { id: "doc-full-xl", print_font_scale: "xxlarge" },
      profile: { classic_v2_full_page_header: true },
      lineItems: Array.from({ length: 4 }, (_, i) => line({ id: `f-${i + 1}` })),
    });
    const pages = renderPlan(data);
    expect(pages.length).toBeGreaterThan(1);
    const last = pages[pages.length - 1];
    expect(last.html).not.toContain("print-classic-top");
    expect(last.html).toContain("print-continuation-header");
  });

  it("passes continuationFullHeader / extraReserve / spaceBonus into summary pagination", () => {
    const normal = getRowBudgets("classic_v2", 1.4, "summary_rows");
    const fullHeader = getRowBudgets("classic_v2", 1.4, "summary_rows", 0, {
      continuationFullHeader: true,
    });
    expect(fullHeader.continuation).toBeLessThan(normal.continuation);
    const withReserve = getRowBudgets("classic_v2", 1.4, "summary_rows", 10);
    expect(withReserve.last).toBeLessThan(normal.last);
    const withBonus = getRowBudgets("classic_v2", 1.4, "summary_rows", 0, {
      spaceBonusMm: { first: 5, continuation: 5, last: 5 },
    });
    expect(withBonus.last).toBeGreaterThan(normal.last);
  });

  it("uses Classic V2 summary capacities (12/26/32/22), not Classic v1 16-row caps", () => {
    const rows = Array.from({ length: 100 }, (_, i) => i);
    const batches = paginateRows(rows, "classic_v2", "summary_rows", {
      estimateHeight: () => 1,
    });
    expect(batches[0].mode).toBe("first");
    expect(batches[0].items.length).toBeLessThanOrEqual(26);
    expect(batches[0].items.length).toBeGreaterThan(16);
    for (const batch of batches.slice(1, -1)) {
      expect(batch.mode).toBe("continuation");
      expect(batch.items.length).toBeLessThanOrEqual(32);
      expect(batch.items.length).toBeGreaterThan(16);
    }
    expect(batches[batches.length - 1].items.length).toBeLessThanOrEqual(22);
    expect(batches.flatMap((batch) => batch.items)).toHaveLength(100);
    expect(batches.length).toBeLessThanOrEqual(5);
  });

  it("adds the real CSS metric and safety margin to Classic V2 summary rows", () => {
    for (const scale of [1, 8.5 / 7.5, 9.5 / 7.5, 11 / 7.5, 1.8]) {
      expect(estimateSummaryRowHeight("classic_v2", scale, scale)).toBeGreaterThanOrEqual(
        3.132 + 3.44 * scale + 0.79,
      );
    }
  });

  it("keeps Modern/Classic v1 delivery-note budgets unchanged by reserveTotalsBlock", () => {
    const lines = Array.from({ length: 20 }, (_, i) => line({ id: `m-${i + 1}` }));
    const modernData = makeData({
      document: {
        id: "doc-modern-dn",
        doc_type: "delivery_note",
        hide_amounts_on_print: true,
        print_font_scale: "xlarge",
      },
      profile: { pdf_template: "modern" },
      lineItems: lines,
    });
    modernData.template = "modern";
    const batches = getPrintBatches(modernData);
    // Modern pagination must still reserve the totals block (not receive the
    // Classic-V2-only reserveTotalsBlock=false override).
    const withReserve = getRowBudgets("modern", 1.4, "line_items", 0, {});
    const withoutReserve = getRowBudgets("modern", 1.4, "line_items", 0, {
      reserveTotalsBlock: false,
    });
    expect(withReserve.last).toBeLessThan(withoutReserve.last);
    expect(batches.length).toBeGreaterThan(1);
    const expected = paginateRows(lines, "modern", "line_items", {
      estimateHeight: (item) =>
        estimateLineItemHeight(item, "modern", {
          fontScale: 1.4,
          numScale: 1.4,
          hideDeliveryAmounts: true,
          hasLineDiscount: false,
          hasInlineDnRef: false,
          hasDnGroupBand: false,
          hasLineImage: false,
          hasInvoiceRef: false,
        }),
      fontScale: 1.4,
    });
    expect(batches.map((batch) => batch.batch.items.length)).toEqual(
      expected.map((batch) => batch.items.length),
    );
  });

  it("includes footer reserves in the full-header last-page fallback decision", () => {
    // Credit note at 10.5pt: fixed full-header stack + min row fits barely,
    // but adding the document-note reserve leaves no room for a row, so the
    // last page must fall back to the compact continuation header.
    expect(classicV2FullHeaderLastFits({ profile: "credit_note", scales: 1.4 })).toBe(true);
    expect(
      classicV2FullHeaderLastFits({
        profile: "credit_note",
        scales: 1.4,
        extraReserveMm: 13.1,
      }),
    ).toBe(false);
  });

  it("does not double-count the fixture baseline terms at large scales", () => {
    const baseTerms = [
      "Payment is due within the stated credit term.",
      "Please quote invoice number with payment.",
      "Goods remain company property until paid in full.",
    ];
    for (const scale of [1, 1.2, 1.4, 1.6, 13 / 7.5, 1.8]) {
      expect(estimateClassicV2TermsExtraReserveMm(baseTerms, scale)).toBe(0);
    }
    const longTerms = [
      "Payment is due within the stated credit term from the issue date.",
      "Goods remain company property until payment has been received in full.",
      "Returns or claims must be notified within seven days with the delivery note.",
      "Installation and training are scheduled separately by the project coordinator.",
      "Late payment may suspend further deliveries until the balance is settled.",
      "Please keep this document with the delivery note and tax invoice for records.",
    ];
    expect(estimateClassicV2TermsExtraReserveMm(longTerms, 1.4)).toBeGreaterThan(0);
    expect(estimateClassicV2TermsExtraReserveMm(longTerms, 1.8)).toBeGreaterThan(0);
  });

  it("keeps a normal 3-term 4-line full-header invoice at 2 pages from xlarge to xxxlarge", () => {
    for (const scale of ["xlarge", "xxlarge", "xxxlarge"]) {
      const data = makeData({
        document: {
          id: `doc-full-${scale}`,
          print_font_scale: scale,
          note: "Deliver during business hours only.\nContact accounting before collection.",
        },
        profile: { classic_v2_full_page_header: true, classic_terms: "Payment is due within the stated credit term.\nPlease quote invoice number with payment.\nGoods remain company property until paid in full." },
        lineItems: Array.from({ length: 4 }, (_, i) =>
          line({
            id: `full-${scale}-${i + 1}`,
            item_name: `Item ${i + 1}`,
            line_note: i === 1 || i === 3 ? "Note line one\nNote line two" : null,
          }),
        ),
      });
      expect(getPrintBatches(data)).toHaveLength(2);
    }
  });

  it("reports fixed-footer-alone overflow at extreme scale so export can block", () => {
    const longTerms = [
      "Payment is due within the stated credit term from the issue date.",
      "Goods remain company property until payment has been received in full.",
      "Returns or claims must be notified within seven days with the delivery note.",
      "Installation and training are scheduled separately by the project coordinator.",
      "Late payment may suspend further deliveries until the balance is settled.",
      "Please keep this document with the delivery note and tax invoice for records.",
    ];
    const longNote =
      "Deliver during business hours only. Contact accounting before collection. " +
      "Goods remain company property until paid in full; keep the signed delivery receipt on file.\n" +
      "For returns or discrepancies, notify us within seven days with the delivery note number and photos " +
      "of the packaging and affected items so the warehouse team can trace the batch.\n" +
      "Installation and training are scheduled separately; confirm the site access window at least two " +
      "business days in advance and make sure a responsible representative is available to sign off.\n" +
      "Any additional work outside the agreed scope, including weekend or after-hours visits, will be " +
      "quoted separately and requires written approval before scheduling.";
    const noteReserve = 3.06 + 10 * 3.572 * 1.8;
    const termsReserve = estimateClassicV2TermsExtraReserveMm(longTerms, 1.8);
    expect(
      classicV2FixedFooterOverflowMm({
        profile: "invoice",
        scales: 1.8,
        reserveTotalsBlock: true,
        continuationFullHeader: true,
        extraReserveMm: noteReserve + termsReserve,
      }),
    ).toBeGreaterThan(0);
    expect(
      classicV2FixedFooterOverflowMm({
        profile: "invoice",
        scales: 1.4,
        reserveTotalsBlock: true,
        continuationFullHeader: true,
        extraReserveMm: 13.1,
      }),
    ).toBe(0);
  });
});

describe("Phase 2 — continuation header typography (S3)", () => {
  it("uses Classic V2 font slots and wraps BILL TO for hide-English", () => {
    const data = makeData({
      document: { id: "doc-many", print_font_scale: "xlarge" },
      lineItems: Array.from({ length: 40 }, (_, i) =>
        line({ id: `m-${i + 1}`, item_name: `รายการ ${i + 1}` }),
      ),
    });
    const pages = renderPlan(data);
    expect(pages.length).toBeGreaterThan(1);
    const continuation = pages[1].html;
    expect(continuation).toContain("print-continuation-header--classic-v2");
    expect(continuation).toContain("calc(11px * var(--classic-fs-company, 1))");
    expect(continuation).toContain("calc(7.5px * var(--classic-fs-title, 1))");
    expect(continuation).toContain("calc(8px * var(--classic-fs-info, 1))");
    expect(continuation).toContain('print-en-label">BILL TO </span>');

    const hidden = makeData({
      document: { id: "doc-many-hide", print_font_scale: "xlarge" },
      profile: { classic_v2_hide_english_labels: true },
      lineItems: Array.from({ length: 40 }, (_, i) =>
        line({ id: `h-${i + 1}`, item_name: `รายการ ${i + 1}` }),
      ),
    });
    const hiddenContinuation = renderPlan(hidden)[1].html;
    expect(hiddenContinuation).toContain("print-hide-en");
    expect(hiddenContinuation).toContain('print-en-label">BILL TO </span>');
  });
});

describe("Phase 2 — DN reference table (S1)", () => {
  it("renders once on the last page, never on continuation pages", () => {
    const links = makeLinks(3);
    const data = makeData({
      document: { id: "doc-dnref", doc_number: "INV-2026-09-DNREF" },
      lineItems: Array.from({ length: 30 }, (_, i) =>
        line({ id: `dnr-${i + 1}`, item_name: `รายการ ${i + 1}` }),
      ),
      invoiceDeliveryNotes: links,
      showInlineDeliveryNotes: false,
    });
    const batches = getPrintBatches(data);
    expect(batches.length).toBeGreaterThan(1);
    expect(batches.every((batch) => batch.kind === "line_items")).toBe(true);
    const pages = renderPlan(data);
    expect(pages).toHaveLength(batches.length);
    const merged = pages.map((page) => page.html).join("\n");
    expect(merged.match(/อ้างอิงใบส่งของ/g) ?? []).toHaveLength(1);
    expect(pages[pages.length - 1].html).toContain("อ้างอิงใบส่งของ");
    for (const link of links) {
      expect(pages[pages.length - 1].html).toContain(link.delivery_note_number);
    }
    for (const page of pages.slice(0, -1)) {
      expect(page.html).not.toContain("อ้างอิงใบส่งของ");
    }
  });

  it("moves an oversized DN reference table to a final planned section", () => {
    const links = makeLinks(25);
    const data = makeData({
      document: { id: "doc-dnref-big", doc_number: "INV-2026-09-DNBIG" },
      lineItems: Array.from({ length: 4 }, (_, i) =>
        line({ id: `dnb-${i + 1}`, item_name: `รายการ ${i + 1}` }),
      ),
      invoiceDeliveryNotes: links,
      showInlineDeliveryNotes: false,
    });
    const batches = getPrintBatches(data);
    const refBatches = batches.filter((batch) => batch.kind === "dn_reference");
    expect(refBatches.length).toBeGreaterThan(0);
    const refRows = refBatches.flatMap((batch) =>
      batch.kind === "dn_reference" ? batch.batch.items : [],
    );
    expect(refRows).toHaveLength(links.length);
    expect(refRows.map((row) => row.id)).toEqual(links.map((link) => link.id));

    const pages = renderPlan(data);
    const mainPages = pages.filter(
      (page) => page.entry.batch.kind !== "dn_reference",
    );
    const sectionPages = pages.filter(
      (page) => page.entry.batch.kind === "dn_reference",
    );
    expect(sectionPages.length).toBe(refBatches.length);
    // The main last page no longer carries the table; each section page does.
    for (const page of mainPages) {
      expect(page.html).not.toContain("อ้างอิงใบส่งของ");
    }
    for (const page of sectionPages) {
      expect(page.html).toContain("print-classic-dn-ref-section-page");
      expect(page.html).toContain("อ้างอิงใบส่งของ");
      expect(page.html).not.toContain("print-classic-bottom-band");
    }
    const sectionRowCount = sectionPages.reduce(
      (sum, page) => sum + (page.html.match(/<tr>/g)?.length ?? 0),
      0,
    );
    // 1 header row per section page + all delivery-note rows.
    expect(sectionRowCount).toBe(links.length + sectionPages.length);
  });
});
