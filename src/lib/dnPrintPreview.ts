import type {
  ClientProfile,
  Customer,
  Document,
  DocumentLineItem,
  DocumentStatus,
  DocumentType,
  ItemType,
} from "../types";
import type { HtmlPrintTemplate, PrintDocumentData } from "./print";
import type { DnAmountDisplay } from "../components/documents/DocumentOptions";
import { DN_SECTION_TAG, normalizeSoHeader } from "./dnGroups";
import { getProxiedImageUrl } from "./imageUrl";
import { calculateLineAmounts, calculateTax } from "./tax";

/**
 * Pure, draft-safe projection from a delivery-note form's live state to the
 * exact `PrintDocumentData` the saved document will print with.
 *
 * It mirrors the two save paths (`create_deal_document` / documents insert in
 * `deals/new.tsx` and the insert/update in `DeliveryNoteFromQuotationForm`):
 *  - line totals use `calculateLineAmounts` (same as the saved line records);
 *  - tax/subtotal/VAT/WHT use `calculateTax` (same as the form's `tax` memo);
 *  - the saved payload field quirks are kept: the from-quotation form saves
 *    `vat_amount: 0`, `wht_amount: 0`, `net_payable: total`, `discount_percent: 0`;
 *  - section markers persist as qty-0 `[DN_SECTION]` lines (the print plan
 *    turns them into SO headings);
 *  - the from-quotation form saves `converted_from_id: quotation.id` and the
 *    quotation on each sourced line, so the saved print carries the reference
 *    document and the quotation line-reference map.
 *
 * No Supabase, no RPC, no document-number generation and no side effects:
 * an empty override prints the `ฉบับร่าง` placeholder instead of reserving a
 * real number.
 */

export const DN_DRAFT_DOC_NUMBER = "ฉบับร่าง";
export const DN_PRINT_PREVIEW_CAPTION =
  "ตัวอย่างจากข้อมูลปัจจุบัน ยังไม่บันทึกและไม่ใช้เลขที่เอกสารจริง";

export type DnPreviewFormKind = "deal" | "quotation";

export interface DnPreviewReferenceQuotation {
  id: string;
  doc_number: string | null;
  issue_date: string | null;
  deal_id?: string | null;
  customer_id?: string | null;
  status?: DocumentStatus;
  dn_so_header?: string | null;
}

/** One form line, before persistence rules turn it into a line-item record. */
export interface DnPreviewLine {
  id: string;
  item_id?: string | null;
  item_name: string;
  line_note?: string | null;
  item_sku?: string | null;
  item_type?: string | null;
  unit?: string | null;
  unit_price?: number | null;
  quantity?: number | null;
  discount_percent?: number | null;
  base_quantity?: number | null;
  qty_carton?: number | null;
  carton_unit?: string | null;
  image_url?: string | null;
  hide_amounts_on_print?: boolean;
  isSectionMarker?: boolean;
  source_document_id?: string | null;
  source_line_item_id?: string | null;
  source_delivered_qty?: number | null;
  source_unit_price?: number | null;
}

export interface DnPrintPreviewInput {
  clientProfile: ClientProfile;
  customer: Customer;
  /** Defaults to "deal" (standalone `/deals/new`) — the quotation form
   *  passes "quotation" to mirror its saved payload + reference document. */
  formKind?: DnPreviewFormKind;
  /** Typed document-number override. Blank → `DN_DRAFT_DOC_NUMBER`. */
  docNumberOverride?: string | null;
  issueDate: string;
  vatRegistered: boolean;
  vatRate: number;
  whtRate: number;
  /** Document-level discount % (standalone form; the quotation form saves 0). */
  discountPercent?: number;
  amountDisplay: DnAmountDisplay;
  showFullTotals: boolean;
  customerPoNumber?: string | null;
  taskName?: string | null;
  note?: string | null;
  /**
   * The lines the save path persists, in form order. The standalone form
   * filters to named lines (section markers included), the quotation form
   * passes `selectedLines` (positive qty or markers).
   */
  lines: DnPreviewLine[];
  /** Lines the form's tax summary counts (defaults to `lines`). */
  taxLines?: DnPreviewLine[];
  referenceQuotation?: DnPreviewReferenceQuotation | null;
  documentId?: string | null;
  userId?: string | null;
  dealId?: string | null;
  /** Stable timestamp stub for the draft Document/DocumentLineItem shapes. */
  now?: string;
}

/**
 * Mirror `getPrintableDocumentDataBase`: proxy stored image keys and apply the
 * per-document-type signature/stamp/logo visibility toggles. Returns a copy so
 * the caller's cached workspace profile is never mutated.
 */
export function prepareClientProfileForPrint(
  profile: ClientProfile,
  docType: DocumentType,
): ClientProfile {
  const next: ClientProfile = { ...profile };
  if (next.logo_url) next.logo_url = getProxiedImageUrl(next.logo_url);
  if (next.signature_url) next.signature_url = getProxiedImageUrl(next.signature_url);
  if (next.stamp_url) next.stamp_url = getProxiedImageUrl(next.stamp_url);

  const sigDocs = next.show_signature_on_docs as Record<string, boolean> | null | undefined;
  if (sigDocs && sigDocs[docType] === false) next.signature_url = null;
  const stpDocs = next.show_stamp_on_docs as Record<string, boolean> | null | undefined;
  if (stpDocs && stpDocs[docType] === false) next.stamp_url = null;
  if (next.show_logo === false) next.logo_url = null;
  return next;
}

function normalizeLineItemType(value: string | null | undefined): ItemType {
  return value === "service" ? "service" : "product";
}

function mapPreviewLineToRecord(
  line: DnPreviewLine,
  index: number,
  documentId: string,
  userId: string,
  now: string,
): DocumentLineItem {
  if (line.isSectionMarker) {
    // Save paths persist a marker as a qty-0 / price-0 product line whose
    // line_note carries DN_SECTION_TAG and whose item_name is the heading.
    return {
      id: line.id,
      document_id: documentId,
      user_id: userId,
      item_id: null,
      item_name: String(line.item_name || "").trim(),
      line_note: DN_SECTION_TAG,
      item_sku: null,
      item_type: "product",
      unit: "",
      unit_price: 0,
      quantity: 0,
      base_quantity: null,
      discount_percent: 0,
      discount_amount: 0,
      qty_carton: null,
      carton_unit: null,
      source_document_id: null,
      source_line_item_id: null,
      source_section: null,
      source_delivered_qty: null,
      source_unit_price: null,
      image_url: null,
      line_total: 0,
      hide_amounts_on_print: false,
      sort_order: index,
      created_at: now,
    };
  }

  const unitPrice = Number(line.unit_price) || 0;
  const quantity = Number(line.quantity) || 0;
  const discountPercent = Number(line.discount_percent) || 0;
  const calc = calculateLineAmounts({
    unit_price: unitPrice,
    quantity,
    discount_percent: discountPercent,
  });
  const lineNote = line.line_note?.trim();
  return {
    id: line.id,
    document_id: documentId,
    user_id: userId,
    item_id: line.item_id ?? null,
    item_name: line.item_name || "",
    line_note: lineNote ? lineNote : null,
    item_sku: line.item_sku ?? null,
    item_type: normalizeLineItemType(line.item_type),
    unit: line.unit ?? "ชิ้น",
    unit_price: unitPrice,
    quantity,
    base_quantity: line.base_quantity ?? null,
    discount_percent: discountPercent,
    discount_amount: calc.discountAmount,
    qty_carton: line.qty_carton ?? null,
    carton_unit: line.carton_unit ?? null,
    source_document_id: line.source_document_id ?? null,
    source_line_item_id: line.source_line_item_id ?? null,
    source_section: null,
    source_delivered_qty: line.source_delivered_qty ?? null,
    source_unit_price: line.source_unit_price ?? null,
    image_url: line.image_url ?? null,
    line_total: calc.lineTotal,
    hide_amounts_on_print: line.hide_amounts_on_print === true,
    sort_order: index,
    created_at: now,
  };
}

function buildReferenceDoc(
  quotation: DnPreviewReferenceQuotation,
  input: DnPrintPreviewInput,
  userId: string,
  documentDealId: string | null,
  now: string,
): Document {
  return {
    id: quotation.id,
    user_id: userId,
    deal_id: quotation.deal_id ?? documentDealId,
    customer_id: quotation.customer_id ?? input.customer.id ?? "",
    doc_type: "quotation",
    doc_number: quotation.doc_number ?? null,
    status: quotation.status ?? "sent",
    issue_date: quotation.issue_date ?? "",
    due_date: null,
    vat_registered: input.vatRegistered,
    vat_rate: input.vatRate,
    wht_rate: input.whtRate,
    discount_percent: 0,
    discount_amount: 0,
    subtotal: 0,
    vat_amount: 0,
    total_amount: 0,
    wht_amount: 0,
    net_payable: 0,
    note: null,
    customer_po_number: null,
    dn_so_header: quotation.dn_so_header ?? null,
    task_name: null,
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
    created_at: now,
    updated_at: now,
  };
}

export function buildDnPrintPreviewData(input: DnPrintPreviewInput): PrintDocumentData {
  const formKind: DnPreviewFormKind = input.formKind ?? "deal";
  const isQuotationForm = formKind === "quotation";
  const now = input.now ?? "";
  const documentId = input.documentId || "draft-delivery-note";
  const userId = input.userId || input.clientProfile.user_id || "";
  const referenceQuotation = isQuotationForm ? input.referenceQuotation ?? null : null;

  const lineItems = input.lines.map((line, index) =>
    mapPreviewLineToRecord(line, index, documentId, userId, now),
  );

  // Same tax inputs as the save path: markers carry no goods, and the
  // quotation form always uses 0 document-level discount.
  const documentDiscountPercent = isQuotationForm ? 0 : Number(input.discountPercent) || 0;
  const taxLines = input.taxLines ?? input.lines;
  const tax = calculateTax(
    taxLines
      .filter((line) => !line.isSectionMarker)
      .map((line) => ({
        unit_price: Number(line.unit_price) || 0,
        quantity: Number(line.quantity) || 0,
        discount_percent: Number(line.discount_percent) || 0,
      })),
    input.vatRegistered,
    input.vatRate,
    input.whtRate,
    { discountPercent: documentDiscountPercent },
  );

  const hideAmountsOnPrint = input.amountDisplay === "hidden";
  const isBlankForm = input.amountDisplay === "blank";
  const docNumber = input.docNumberOverride?.trim() || DN_DRAFT_DOC_NUMBER;
  const dealId = input.dealId ?? referenceQuotation?.deal_id ?? null;

  const document: Document = {
    id: documentId,
    user_id: userId,
    deal_id: dealId,
    customer_id: input.customer.id || referenceQuotation?.customer_id || "",
    doc_type: "delivery_note",
    doc_number: docNumber,
    status: "draft",
    issue_date: input.issueDate || "",
    due_date: null,
    vat_registered: input.vatRegistered,
    vat_rate: input.vatRate,
    wht_rate: input.whtRate,
    discount_percent: documentDiscountPercent,
    discount_amount: tax.discountAmount,
    subtotal: tax.subtotal,
    // The from-quotation save path stores vat_amount/wht_amount as 0 and
    // net_payable as the grand total (total_amount already includes VAT).
    vat_amount: isQuotationForm ? 0 : tax.vatAmount,
    total_amount: tax.total,
    wht_amount: isQuotationForm ? 0 : tax.whtAmount,
    net_payable: isQuotationForm ? tax.total : tax.netPayable,
    note: input.note?.trim() ? input.note : null,
    customer_po_number: input.customerPoNumber?.trim() || null,
    // Grouping lives on section-marker lines; the legacy column is cleared.
    dn_so_header: null,
    task_name: input.taskName?.trim() || null,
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
    converted_from_id: referenceQuotation?.id ?? null,
    hide_amounts_on_print: hideAmountsOnPrint,
    is_blank_form: isBlankForm,
    show_full_totals: input.showFullTotals,
    show_dn_variance: false,
    print_font_scale: null,
    print_title_variant: null,
    created_at: now,
    updated_at: now,
  };

  const lineDiscountTotal = lineItems.reduce(
    (sum, item) => sum + (item.discount_amount || 0),
    0,
  );
  const grossSubtotal =
    document.subtotal + (document.discount_amount || 0) + lineDiscountTotal;

  // Mirror the saved-print source-document lookup for the quotation form:
  // every line persisted with `source_document_id = quotation.id` maps to the
  // quotation's ref (number, date, kind = quotation, frozen SO header).
  const lineDeliveryNoteMap: PrintDocumentData["lineDeliveryNoteMap"] = {};
  if (referenceQuotation) {
    const refNumber = referenceQuotation.doc_number || referenceQuotation.id.slice(0, 8);
    const refIssueDate = referenceQuotation.issue_date ?? null;
    const refSoHeader = normalizeSoHeader(referenceQuotation.dn_so_header);
    for (const item of lineItems) {
      if (item.source_document_id === referenceQuotation.id) {
        lineDeliveryNoteMap[item.id] = {
          number: refNumber,
          issue_date: refIssueDate,
          kind: "quotation",
          soHeader: refSoHeader,
        };
      }
    }
  }

  const showInlineDeliveryNotes =
    new Set(Object.values(lineDeliveryNoteMap).map((ref) => ref.number)).size >= 1;

  const clientProfile = prepareClientProfileForPrint(input.clientProfile, "delivery_note");
  const template: HtmlPrintTemplate =
    clientProfile.pdf_template === "classic_v2" ? "classic_v2" : "modern";

  return {
    document,
    lineItems,
    billingNoteInvoices: [],
    receiptInvoices: [],
    invoiceDeliveryNotes: [],
    clientProfile,
    customer: input.customer,
    referenceDoc: referenceQuotation
      ? buildReferenceDoc(referenceQuotation, input, userId, dealId, now)
      : undefined,
    template,
    lineDiscountTotal,
    grossSubtotal,
    lineDeliveryNoteMap,
    showInlineDeliveryNotes,
    isDeliveryNoteSummaryInvoice: false,
    invoiceNumberMap: {},
  };
}

/** Form A line shape (DeliveryNoteFromQuotationForm's DeliveryLine subset). */
export interface QuotationDnPreviewSourceLine {
  id: string;
  item_id?: string | null;
  item_name: string;
  line_note?: string | null;
  item_sku?: string | null;
  item_type?: string | null;
  unit?: string | null;
  unit_price?: number | null;
  quantity?: number | null;
  discount_percent?: number | null;
  hide_amounts_on_print?: boolean;
  isSectionMarker?: boolean;
  image_url?: string | null;
  base_quantity?: number | null;
  qty_carton?: number | null;
  carton_unit?: string | null;
  source?: {
    id: string;
    item_id?: string | null;
    quantity?: number | null;
    unit_price?: number | null;
  } | null;
}

/**
 * Attach the quotation-source fields the from-quotation save path writes on
 * each persisted line, so the preview's grouping / inline reference / header
 * reference match the saved print.
 */
export function mapQuotationDnPreviewLines(
  lines: QuotationDnPreviewSourceLine[],
  quotationId: string,
): DnPreviewLine[] {
  return lines.map((line) => {
    const isMarker = line.isSectionMarker === true;
    const source = isMarker ? null : line.source ?? null;
    return {
      id: line.id,
      item_id: isMarker ? null : line.item_id ?? source?.item_id ?? null,
      item_name: line.item_name,
      line_note: isMarker ? DN_SECTION_TAG : line.line_note ?? null,
      item_sku: isMarker ? null : line.item_sku ?? null,
      item_type: isMarker ? "product" : line.item_type ?? "product",
      unit: isMarker ? "" : line.unit ?? "ชิ้น",
      unit_price: isMarker ? 0 : line.unit_price ?? 0,
      quantity: isMarker ? 0 : line.quantity ?? 0,
      discount_percent: isMarker ? 0 : line.discount_percent ?? 0,
      base_quantity: isMarker ? null : line.base_quantity ?? null,
      qty_carton: isMarker ? null : line.qty_carton ?? null,
      carton_unit: isMarker ? null : line.carton_unit ?? null,
      image_url: isMarker ? null : line.image_url ?? null,
      hide_amounts_on_print: isMarker ? false : line.hide_amounts_on_print === true,
      isSectionMarker: isMarker,
      source_document_id: source ? quotationId : null,
      source_line_item_id: source ? source.id : null,
      source_delivered_qty: source ? Number(source.quantity) || 0 : null,
      source_unit_price: source ? Number(source.unit_price) || 0 : null,
    };
  });
}
