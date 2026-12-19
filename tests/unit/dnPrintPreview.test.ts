import { describe, expect, it } from "vitest";
import type { ClientProfile, Customer } from "../../src/types";
import {
  DN_DRAFT_DOC_NUMBER,
  DN_PRINT_PREVIEW_CAPTION,
  buildDnPrintPreviewData,
  mapQuotationDnPreviewLines,
  prepareClientProfileForPrint,
  type DnPreviewLine,
  type DnPrintPreviewInput,
} from "../../src/lib/dnPrintPreview";

function makeProfile(overrides: Partial<ClientProfile> = {}): ClientProfile {
  return {
    id: "profile-1",
    user_id: "user-1",
    company_name_th: "บริษัท ทดสอบ จำกัด",
    company_name_en: "Test Co., Ltd.",
    tax_id: "0105555555555",
    address: "กรุงเทพมหานคร",
    phone: "02-000-0000",
    contact_name: null,
    logo_url: "logos/user-1/logo.png",
    logo_size: "medium",
    vat_registered: true,
    vat_rate: 7,
    default_wht_rate: "0",
    credit_term_days: 30,
    stock_deduct_trigger: "invoice",
    pdf_template: "classic_v2",
    classic_terms: null,
    bank_name: null,
    bank_account: null,
    sso_account_no: null,
    sso_branch_no: null,
    signature_url: "signatures/user-1/sig.png",
    stamp_url: "stamps/user-1/stamp.png",
    show_signature_on_wht: false,
    show_stamp_on_wht: false,
    show_logo: true,
    show_company_name: true,
    show_customer_avatars: false,
    dev_mode_enabled: false,
    dev_effective_date: null,
    created_at: "",
    updated_at: "",
    ...overrides,
  };
}

function makeCustomer(overrides: Partial<Customer> = {}): Customer {
  return {
    id: "cust-1",
    user_id: "user-1",
    name: "ลูกค้า ทดสอบ",
    tax_id: null,
    address: null,
    contact_name: null,
    phone: null,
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
  };
}

const BASE_LINES: DnPreviewLine[] = [
  {
    id: "line-1",
    item_name: "สินค้า A",
    line_note: "  สีแดง  ",
    unit: "ชิ้น",
    unit_price: 100,
    quantity: 2,
    discount_percent: 10,
    hide_amounts_on_print: false,
  },
  {
    id: "line-2",
    item_name: "สินค้า B",
    unit: "กล่อง",
    unit_price: 50,
    quantity: 1,
  },
];

function baseInput(overrides: Partial<DnPrintPreviewInput> = {}): DnPrintPreviewInput {
  return {
    clientProfile: makeProfile(),
    customer: makeCustomer(),
    formKind: "deal",
    docNumberOverride: "",
    issueDate: "2026-12-20",
    vatRegistered: true,
    vatRate: 7,
    whtRate: 0,
    discountPercent: 0,
    amountDisplay: "full",
    showFullTotals: true,
    customerPoNumber: "",
    taskName: "",
    note: "",
    lines: BASE_LINES,
    documentId: "doc-1",
    userId: "user-1",
    now: "2026-12-19T00:00:00.000Z",
    ...overrides,
  };
}

describe("DN print preview builder — print mode flags", () => {
  it("maps full mode to visible amounts and a non-blank document", () => {
    const data = buildDnPrintPreviewData(baseInput({ amountDisplay: "full" }));
    expect(data.document.doc_type).toBe("delivery_note");
    expect(data.document.hide_amounts_on_print).toBe(false);
    expect(data.document.is_blank_form).toBe(false);
    expect(data.document.show_full_totals).toBe(true);
  });

  it("maps hidden mode to hide_amounts_on_print without blank form", () => {
    const data = buildDnPrintPreviewData(baseInput({ amountDisplay: "hidden" }));
    expect(data.document.hide_amounts_on_print).toBe(true);
    expect(data.document.is_blank_form).toBe(false);
    expect(data.document.show_full_totals).toBe(true);
  });

  it("maps blank mode (including tomorrow's lock) to is_blank_form", () => {
    const data = buildDnPrintPreviewData(
      baseInput({ amountDisplay: "blank", showFullTotals: false }),
    );
    expect(data.document.hide_amounts_on_print).toBe(false);
    expect(data.document.is_blank_form).toBe(true);
    expect(data.document.show_full_totals).toBe(false);
  });

  it("preserves per-line hide_amounts_on_print", () => {
    const data = buildDnPrintPreviewData(
      baseInput({
        lines: [
          { ...BASE_LINES[0], hide_amounts_on_print: true },
          { ...BASE_LINES[1], hide_amounts_on_print: false },
        ],
      }),
    );
    expect(data.lineItems[0].hide_amounts_on_print).toBe(true);
    expect(data.lineItems[1].hide_amounts_on_print).toBe(false);
  });
});

describe("DN print preview builder — document fields", () => {
  it("maps project (task_name), PO, note and template", () => {
    const data = buildDnPrintPreviewData(
      baseInput({
        taskName: "  โครงการ renovate  ",
        customerPoNumber: "  PO-2026-001  ",
        note: "ส่งก่อน 10 โมง",
        clientProfile: makeProfile({ pdf_template: "classic_v2" }),
      }),
    );
    expect(data.document.task_name).toBe("โครงการ renovate");
    expect(data.document.customer_po_number).toBe("PO-2026-001");
    expect(data.document.note).toBe("ส่งก่อน 10 โมง");
    expect(data.template).toBe("classic_v2");
  });

  it("trims blank optional text fields to null and falls back to modern template", () => {
    const data = buildDnPrintPreviewData(
      baseInput({
        taskName: "   ",
        customerPoNumber: " ",
        note: "   ",
        clientProfile: makeProfile({ pdf_template: "modern" }),
      }),
    );
    expect(data.document.task_name).toBeNull();
    expect(data.document.customer_po_number).toBeNull();
    expect(data.document.note).toBeNull();
    expect(data.template).toBe("modern");
  });

  it("keeps section markers as qty-0 [DN_SECTION] line items in order", () => {
    const data = buildDnPrintPreviewData(
      baseInput({
        lines: [
          { id: "marker-1", item_name: "  SO-01  ", isSectionMarker: true },
          BASE_LINES[0],
          { id: "marker-2", item_name: "SO-02", isSectionMarker: true },
          BASE_LINES[1],
        ],
      }),
    );
    expect(data.document.dn_so_header).toBeNull();
    expect(data.lineItems.map((line) => line.id)).toEqual([
      "marker-1",
      "line-1",
      "marker-2",
      "line-2",
    ]);
    expect(data.lineItems[0]).toMatchObject({
      item_name: "SO-01",
      line_note: "[DN_SECTION]",
      quantity: 0,
      unit_price: 0,
      line_total: 0,
      discount_amount: 0,
      unit: "",
    });
    expect(data.lineItems[2]).toMatchObject({
      item_name: "SO-02",
      line_note: "[DN_SECTION]",
      quantity: 0,
      unit_price: 0,
    });
    // Markers add no tax and no totals.
    expect(data.document.subtotal).toBe(230);
    expect(data.lineItems.map((line) => line.sort_order)).toEqual([0, 1, 2, 3]);
  });
});

describe("DN print preview builder — draft document number", () => {
  it("uses the draft placeholder when no override was typed", () => {
    const data = buildDnPrintPreviewData(baseInput({ docNumberOverride: "" }));
    expect(data.document.doc_number).toBe(DN_DRAFT_DOC_NUMBER);
    expect(DN_DRAFT_DOC_NUMBER).toBe("ฉบับร่าง");
    expect(DN_PRINT_PREVIEW_CAPTION).toBe(
      "ตัวอย่างจากข้อมูลปัจจุบัน ยังไม่บันทึกและไม่ใช้เลขที่เอกสารจริง",
    );
  });

  it("uses the draft placeholder for a whitespace-only override", () => {
    const data = buildDnPrintPreviewData(baseInput({ docNumberOverride: "   " }));
    expect(data.document.doc_number).toBe(DN_DRAFT_DOC_NUMBER);
  });

  it("shows a typed override trimmed without generating a real number", () => {
    const data = buildDnPrintPreviewData(baseInput({ docNumberOverride: "  DN-2026-007  " }));
    expect(data.document.doc_number).toBe("DN-2026-007");
  });
});

describe("DN print preview builder — totals and discounts", () => {
  it("computes line discounts, document discount, VAT, WHT and net like the save path", () => {
    const data = buildDnPrintPreviewData(
      baseInput({
        discountPercent: 10,
        whtRate: 3,
      }),
    );
    // Line 1: 100 × 2 − 10% = 180; line 2: 50 → 230 before document discount.
    expect(data.lineItems[0]).toMatchObject({
      discount_percent: 10,
      discount_amount: 20,
      line_total: 180,
    });
    expect(data.lineItems[1]).toMatchObject({
      discount_percent: 0,
      discount_amount: 0,
      line_total: 50,
    });
    expect(data.lineDiscountTotal).toBe(20);
    expect(data.grossSubtotal).toBe(250);
    expect(data.document.discount_percent).toBe(10);
    expect(data.document.discount_amount).toBe(23);
    expect(data.document.subtotal).toBe(207);
    expect(data.document.vat_amount).toBe(14.49);
    expect(data.document.total_amount).toBe(221.49);
    expect(data.document.wht_amount).toBe(6.21);
    expect(data.document.net_payable).toBe(215.28);
  });

  it("trims line notes and defaults product fields", () => {
    const data = buildDnPrintPreviewData(baseInput());
    expect(data.lineItems[0].line_note).toBe("สีแดง");
    expect(data.lineItems[1].line_note).toBeNull();
    expect(data.lineItems[0].item_type).toBe("product");
    expect(data.lineItems[0].document_id).toBe("doc-1");
    expect(data.lineItems[0].user_id).toBe("user-1");
  });

  it("uses the form's tax lines when they differ from persisted lines", () => {
    const data = buildDnPrintPreviewData(
      baseInput({
        lines: [BASE_LINES[1]],
        taxLines: BASE_LINES,
      }),
    );
    expect(data.lineItems).toHaveLength(1);
    expect(data.document.subtotal).toBe(230);
  });
});

describe("DN print preview builder — from-quotation reference", () => {
  const quotation = {
    id: "quote-1",
    doc_number: "QT-2026-001",
    issue_date: "2026-12-01",
    deal_id: "deal-1",
    customer_id: "cust-1",
    dn_so_header: "  SO-QUOTE  ",
  };

  it("maps the quotation reference, saved totals and line reference map", () => {
    const lines = mapQuotationDnPreviewLines(
      [
        {
          id: "line-1",
          item_name: "สินค้า A",
          unit: "ชิ้น",
          unit_price: 100,
          quantity: 2,
          discount_percent: 10,
          source: { id: "quote-line-1", item_id: "item-1", quantity: 5, unit_price: 120 },
          isSectionMarker: false,
        },
        {
          id: "custom-1",
          item_name: "ค่าขนส่ง",
          unit: "ครั้ง",
          unit_price: 80,
          quantity: 1,
          source: null,
          isSectionMarker: false,
        },
        {
          id: "marker-1",
          item_name: "SO-01",
          quantity: 0,
          unit_price: 0,
          source: null,
          isSectionMarker: true,
        },
      ],
      quotation.id,
    );
    const data = buildDnPrintPreviewData(
      baseInput({
        formKind: "quotation",
        referenceQuotation: quotation,
        discountPercent: 10, // quotation form always saves 0
        vatRegistered: true,
        vatRate: 7,
        whtRate: 3,
        lines,
        dealId: "deal-1",
      }),
    );

    expect(data.document.converted_from_id).toBe("quote-1");
    expect(data.document.deal_id).toBe("deal-1");
    expect(data.document.discount_percent).toBe(0);
    expect(data.document.discount_amount).toBe(0);
    expect(data.document.subtotal).toBe(260); // 180 + 80
    expect(data.document.vat_amount).toBe(0);
    expect(data.document.total_amount).toBe(278.2); // 260 + 7% VAT
    expect(data.document.wht_amount).toBe(0);
    expect(data.document.net_payable).toBe(278.2);

    expect(data.referenceDoc).toMatchObject({
      id: "quote-1",
      doc_type: "quotation",
      doc_number: "QT-2026-001",
      issue_date: "2026-12-01",
    });
    expect(data.lineDeliveryNoteMap).toEqual({
      "line-1": {
        number: "QT-2026-001",
        issue_date: "2026-12-01",
        kind: "quotation",
        soHeader: "SO-QUOTE",
      },
    });
    expect(data.showInlineDeliveryNotes).toBe(true);
    expect(data.lineItems[0]).toMatchObject({
      source_document_id: "quote-1",
      source_line_item_id: "quote-line-1",
      source_delivered_qty: 5,
      source_unit_price: 120,
    });
    expect(data.lineItems[1]).toMatchObject({
      source_document_id: null,
      source_line_item_id: null,
    });
    expect(data.lineItems[2]).toMatchObject({
      line_note: "[DN_SECTION]",
      quantity: 0,
      source_document_id: null,
      source_line_item_id: null,
    });
  });

  it("omits reference fields when a standalone DN has no quotation", () => {
    const data = buildDnPrintPreviewData(baseInput());
    expect(data.document.converted_from_id).toBeNull();
    expect(data.referenceDoc).toBeUndefined();
    expect(data.lineDeliveryNoteMap).toEqual({});
    expect(data.showInlineDeliveryNotes).toBe(false);
  });
});

describe("prepareClientProfileForPrint", () => {
  it("proxies image keys and respects logo/signature/stamp visibility without mutating", () => {
    const profile = makeProfile({
      show_signature_on_docs: { delivery_note: false },
      show_stamp_on_docs: { delivery_note: true },
    });
    const prepared = prepareClientProfileForPrint(profile, "delivery_note");
    expect(prepared.logo_url).toBe("/api/storage/image-proxy?key=logos%2Fuser-1%2Flogo.png");
    expect(prepared.signature_url).toBeNull();
    expect(prepared.stamp_url).toBe("/api/storage/image-proxy?key=stamps%2Fuser-1%2Fstamp.png");
    // Original cached profile untouched.
    expect(profile.logo_url).toBe("logos/user-1/logo.png");
    expect(profile.signature_url).toBe("signatures/user-1/sig.png");
    expect(profile.stamp_url).toBe("stamps/user-1/stamp.png");

    const noLogo = prepareClientProfileForPrint(makeProfile({ show_logo: false }), "delivery_note");
    expect(noLogo.logo_url).toBeNull();
  });
});
