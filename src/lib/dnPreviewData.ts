import type { ClientProfile, Customer, Document, DocumentLineItem, Item } from "../types";
import {
  assemblePrintablePrintData,
  resolvePrintTemplate,
  type PrintDocumentData,
} from "./print";
import { acceptPrintReference } from "./printReference";
import {
  buildDealDocumentPayload,
  buildDealLineRecords,
  buildQuotationDnDocumentPayload,
  buildQuotationDnLineRecords,
  selectDealFormValidLines,
  type DealFormLineInput,
  type DnAmountDisplayValue,
  type QuotationDnLineInput,
} from "./dnFormPayload";

export const DN_DRAFT_DOC_NUMBER = "ฉบับร่าง";
export const DN_PRINT_PREVIEW_TITLE = "ตัวอย่างใบส่งของ";
export const DN_PRINT_PREVIEW_DRAFT_BADGE = "ฉบับร่าง";
export const DN_PRINT_PREVIEW_CAPTION =
  "ตัวอย่างจากข้อมูลปัจจุบัน ยังไม่บันทึกและไม่ใช้เลขที่เอกสารจริง";
export const DN_PRINT_PREVIEW_HINT =
  'ต้องการแก้ไข? แตะขั้นตอน 1–3 ด้านบน หรือกด "ย้อนกลับ"';

function previewDocument(
  payload: Record<string, unknown>,
  baseline: Document | null | undefined,
  documentId: string,
  now: string,
): Document {
  const base = baseline
    ? { ...baseline }
    : {
        due_date: null,
        payment_detail: null,
        dn_appendix: false,
        wht_certificate_no: null,
        backdated_at: null,
        backdated_by_user_id: null,
        backdated_reason: null,
        voided_at: null,
        voided_reason: null,
        copied_from_id: null,
        converted_from_id: null,
        show_dn_variance: false,
        print_font_scale: null,
      };
  return {
    ...base,
    ...payload,
    id: baseline?.id || documentId,
    created_at: baseline?.created_at || now,
    updated_at: now,
  } as Document;
}

function previewLineItems(
  records: Array<Record<string, unknown>>,
  input: { documentId: string; userId: string; now: string; ids: string[] },
): DocumentLineItem[] {
  return records.map((record, index) => ({
    id: input.ids[index] || `${input.documentId}-line-${index + 1}`,
    document_id: input.documentId,
    user_id: input.userId,
    ...record,
    source_document_id: (record.source_document_id as string | null | undefined) ?? null,
    source_line_item_id: (record.source_line_item_id as string | null | undefined) ?? null,
    source_section: null,
    source_delivered_qty: (record.source_delivered_qty as number | null | undefined) ?? null,
    source_unit_price: (record.source_unit_price as number | null | undefined) ?? null,
    image_url: (record.image_url as string | null | undefined) ?? null,
    created_at: input.now,
  })) as DocumentLineItem[];
}

export interface DealDnPreviewPrintInput {
  clientProfile: ClientProfile;
  customer: Customer;
  userId?: string | null;
  dealId?: string | null;
  documentId?: string | null;
  /** Existing draft row when editing — update semantics preserve unposted cols. */
  baselineDocument?: Document | null;
  /** Resolved reference doc (copied/converted draft) for the saved-print header. */
  referenceDoc?: Document | null;
  docNumberOverride?: string | null;
  issueDate: string;
  vatRegistered: boolean;
  vatRate: number;
  whtRate: number;
  documentDiscountPercent: number;
  amountDisplay: DnAmountDisplayValue;
  showFullTotals: boolean;
  customerPoNumber?: string | null;
  taskName?: string | null;
  note?: string | null;
  /** All form lines, including markers/unnamed (the save builder filters them). */
  lines: DealFormLineInput[];
  now?: string;
}

/**
 * Project the standalone DN form's live state through the exact same payload
 * builders the save path calls, then feed the result through the real print
 * data assembler. Read-only: no Supabase, RPC, document number reservation or
 * PDF work happens here.
 */
export function buildDealDnPreviewPrintData(
  input: DealDnPreviewPrintInput,
): PrintDocumentData {
  const now = input.now ?? "";
  const userId = input.userId || input.clientProfile.user_id || "";
  const documentId = input.baselineDocument?.id || input.documentId || "draft-delivery-note";
  const docNumber = input.docNumberOverride?.trim() || DN_DRAFT_DOC_NUMBER;
  const hideAmountsOnPrint = input.amountDisplay === "hidden";
  const isBlankForm = input.amountDisplay === "blank";

  const payload = buildDealDocumentPayload({
    userId,
    dealId: input.dealId ?? input.baselineDocument?.deal_id ?? null,
    customerId: input.customer.id,
    docType: "delivery_note",
    docNumber,
    issueDate: input.issueDate,
    vatRegistered: input.vatRegistered,
    vatRate: input.vatRate,
    whtRate: input.whtRate,
    documentDiscountPercent: input.documentDiscountPercent,
    lines: input.lines,
    note: input.note ?? "",
    customerPo: input.customerPoNumber ?? "",
    taskName: input.taskName ?? "",
    isDeliveryNote: true,
    hideAmountsOnPrint,
    isBlankForm,
    showFullTotals: input.showFullTotals,
  });

  const records = buildDealLineRecords({
    lines: input.lines,
    documentId,
    userId,
  });
  const lineItems = previewLineItems(records as unknown as Array<Record<string, unknown>>, {
    documentId,
    userId,
    now,
    ids: selectDealFormValidLines(input.lines).map((line) => line.id),
  });
  const document = previewDocument(
    payload as unknown as Record<string, unknown>,
    input.baselineDocument,
    documentId,
    now,
  );

  const base = assemblePrintablePrintData({
    document,
    lineItems,
    customer: input.customer,
    clientProfile: input.clientProfile,
    referenceDoc: acceptPrintReference(document, input.referenceDoc),
    invoiceDeliveryNotes: [],
  });
  return { ...base, template: resolvePrintTemplate(base) };
}

export interface QuotationDnPreviewPrintInput {
  clientProfile: ClientProfile;
  customer: Customer;
  quotation: Document;
  catalogItems: Array<Pick<Item, "id" | "carton_unit" | "qty_per_carton">>;
  userId?: string | null;
  documentId?: string | null;
  baselineDocument?: Document | null;
  docNumberOverride?: string | null;
  issueDate: string;
  amountDisplay: DnAmountDisplayValue;
  showFullTotals: boolean;
  customerPoNumber?: string | null;
  taskName?: string | null;
  note?: string | null;
  /** `selectedLines` from DeliveryNoteFromQuotationForm (qty > 0 or markers). */
  lines: QuotationDnLineInput[];
  now?: string;
}

/**
 * Project the from-quotation DN wizard's live state through the exact same
 * payload builders the save path calls (including its stored-quirk fields and
 * quotation line references), then assemble it through the real print data
 * path. Read-only: no writes, RPCs, document numbers or PDF work.
 */
export function buildQuotationDnPreviewPrintData(
  input: QuotationDnPreviewPrintInput,
): PrintDocumentData {
  const now = input.now ?? "";
  const userId = input.userId || input.clientProfile.user_id || "";
  const documentId = input.baselineDocument?.id || input.documentId || "draft-delivery-note";
  const docNumber = input.docNumberOverride?.trim() || DN_DRAFT_DOC_NUMBER;
  const hideAmountsOnPrint = input.amountDisplay === "hidden";
  const isBlankForm = input.amountDisplay === "blank";

  const payload = buildQuotationDnDocumentPayload({
    userId,
    quotation: input.quotation,
    docNumber,
    issueDate: input.issueDate,
    lines: input.lines,
    note: input.note ?? "",
    customerPo: input.customerPoNumber ?? "",
    taskName: input.taskName ?? "",
    hideAmountsOnPrint,
    isBlankForm,
    showFullTotals: input.showFullTotals,
  });

  const records = buildQuotationDnLineRecords({
    lines: input.lines,
    quotationId: input.quotation.id,
    documentId,
    userId,
    catalogItems: input.catalogItems,
  });
  const lineItems = previewLineItems(records as unknown as Array<Record<string, unknown>>, {
    documentId,
    userId,
    now,
    ids: input.lines.map((line) => line.id),
  });
  const document = previewDocument(
    payload as unknown as Record<string, unknown>,
    input.baselineDocument,
    documentId,
    now,
  );

  const base = assemblePrintablePrintData({
    document,
    lineItems,
    customer: input.customer,
    clientProfile: input.clientProfile,
    referenceDoc: acceptPrintReference(document, input.quotation),
    sourceDocs: [input.quotation],
    invoiceDeliveryNotes: [],
  });
  return { ...base, template: resolvePrintTemplate(base) };
}
