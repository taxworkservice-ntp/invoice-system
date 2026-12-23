import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ClientProfile, Customer, Document, DocumentLineItem, Item } from "../../src/types";
import { DN_SECTION_TAG } from "../../src/lib/dnGroups";
import {
  buildDealDocumentPayload,
  buildDealLineRecords,
  buildQuotationDnDocumentPayload,
  buildQuotationDnLineRecords,
  calculateDealFormTax,
  calculateQuotationDnTax,
} from "../../src/lib/dnFormPayload";
import {
  buildDealDnPreviewPrintData,
  buildQuotationDnPreviewPrintData,
  DN_DRAFT_DOC_NUMBER,
  DN_PRINT_PREVIEW_CAPTION,
  DN_PRINT_PREVIEW_DRAFT_BADGE,
  DN_PRINT_PREVIEW_HINT,
  DN_PRINT_PREVIEW_TITLE,
} from "../../src/lib/dnPreviewData";
import { getPrintBatches } from "../../src/lib/printBatches";
import {
  buildPrintSheetPlan,
  findOverflowPrintPages,
  fitPrintScale,
  isBlankFormDocument,
} from "../../src/lib/printSheets";
import { acceptPrintReference, getPrintReferenceId } from "../../src/lib/printReference";
import { PRINT_LAYOUT_VERSION } from "../../src/constants";
import { PrintDocumentSheet } from "../../src/components/print/PrintDocumentSheet";
import { DnPrintPreviewInline } from "../../src/components/documents/DnPrintPreviewInline";
import { DnPrintPreviewFallback } from "../../src/components/documents/DnPrintPreviewFallback";

function makeProfile(overrides: Partial<ClientProfile> = {}): ClientProfile {
  return {
    user_id: "user-1",
    company_name_th: "บริษัท ทดสอบ จำกัด",
    company_name_en: "Test Co., Ltd.",
    address: "123 Test Rd.",
    tax_id: "0100000000000",
    phone: "02-000-0000",
    logo_url: "logos/user-1/logo.png",
    logo_size: "medium",
    logo_layout: "left",
    show_logo: true,
    show_company_name: true,
    show_signature_on_docs: null,
    show_stamp_on_docs: null,
    signature_url: "signatures/user-1/sign.png",
    signature_scale: "medium",
    stamp_url: "stamps/user-1/stamp.png",
    stamp_scale: "medium",
    pdf_template: "classic_v2",
    ...overrides,
  } as unknown as ClientProfile;
}

function makeCustomer(overrides: Partial<Customer> = {}): Customer {
  return {
    id: "cust-1",
    user_id: "user-1",
    name: "ลูกค้า ทดสอบ",
    tax_id: "0100000000001",
    address: "99 Customer Rd.",
    contact_name: "คุณสมชาย",
    phone: "08-000-0000",
    email: null,
    note: null,
    code: "C001",
    is_active: true,
    is_favorite: false,
    avatar_initials: null,
    avatar_color: null,
    avatar_hidden: false,
    credit_term_days: null,
    created_at: "",
    updated_at: "",
    ...overrides,
  } as Customer;
}

function dealLines() {
  return [
    {
      id: "m1",
      item_id: null,
      item_name: "SO-01 งานป้าย",
      line_note: DN_SECTION_TAG,
      item_sku: null,
      item_type: "product",
      unit: "",
      unit_price: 0,
      quantity: 0,
      discount_percent: 0,
      carton_unit: null,
      qty_per_carton: null,
      image_url: null,
      hide_amounts_on_print: false,
      isSectionMarker: true,
    },
    {
      id: "l1",
      item_id: "item-1",
      item_name: "ป้ายไวนิล",
      line_note: "ขนาด 2 x 3 ม.\nสี: พิมพ์ 4 สี",
      item_sku: "VN-001",
      item_type: "product",
      unit: "ชิ้น",
      unit_price: 100,
      quantity: 2,
      discount_percent: 0,
      carton_unit: null,
      qty_per_carton: null,
      image_url: "line-images/l1.png",
      hide_amounts_on_print: false,
      isSectionMarker: false,
    },
    {
      id: "l2",
      item_id: "item-2",
      item_name: "ค่าติดตั้ง",
      line_note: "",
      item_sku: null,
      item_type: "service",
      unit: "งาน",
      unit_price: 50,
      quantity: 1,
      discount_percent: 0,
      carton_unit: null,
      qty_per_carton: null,
      image_url: null,
      hide_amounts_on_print: true,
      isSectionMarker: false,
    },
  ];
}

function baseDealInput(overrides: Record<string, unknown> = {}) {
  return {
    clientProfile: makeProfile(),
    customer: makeCustomer(),
    userId: "user-1",
    dealId: "deal-1",
    documentId: null,
    baselineDocument: null,
    docNumberOverride: "",
    issueDate: "2026-12-19",
    vatRegistered: true,
    vatRate: 7,
    whtRate: 3,
    documentDiscountPercent: 10,
    amountDisplay: "full" as const,
    showFullTotals: true,
    customerPoNumber: "  PO-123  ",
    taskName: "  โครงการ A  ",
    note: "  ส่งของตามนัด  ",
    lines: dealLines(),
    now: "2026-12-19T00:00:00.000Z",
    ...overrides,
  };
}

function quotationDoc(overrides: Partial<Document> = {}): Document {
  return {
    id: "quote-1",
    user_id: "user-1",
    deal_id: "deal-1",
    customer_id: "cust-1",
    doc_type: "quotation",
    doc_number: "QT-2026-001",
    status: "sent",
    issue_date: "2026-12-10",
    due_date: null,
    vat_registered: true,
    vat_rate: 7,
    wht_rate: 3,
    discount_percent: 0,
    discount_amount: 0,
    subtotal: 1000,
    vat_amount: 70,
    total_amount: 1070,
    wht_amount: 30,
    net_payable: 1040,
    note: null,
    customer_po_number: "PO-Q-1",
    dn_so_header: "SO-QUOTE-9",
    task_name: "งานExample",
    payment_method: null,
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
    show_dn_variance: false,
    print_font_scale: null,
    print_title_variant: null,
    hide_amounts_on_print: true,
    is_blank_form: false,
    show_full_totals: false,
    created_at: "2026-12-10T00:00:00.000Z",
    updated_at: "2026-12-10T00:00:00.000Z",
    ...overrides,
  } as Document;
}

function quoteSource(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    item_id: null,
    quantity: 10,
    unit_price: 100,
    base_quantity: null,
    qty_carton: null,
    carton_unit: null,
    ...overrides,
  };
}

function quotationLines() {
  return [
    {
      id: "qm1",
      item_id: null,
      item_name: "SO-Q-1",
      item_sku: null,
      item_type: "product",
      unit: "",
      unit_price: 0,
      quantity: 0,
      discount_percent: 0,
      line_note: DN_SECTION_TAG,
      base_quantity: null,
      qty_carton: null,
      carton_unit: null,
      hide_amounts_on_print: false,
      isSectionMarker: true,
      source: null,
    },
    {
      id: "ql2",
      item_id: "item-carton",
      item_name: "สินค้าแบบลัง",
      item_sku: "CT-1",
      item_type: "product",
      unit: "ลัง",
      unit_price: 500,
      quantity: 2,
      discount_percent: 10,
      line_note: "ส่งครบ",
      base_quantity: null,
      qty_carton: null,
      carton_unit: "ลัง",
      hide_amounts_on_print: false,
      isSectionMarker: false,
      source: quoteSource("qs-carton", {
        item_id: "item-carton",
        quantity: 24,
        unit_price: 500,
        base_quantity: 24,
        qty_carton: 2,
        carton_unit: "ลัง",
      }),
    },
    {
      id: "ql3",
      item_id: null,
      item_name: "รายการเพิ่มเอง",
      item_sku: null,
      item_type: "service",
      unit: "งาน",
      unit_price: 200,
      quantity: 1,
      discount_percent: 0,
      line_note: "",
      base_quantity: null,
      qty_carton: null,
      carton_unit: null,
      hide_amounts_on_print: false,
      isSectionMarker: false,
      source: null,
    },
  ];
}

const CATALOG: Array<Pick<Item, "id" | "carton_unit" | "qty_per_carton">> = [
  { id: "item-carton", carton_unit: "ลัง", qty_per_carton: 12 },
];

function baseQuoteInput(overrides: Record<string, unknown> = {}) {
  return {
    clientProfile: makeProfile(),
    customer: makeCustomer(),
    quotation: quotationDoc(),
    catalogItems: CATALOG,
    userId: "user-1",
    documentId: null,
    baselineDocument: null,
    docNumberOverride: "",
    issueDate: "2026-12-19",
    amountDisplay: "full" as const,
    showFullTotals: true,
    customerPoNumber: "  PO-Q-2  ",
    taskName: "  โครงการ Q  ",
    note: "  หมายเหตุจากใบเสนอ  ",
    lines: quotationLines(),
    now: "2026-12-19T00:00:00.000Z",
    ...overrides,
  };
}

describe("DN live preview data — standalone form", () => {
  it("maps full mode to visible amounts and mirrors the saved document payload", () => {
    const input = baseDealInput();
    const data = buildDealDnPreviewPrintData(input);

    expect(data.document.doc_type).toBe("delivery_note");
    expect(data.document.status).toBe("draft");
    expect(data.document.doc_number).toBe(DN_DRAFT_DOC_NUMBER);
    expect(data.document.hide_amounts_on_print).toBe(false);
    expect(data.document.is_blank_form).toBe(false);
    expect(data.document.show_full_totals).toBe(true);
    expect(data.document.task_name).toBe("โครงการ A");
    expect(data.document.customer_po_number).toBe("PO-123");
    expect(data.document.note).toBe("  ส่งของตามนัด  ");
    expect(data.document.dn_so_header).toBeNull();

    // Same totals the save builder computes: 250 gross, 10% doc discount ->
    // 225 subtotal, 7% VAT 15.75, 3% WHT 6.75, net 234.
    expect(data.document.discount_amount).toBe(25);
    expect(data.document.subtotal).toBe(225);
    expect(data.document.vat_amount).toBe(15.75);
    expect(data.document.total_amount).toBe(240.75);
    expect(data.document.wht_amount).toBe(6.75);
    expect(data.document.net_payable).toBe(234);
    expect(data.lineDiscountTotal).toBe(0);
    expect(data.grossSubtotal).toBe(250);
    expect(data.lineItems).toHaveLength(3);
    expect(data.lineItems[0]).toMatchObject({
      item_name: "SO-01 งานป้าย",
      line_note: DN_SECTION_TAG,
      quantity: 0,
      unit_price: 0,
      line_total: 0,
      hide_amounts_on_print: false,
    });
    expect(data.lineItems[1]).toMatchObject({
      item_name: "ป้ายไวนิล",
      line_note: "ขนาด 2 x 3 ม.\nสี: พิมพ์ 4 สี",
      unit: "ชิ้น",
      unit_price: 100,
      quantity: 2,
      line_total: 200,
      image_url: "line-images/l1.png",
      source_document_id: null,
    });
    expect(data.lineItems[2]).toMatchObject({
      item_name: "ค่าติดตั้ง",
      line_note: null,
      line_total: 50,
      hide_amounts_on_print: true,
    });
    expect(data.template).toBe("classic_v2");
    expect(data.referenceDoc).toBeUndefined();
    expect(data.lineDeliveryNoteMap).toEqual({});
    expect(data.showInlineDeliveryNotes).toBe(false);
  });

  it("matches the save payload exactly (same helper) and applies draft number override", () => {
    const input = baseDealInput({ docNumberOverride: "  DN-OVERRIDE-01  " });
    const data = buildDealDnPreviewPrintData(input);
    expect(data.document.doc_number).toBe("DN-OVERRIDE-01");

    const saved = buildDealDocumentPayload({
      userId: input.userId,
      dealId: input.dealId,
      customerId: input.customer.id,
      docType: "delivery_note",
      docNumber: "DN-OVERRIDE-01",
      issueDate: input.issueDate,
      vatRegistered: input.vatRegistered,
      vatRate: input.vatRate,
      whtRate: input.whtRate,
      documentDiscountPercent: input.documentDiscountPercent,
      lines: input.lines,
      note: input.note,
      customerPo: input.customerPoNumber,
      taskName: input.taskName,
      isDeliveryNote: true,
      hideAmountsOnPrint: false,
      isBlankForm: false,
      showFullTotals: true,
      printTitleVariant: null,
    });
    for (const [key, value] of Object.entries(saved)) {
      expect((data.document as unknown as Record<string, unknown>)[key]).toEqual(value);
    }
    const records = buildDealLineRecords({
      lines: input.lines,
      documentId: data.document.id,
      userId: "user-1",
    });
    expect(data.lineItems.map((item) => item.line_total)).toEqual(records.map((r) => r.line_total));
    const tax = calculateDealFormTax({
      lines: input.lines,
      vatRegistered: input.vatRegistered,
      vatRate: input.vatRate,
      whtRate: input.whtRate,
      discountPercent: input.documentDiscountPercent,
    });
    expect(saved.total_amount).toBe(tax.total);
  });

  it("maps hidden mode to hide_amounts_on_print without blanking the form", () => {
    const data = buildDealDnPreviewPrintData(baseDealInput({ amountDisplay: "hidden" }));
    expect(data.document.hide_amounts_on_print).toBe(true);
    expect(data.document.is_blank_form).toBe(false);
    expect(data.document.total_amount).toBe(240.75);
  });

  it("maps blank mode (including tomorrow's lock) to is_blank_form while keeping values in data", () => {
    const data = buildDealDnPreviewPrintData(
      baseDealInput({ amountDisplay: "blank", showFullTotals: false }),
    );
    expect(data.document.hide_amounts_on_print).toBe(false);
    expect(data.document.is_blank_form).toBe(true);
    expect(data.document.show_full_totals).toBe(false);
    expect(data.document.total_amount).toBe(240.75);
  });

  it("trims blank optional text to null and proxies profile images without mutating it", () => {
    const profile = makeProfile({ show_logo: false });
    const data = buildDealDnPreviewPrintData(
      baseDealInput({
        clientProfile: profile,
        note: "   ",
        customerPoNumber: "   ",
        taskName: "   ",
        lines: [],
      }),
    );
    expect(data.document.note).toBeNull();
    expect(data.document.customer_po_number).toBeNull();
    expect(data.document.task_name).toBeNull();
    expect(data.clientProfile.logo_url).toBeNull();
    expect(data.clientProfile.signature_url).toBe(
      "/api/storage/image-proxy?key=signatures%2Fuser-1%2Fsign.png",
    );
    expect(profile.signature_url).toBe("signatures/user-1/sign.png");
    expect(profile.logo_url).toBe("logos/user-1/logo.png");
  });

  it("preserves draft-only columns when editing an existing draft (update semantics)", () => {
    const baseline = {
      ...quotationDoc({ doc_type: "delivery_note", doc_number: "DN-OLD" }),
      id: "doc-existing",
      due_date: "2026-12-31",
      print_font_scale: "large",
      dn_so_header: "SO-OLD",
    } as Document;
    const data = buildDealDnPreviewPrintData(
      baseDealInput({
        documentId: "doc-existing",
        baselineDocument: baseline,
        docNumberOverride: "",
      }),
    );
    expect(data.document.id).toBe("doc-existing");
    expect(data.document.doc_number).toBe(DN_DRAFT_DOC_NUMBER);
    expect(data.document.due_date).toBe("2026-12-31");
    expect(data.document.print_font_scale).toBe("large");
    expect(data.document.dn_so_header).toBeNull();
  });
});

describe("DN live preview data — from-quotation form", () => {
  it("mirrors the saved quotation DN payload quirks and reference fields", () => {
    const input = baseQuoteInput();
    const data = buildQuotationDnPreviewPrintData(input);

    // From-quote save: vat_amount / wht_amount stored as 0, net_payable = total,
    // document discount 0, converted_from_id = quotation.
    expect(data.document).toMatchObject({
      doc_type: "delivery_note",
      doc_number: DN_DRAFT_DOC_NUMBER,
      converted_from_id: "quote-1",
      deal_id: "deal-1",
      customer_id: "cust-1",
      discount_percent: 0,
      vat_amount: 0,
      wht_amount: 0,
      task_name: "โครงการ Q",
      customer_po_number: "PO-Q-2",
      note: "  หมายเหตุจากใบเสนอ  ",
      hide_amounts_on_print: false,
      is_blank_form: false,
      show_full_totals: true,
      dn_so_header: null,
    });
    // line 2: 500*2*0.9 = 900; line 3: 200 -> subtotal 1100; VAT 7% = 77;
    // total = 1177; net_payable stored as total; wht_amount stored 0.
    expect(data.document.subtotal).toBe(1100);
    expect(data.document.total_amount).toBe(1177);
    expect(data.document.net_payable).toBe(1177);
    expect(data.document.discount_amount).toBe(0);

    const [marker, cartonLine, customLine] = data.lineItems;
    expect(marker).toMatchObject({
      item_name: "SO-Q-1",
      line_note: DN_SECTION_TAG,
      quantity: 0,
      unit_price: 0,
      source_document_id: null,
      source_line_item_id: null,
    });
    expect(cartonLine).toMatchObject({
      item_name: "สินค้าแบบลัง",
      line_note: "ส่งครบ",
      unit: "ลัง",
      quantity: 2,
      unit_price: 500,
      discount_percent: 10,
      discount_amount: 100,
      line_total: 900,
      base_quantity: 24,
      qty_carton: 2,
      carton_unit: "ลัง",
      source_document_id: "quote-1",
      source_line_item_id: "qs-carton",
      source_delivered_qty: 24,
      source_unit_price: 500,
    });
    expect(customLine).toMatchObject({
      item_name: "รายการเพิ่มเอง",
      line_note: null,
      line_total: 200,
      source_document_id: null,
      source_line_item_id: null,
    });

    expect(data.referenceDoc?.id).toBe("quote-1");
    expect(data.lineDeliveryNoteMap[cartonLine.id]).toEqual({
      number: "QT-2026-001",
      issue_date: "2026-12-10",
      kind: "quotation",
      soHeader: "SO-QUOTE-9",
    });
    expect(data.lineDeliveryNoteMap[marker.id]).toBeUndefined();
    expect(data.lineDeliveryNoteMap[customLine.id]).toBeUndefined();
    expect(data.showInlineDeliveryNotes).toBe(true);
    expect(data.grossSubtotal).toBe(1200);
    expect(data.lineDiscountTotal).toBe(100);
    expect(data.template).toBe("classic_v2");
  });

  it("produces the same saved payload as the allocated save helpers", () => {
    const input = baseQuoteInput({ docNumberOverride: "DN-Q-OVR" });
    const saved = buildQuotationDnDocumentPayload({
      userId: input.userId,
      quotation: input.quotation,
      docNumber: "DN-Q-OVR",
      issueDate: input.issueDate,
      lines: input.lines,
      note: input.note,
      customerPo: input.customerPoNumber,
      taskName: input.taskName,
      hideAmountsOnPrint: false,
      isBlankForm: false,
      showFullTotals: true,
    });
    const data = buildQuotationDnPreviewPrintData(input);
    expect(data.document.doc_number).toBe("DN-Q-OVR");
    for (const [key, value] of Object.entries(saved)) {
      expect((data.document as unknown as Record<string, unknown>)[key]).toEqual(value);
    }
    const records = buildQuotationDnLineRecords({
      lines: input.lines,
      quotationId: "quote-1",
      documentId: "doc-preview",
      userId: "user-1",
      catalogItems: CATALOG,
    });
    expect(records.map((record) => record.base_quantity)).toEqual([null, 24, null]);
    expect(records.map((record) => record.qty_carton)).toEqual([null, 2, null]);
    const tax = calculateQuotationDnTax({
      lines: input.lines,
      vatRegistered: true,
      vatRate: 7,
      whtRate: 3,
    });
    expect(saved.total_amount).toBe(tax.total);
    expect(saved.net_payable).toBe(tax.total);
  });

  it("maps hidden and blank modes and uses the Modern template when configured", () => {
    const hidden = buildQuotationDnPreviewPrintData(
      baseQuoteInput({
        clientProfile: makeProfile({ pdf_template: "modern" }),
        amountDisplay: "hidden",
      }),
    );
    expect(hidden.template).toBe("modern");
    expect(hidden.document.hide_amounts_on_print).toBe(true);
    expect(hidden.document.is_blank_form).toBe(false);

    const blank = buildQuotationDnPreviewPrintData(
      baseQuoteInput({ amountDisplay: "blank", showFullTotals: false }),
    );
    expect(blank.document.hide_amounts_on_print).toBe(false);
    expect(blank.document.is_blank_form).toBe(true);
    expect(blank.document.show_full_totals).toBe(false);
  });

  it("uses the real quotation document as the reference document (no rebuilt stub)", () => {
    const quotation = quotationDoc({ doc_number: null });
    const data = buildQuotationDnPreviewPrintData(baseQuoteInput({ quotation }));
    expect(data.referenceDoc).toBe(quotation);
    // The saved print loader falls back to the id prefix when doc_number is null.
    expect(data.lineDeliveryNoteMap["ql2"]).toMatchObject({
      number: "quote-1",
      kind: "quotation",
    });
  });
});

describe("shared print sheet plan", () => {
  function allData() {
    return [
      buildDealDnPreviewPrintData(baseDealInput()),
      buildDealDnPreviewPrintData(
        baseDealInput({ clientProfile: makeProfile({ pdf_template: "modern" }) }),
      ),
      buildQuotationDnPreviewPrintData(baseQuoteInput()),
      buildQuotationDnPreviewPrintData(
        baseQuoteInput({ clientProfile: makeProfile({ pdf_template: "modern" }) }),
      ),
    ];
  }

  it("uses the same batches as getPrintBatches in every copy/interleave layout", () => {
    for (const data of allData()) {
      const batches = getPrintBatches(data, isBlankFormDocument(data));
      expect(batches.length).toBe(1);
      const single = buildPrintSheetPlan(data, { copyTypes: ["original"] });
      expect(single.map((entry) => entry.key)).toEqual(["original-p0"]);
      expect(single[0].batch).toEqual(batches[0]);
      expect(single[0].blankForm).toBe(false);

      const interleaved = buildPrintSheetPlan(data, {
        copyTypes: ["copy", "original"],
        interleave: true,
      });
      expect(interleaved.map((entry) => entry.key)).toEqual([
        "copy-p0",
        "original-p0",
      ]);
      const grouped = buildPrintSheetPlan(data, {
        copyTypes: ["copy", "original"],
        interleave: false,
      });
      expect(grouped.map((entry) => entry.key)).toEqual([
        "copy-p0",
        "original-p0",
      ]);
    }
  });

  it("paginates long forms identically in the plan and carries the blank-form flag", () => {
    const many = Array.from({ length: 70 }, (_, i) => ({
      ...dealLines()[1],
      id: `l-${i}`,
      item_name: `รายการที่ ${i + 1} พร้อมรายละเอียดยาว`,
      line_note: "รายละเอียดงานหลายบรรทัด\nบรรทัดที่สอง\nบรรทัดที่สาม",
      discount_percent: 5,
    }));
    for (const template of ["classic_v2", "modern"] as const) {
      for (const amountDisplay of ["full", "hidden", "blank"] as const) {
        const data = buildDealDnPreviewPrintData(
          baseDealInput({
            clientProfile: makeProfile({ pdf_template: template }),
            lines: many,
            amountDisplay,
          }),
        );
        const batches = getPrintBatches(data, data.document.is_blank_form === true);
        const plan = buildPrintSheetPlan(data, { copyTypes: ["original"] });
        expect(batches.length).toBeGreaterThan(1);
        expect(plan).toHaveLength(batches.length);
        expect(plan.map((entry) => entry.batch)).toEqual(batches);
        expect(plan.every((entry) => entry.blankForm === (amountDisplay === "blank"))).toBe(true);
        expect(plan.map((entry) => entry.pageIndex)).toEqual(
          batches.map((_, index) => index + 1),
        );
        expect(plan.every((entry) => entry.totalPages === batches.length)).toBe(true);
      }
    }
  });

  it("paginates long from-quotation forms identically for both templates and modes", () => {
    const baseLine = quotationLines()[2];
    const many = Array.from({ length: 70 }, (_, i) => ({
      ...baseLine,
      id: `ql-long-${i}`,
      item_name: `รายการเพิ่มเติม ${i + 1} พร้อมรายละเอียดยาว`,
      line_note: "รายละเอียดงานหลายบรรทัด\nบรรทัดที่สอง\nบรรทัดที่สาม",
      unit_price: 100,
      line_total: 100,
    }));
    for (const template of ["classic_v2", "modern"] as const) {
      for (const amountDisplay of ["full", "hidden", "blank"] as const) {
        const data = buildQuotationDnPreviewPrintData(
          baseQuoteInput({
            clientProfile: makeProfile({ pdf_template: template }),
            lines: many,
            amountDisplay,
          }),
        );
        const batches = getPrintBatches(data, data.document.is_blank_form === true);
        const plan = buildPrintSheetPlan(data, { copyTypes: ["original"] });
        expect(batches.length).toBeGreaterThan(1);
        expect(plan).toHaveLength(batches.length);
        expect(plan.map((entry) => entry.batch)).toEqual(batches);
        expect(plan.every((entry) => entry.blankForm === (amountDisplay === "blank"))).toBe(true);
      }
    }
  });
});

describe("print reference resolution (copied/converted drafts)", () => {
  it("selects converted_from_id before copied_from_id and skips billing/receipt", () => {
    const base = {
      converted_from_id: null as string | null,
      copied_from_id: null as string | null,
    };
    expect(
      getPrintReferenceId({ ...base, doc_type: "delivery_note" }),
    ).toBeNull();
    expect(
      getPrintReferenceId({
        ...base,
        doc_type: "delivery_note",
        copied_from_id: "orig-1",
      }),
    ).toBe("orig-1");
    expect(
      getPrintReferenceId({
        ...base,
        doc_type: "delivery_note",
        converted_from_id: "quote-1",
        copied_from_id: "orig-1",
      }),
    ).toBe("quote-1");
    expect(
      getPrintReferenceId({
        ...base,
        doc_type: "billing_note",
        copied_from_id: "orig-1",
      }),
    ).toBeNull();
    expect(
      getPrintReferenceId({
        ...base,
        doc_type: "receipt",
        converted_from_id: "bn-1",
      }),
    ).toBeNull();
  });

  it("applies the same-deal guard exactly (missing deal allowed, mismatch rejected)", () => {
    const ref = { id: "orig", deal_id: "deal-2" };
    expect(acceptPrintReference({ deal_id: "deal-1" }, ref)).toBeUndefined();
    expect(acceptPrintReference({ deal_id: "deal-2" }, ref)).toBe(ref);
    expect(acceptPrintReference({ deal_id: null }, ref)).toBe(ref);
    expect(
      acceptPrintReference({ deal_id: "deal-1" }, { id: "orig", deal_id: null }),
    ).toEqual({ id: "orig", deal_id: null });
    expect(acceptPrintReference({ deal_id: "deal-1" }, null)).toBeUndefined();
  });

  it("projects the copied draft reference into the standalone preview and blocks cross-deal references", () => {
    const copiedBaseline = {
      ...quotationDoc({
        doc_type: "delivery_note",
        id: "dn-copy-draft",
        doc_number: null,
        copied_from_id: "dn-orig",
        deal_id: "deal-1",
      }),
    } as Document;
    const reference = quotationDoc({
      id: "dn-orig",
      doc_type: "delivery_note",
      doc_number: "DN-ORIG-001",
      status: "sent",
      deal_id: "deal-1",
    });
    const sameDeal = buildDealDnPreviewPrintData(
      baseDealInput({
        baselineDocument: copiedBaseline,
        documentId: "dn-copy-draft",
        referenceDoc: reference,
      }),
    );
    expect(sameDeal.document.copied_from_id).toBe("dn-orig");
    expect(sameDeal.referenceDoc).toBe(reference);

    const crossDeal = buildDealDnPreviewPrintData(
      baseDealInput({
        baselineDocument: copiedBaseline,
        documentId: "dn-copy-draft",
        referenceDoc: { ...reference, deal_id: "other-deal" },
      }),
    );
    expect(crossDeal.referenceDoc).toBeUndefined();

    const convertedBaseline = {
      ...baseDealInput().baselineDocument,
      ...quotationDoc({
        doc_type: "delivery_note",
        id: "dn-converted-draft",
        doc_number: null,
        converted_from_id: "quote-1",
        copied_from_id: null,
        deal_id: "deal-1",
      }),
    } as Document;
    const convertedRef = quotationDoc({ id: "quote-1", deal_id: "deal-1" });
    const converted = buildDealDnPreviewPrintData(
      baseDealInput({
        baselineDocument: convertedBaseline,
        documentId: "dn-converted-draft",
        referenceDoc: convertedRef,
      }),
    );
    expect(converted.document.converted_from_id).toBe("quote-1");
    expect(converted.referenceDoc).toBe(convertedRef);
  });

  it("keeps PRINT_LAYOUT_VERSION bumped past the phase 3 print changes (v10)", () => {
    expect(PRINT_LAYOUT_VERSION).toBe(10);
  });

  it("aligns from-quote tax fallbacks with the form when quotation fields are absent", () => {
    const missingRates = quotationDoc({
      vat_registered: true,
      vat_rate: null as unknown as number,
      wht_rate: null as unknown as number,
    });
    const data = buildQuotationDnPreviewPrintData(
      baseQuoteInput({ quotation: missingRates }),
    );
    // Form fallback: vat_rate ?? 7, wht_rate ?? 0.
    expect(data.document.vat_amount).toBe(0);
    expect(data.document.total_amount).toBe(1177);
    expect(data.document.wht_amount).toBe(0);
  });
});

describe("print templates consume the preview data faithfully", () => {
  function renderFirstSheet(data: ReturnType<typeof buildDealDnPreviewPrintData>) {
    const entry = buildPrintSheetPlan(data, { copyTypes: ["original"] })[0];
    return renderToStaticMarkup(
      React.createElement(PrintDocumentSheet, { data, entry }),
    );
  }

  it("shows price/discount/amount columns for full mode in both templates", () => {
    const classicFull = renderFirstSheet(
      buildDealDnPreviewPrintData(
        baseDealInput({
          lines: dealLines().map((line) =>
            line.id === "l1" ? { ...line, discount_percent: 10 } : line,
          ),
        }),
      ),
    );
    expect(classicFull).toContain("ราคา/หน่วย");
    expect(classicFull).toContain("จำนวนเงิน");
    expect(classicFull).toContain("180.00"); // 100*2 - 10%
    expect(classicFull).toContain("ส่วนลด 10%");

    const modernFull = renderFirstSheet(
      buildDealDnPreviewPrintData(
        baseDealInput({
          clientProfile: makeProfile({ pdf_template: "modern" }),
          lines: dealLines().map((line) =>
            line.id === "l1" ? { ...line, discount_percent: 10 } : line,
          ),
        }),
      ),
    );
    expect(modernFull).toContain("ราคา/หน่วย");
    expect(modernFull).toContain("ส่วนลด");
    expect(modernFull).toContain("จำนวนเงิน");
    expect(modernFull).toContain("180.00");
    expect(modernFull).toContain("ส่วนลด 10%");
  });

  it("hides values in hidden mode and blanks qty/price in blank mode", () => {
    const modernHidden = renderFirstSheet(
      buildDealDnPreviewPrintData(
        baseDealInput({
          clientProfile: makeProfile({ pdf_template: "modern" }),
          amountDisplay: "hidden",
        }),
      ),
    );
    expect(modernHidden).not.toContain("ราคา/หน่วย");
    expect(modernHidden).not.toContain("200.00");
    expect(modernHidden).toContain("ป้ายไวนิล");

    const modernBlank = renderFirstSheet(
      buildDealDnPreviewPrintData(
        baseDealInput({
          clientProfile: makeProfile({ pdf_template: "modern" }),
          amountDisplay: "blank",
        }),
      ),
    );
    expect(modernBlank).toContain("ราคา/หน่วย");
    expect(modernBlank).not.toContain("200.00");
    expect(modernBlank).not.toContain("50.00");

    const classicHidden = renderFirstSheet(
      buildDealDnPreviewPrintData(baseDealInput({ amountDisplay: "hidden" })),
    );
    expect(classicHidden).not.toContain("200.00");
    expect(classicHidden).toContain("ป้ายไวนิล");

    const classicBlank = renderFirstSheet(
      buildDealDnPreviewPrintData(baseDealInput({ amountDisplay: "blank" })),
    );
    expect(classicBlank).not.toContain("200.00");
    expect(classicBlank).toContain("ราคา/หน่วย");
  });

  it("renders the reference block for copied/converted standalone drafts in both templates", () => {
    const copiedBaseline = {
      ...quotationDoc({
        doc_type: "delivery_note",
        id: "dn-copy-draft",
        doc_number: null,
        copied_from_id: "dn-orig",
        deal_id: "deal-1",
      }),
    } as Document;
    const reference = quotationDoc({
      id: "dn-orig",
      doc_type: "delivery_note",
      doc_number: "DN-ORIG-001",
      status: "sent",
      deal_id: "deal-1",
    });
    const classic = renderFirstSheet(
      buildDealDnPreviewPrintData(
        baseDealInput({
          baselineDocument: copiedBaseline,
          documentId: "dn-copy-draft",
          referenceDoc: reference,
        }),
      ),
    );
    expect(classic).toContain("เอกสารอ้างอิง");
    expect(classic).toContain("DN-ORIG-001");

    const modern = renderFirstSheet(
      buildDealDnPreviewPrintData(
        baseDealInput({
          clientProfile: makeProfile({ pdf_template: "modern" }),
          baselineDocument: copiedBaseline,
          documentId: "dn-copy-draft",
          referenceDoc: reference,
        }),
      ),
    );
    expect(modern).toContain("เอกสารอ้างอิง");
    expect(modern).toContain("DN-ORIG-001");

    const crossDeal = renderFirstSheet(
      buildDealDnPreviewPrintData(
        baseDealInput({
          baselineDocument: copiedBaseline,
          documentId: "dn-copy-draft",
          referenceDoc: { ...reference, deal_id: "other-deal" },
        }),
      ),
    );
    expect(crossDeal).not.toContain("DN-ORIG-001");
  });

  it("renders the draft placeholder / typed override in the document header", () => {
    const draft = renderFirstSheet(buildDealDnPreviewPrintData(baseDealInput()));
    expect(draft).toContain(DN_DRAFT_DOC_NUMBER);
    const typed = renderFirstSheet(
      buildDealDnPreviewPrintData(baseDealInput({ docNumberOverride: "DN-TYPED-9" })),
    );
    expect(typed).toContain("DN-TYPED-9");
    expect(typed).not.toContain(DN_DRAFT_DOC_NUMBER);
  });

  it("renders project, PO, note, SO headings and reference for from-quotation data", () => {
    const classic = renderFirstSheet(buildQuotationDnPreviewPrintData(baseQuoteInput()));
    expect(classic).toContain("โครงการ Q");
    expect(classic).toContain("PO-Q-2");
    expect(classic).toContain("หมายเหตุจากใบเสนอ");
    expect(classic).toContain("QT-2026-001");
    expect(classic).toContain("SO-Q-1");

    const modern = renderFirstSheet(
      buildQuotationDnPreviewPrintData(
        baseQuoteInput({ clientProfile: makeProfile({ pdf_template: "modern" }) }),
      ),
    );
    // Modern does not print PROJECT / PO on any document (same as the saved
    // print page); it carries the note, reference and inline quotation ref.
    expect(modern).not.toContain("โครงการ Q");
    expect(modern).toContain("หมายเหตุจากใบเสนอ");
    expect(modern).toContain("QT-2026-001");
    expect(modern).toContain("อ้างอิง QT-2026-001");
  });
});

describe("print preview helpers", () => {
  it("fits a fixed A4 stack without upscaling", () => {
    expect(fitPrintScale(1000, 794, 1123)).toEqual({ scale: 1, width: 794, height: 1123 });
    const fit = fitPrintScale(397, 794, 1123);
    expect(fit.scale).toBe(0.5);
    expect(fit.width).toBe(397);
    expect(fit.height).toBe(561.5);
    expect(fitPrintScale(0, 0, 100).scale).toBe(1);
  });

  it("measures overflow pages per copy and reports each page once", () => {
    const sheets = [
      { isCopy: false, offsetHeight: 1122 },
      { isCopy: true, offsetHeight: 1122 },
      { isCopy: true, offsetHeight: 1300 },
      { isCopy: false, offsetHeight: 1300 },
    ].map((sheet) => ({
      classList: { contains: (cls: string) => cls === "print-copy" && sheet.isCopy },
      offsetHeight: sheet.offsetHeight,
    }));
    const container = {
      querySelectorAll: () => sheets,
    } as unknown as ParentNode;
    expect(findOverflowPrintPages(container)).toEqual([2]);
  });

  it("keeps the retired all-mode Modern DN CSS override out of the stylesheet", () => {
    const css = fs.readFileSync(path.join(process.cwd(), "src/index.css"), "utf8");
    expect(css).not.toMatch(/\.print-delivery-note\s+\.print-table\s+th:nth-child\(n \+ 5\)/);
    expect(css).not.toMatch(/\.print-delivery-note\s+\.print-totals/);
  });
});

describe("inline DN step-4 preview", () => {
  it("exports the preview header, draft badge, caption and quiet hint copy", () => {
    expect(DN_PRINT_PREVIEW_TITLE).toBe("ตัวอย่างใบส่งของ");
    expect(DN_PRINT_PREVIEW_DRAFT_BADGE).toBe("ฉบับร่าง");
    expect(DN_PRINT_PREVIEW_CAPTION).toBe(
      "ตัวอย่างจากข้อมูลปัจจุบัน ยังไม่บันทึกและไม่ใช้เลขที่เอกสารจริง",
    );
    expect(DN_PRINT_PREVIEW_HINT).toBe(
      'ต้องการแก้ไข? แตะขั้นตอน 1–3 ด้านบน หรือกด "ย้อนกลับ"',
    );
  });

  it("renders the live preview inline with the shared print sheet renderer", () => {
    const markup = renderToStaticMarkup(
      React.createElement(DnPrintPreviewInline, {
        data: buildDealDnPreviewPrintData(baseDealInput()),
      }),
    );
    expect(markup).toContain(DN_PRINT_PREVIEW_TITLE);
    expect(markup).toContain(DN_PRINT_PREVIEW_DRAFT_BADGE);
    expect(markup).toContain(DN_PRINT_PREVIEW_CAPTION);
    // SSR escapes the straight quotes around "ย้อนกลับ".
    expect(markup).toContain("ต้องการแก้ไข? แตะขั้นตอน 1–3 ด้านบน หรือกด");
    expect(markup).toContain("&quot;ย้อนกลับ&quot;");
    expect(DN_PRINT_PREVIEW_HINT).toContain('"ย้อนกลับ"');
    expect(markup).toContain("data-dn-preview-page=\"1\"");
    expect(markup).toContain("print-sheet");
    expect(markup).toContain("role=\"region\"");
    expect(markup).toContain("overflow-y-auto");
    expect(markup).toContain("max-h-[60vh]");
    expect(markup).toContain("md:max-h-[68vh]");
    expect(markup).not.toContain("aria-modal");
    expect(markup).not.toContain("role=\"dialog\"");
    expect(markup).not.toContain("ดูตัวอย่างใบส่งของ");
  });

  it("renders an inline loading placeholder while the lazy preview chunk loads", () => {
    const markup = renderToStaticMarkup(React.createElement(DnPrintPreviewFallback));
    expect(markup).toContain(DN_PRINT_PREVIEW_TITLE);
    expect(markup).toContain(DN_PRINT_PREVIEW_DRAFT_BADGE);
    expect(markup).toContain(DN_PRINT_PREVIEW_CAPTION);
    expect(markup).toContain("ต้องการแก้ไข? แตะขั้นตอน 1–3 ด้านบน หรือกด");
    expect(markup).toContain("กำลังโหลดตัวอย่างใบส่งของ");
    expect(markup).not.toContain("fixed inset-0");
  });

  it("mounts the preview lazily from both DN forms and drops the old review UI", () => {
    const formFiles = [
      "src/app/(client)/deals/new.tsx",
      "src/components/documents/DeliveryNoteFromQuotationForm.tsx",
    ];
    for (const file of formFiles) {
      const source = fs.readFileSync(path.join(process.cwd(), file), "utf8");
      expect(source).toContain("DnPrintPreviewInline");
      expect(source).toContain("LazyDnPrintPreviewInline");
      expect(source).not.toContain("DnPrintPreviewModal");
      expect(source).not.toContain("dnPreviewOpen");
      // Heavy print templates must stay behind the lazy inline preview chunk.
      expect(source).not.toContain("PrintDocumentSheet");
      expect(source).not.toContain("PrintDocumentClassicV2");
      // Removed step-4 summary rows, per-field edit buttons and modal trigger.
      for (const removed of [
        "ดูตัวอย่างใบส่งของ",
        "ตรวจสอบเอกสารก่อนบันทึก",
        "แก้ไขลูกค้าและวันที่ส่งของ",
        "แก้ไขวันที่ส่งของ",
        "แก้ไขรายการที่จะส่ง",
        "แก้ไขการพิมพ์ใบส่งของ",
        "แก้ไขข้อมูลเพิ่มเติม",
        "ยอดสุทธิในระบบ",
        "ยอดรวมในระบบ",
        "aria-haspopup=\"dialog\"",
      ]) {
        expect(source, `${file} still contains ${removed}`).not.toContain(removed);
      }
    }
    expect(
      fs.existsSync(
        path.join(process.cwd(), "src/components/documents/DnPrintPreviewModal.tsx"),
      ),
    ).toBe(false);

    const inlineSource = fs.readFileSync(
      path.join(process.cwd(), "src/components/documents/DnPrintPreviewInline.tsx"),
      "utf8",
    );
    expect(inlineSource).toContain("buildPrintSheetPlan");
    expect(inlineSource).toContain("PrintDocumentSheet");
    expect(inlineSource).toContain("PrintErrorBoundary");
    expect(inlineSource).toContain("findOverflowPrintPages");
    expect(inlineSource).toContain("fitPrintScale");
  });

  it("keeps the removed step-4 preview copy out of the e2e specs", () => {
    const removedCopy = [
      "ดูตัวอย่างใบส่งของ",
      "ตรวจสอบเอกสารก่อนบันทึก",
      "แก้ไขลูกค้าและวันที่ส่งของ",
      "แก้ไขวันที่ส่งของ",
      "แก้ไขรายการที่จะส่ง",
      "แก้ไขการพิมพ์ใบส่งของ",
      "แก้ไขข้อมูลเพิ่มเติม",
      "ยอดสุทธิในระบบ",
      "ยอดรวมในระบบ",
    ];
    const e2eDir = path.join(process.cwd(), "e2e");
    const files = fs
      .readdirSync(e2eDir, { recursive: true })
      .map((entry) => String(entry))
      .filter((entry) => /\.(ts|tsx)$/.test(entry));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const source = fs.readFileSync(path.join(e2eDir, file), "utf8");
      for (const removed of removedCopy) {
        expect(source, `e2e/${file} still references ${removed}`).not.toContain(removed);
      }
    }
  });
});
