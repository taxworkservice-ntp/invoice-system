import type { DocumentLineItem, DocumentStatus, DocumentType, Item, ItemType, TaxResult } from "../types";
import { DN_SECTION_TAG } from "./dnGroups";
import {
  cartonSaveQuantities,
  isCartonUnitSelected,
  lineBaseQuantity,
} from "./documentLine";
import { calculateLineAmounts, calculateTax } from "./tax";

export type DnAmountDisplayValue = "full" | "hidden" | "blank";

export interface DealFormTaxLine {
  unit_price: number;
  quantity: number;
  discount_percent?: number;
}

/**
 * The tax calculation used by the standalone deal form for every document type
 * it creates. Shared by the form's live totals and the saved payload builder so
 * the preview and the persisted document can never disagree.
 */
export function calculateDealFormTax({
  lines,
  vatRegistered,
  vatRate,
  whtRate,
  discountPercent,
}: {
  lines: DealFormTaxLine[];
  vatRegistered: boolean;
  vatRate: number;
  whtRate: number;
  discountPercent: number;
}): TaxResult {
  return calculateTax(
    lines.map((line) => ({
      unit_price: line.unit_price,
      quantity: line.quantity,
      discount_percent: line.discount_percent,
    })),
    vatRegistered,
    vatRate,
    whtRate,
    { discountPercent },
  );
}

export interface DealFormLineInput {
  id: string;
  item_id: string | null;
  item_name: string;
  line_note: string;
  item_sku?: string | null;
  item_type: string;
  unit: string;
  unit_price: number;
  quantity: number;
  discount_percent?: number;
  carton_unit?: string | null;
  qty_per_carton?: number | null;
  image_url?: string | null;
  hide_amounts_on_print: boolean;
  isSectionMarker: boolean;
}

/** Mirror of the standalone form's `validItems` filter. */
export function selectDealFormValidLines<T extends Pick<DealFormLineInput, "item_name">>(
  lines: T[],
): T[] {
  return lines.filter((line) => line.item_name.trim());
}

export type DealDocumentPayload = {
  user_id: string;
  deal_id: string | null;
  customer_id: string;
  doc_type: DocumentType;
  doc_number: string | null;
  status: DocumentStatus;
  issue_date: string;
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
  payment_method: null;
  bank_account_id: null;
  paid_at: null;
  amount_received: null;
  note: string | null;
  customer_po_number: string | null;
  task_name: string | null;
  hide_amounts_on_print?: boolean;
  is_blank_form?: boolean;
  show_full_totals?: boolean;
  dn_so_header?: null;
  print_title_variant: string | null;
};

export function buildDealDocumentPayload(input: {
  userId: string;
  dealId: string | null;
  customerId: string;
  docType: DocumentType;
  docNumber: string | null;
  issueDate: string;
  vatRegistered: boolean;
  vatRate: number;
  whtRate: number;
  documentDiscountPercent: number;
  lines: DealFormTaxLine[];
  note: string;
  customerPo: string;
  taskName: string;
  isDeliveryNote: boolean;
  hideAmountsOnPrint?: boolean;
  isBlankForm?: boolean;
  showFullTotals?: boolean;
  printTitleVariant?: string | null;
}): DealDocumentPayload {
  const tax = calculateDealFormTax({
    lines: input.lines,
    vatRegistered: input.vatRegistered,
    vatRate: input.vatRate,
    whtRate: input.whtRate,
    discountPercent: input.documentDiscountPercent,
  });

  return {
    user_id: input.userId,
    deal_id: input.dealId,
    customer_id: input.customerId,
    doc_type: input.docType,
    doc_number: input.docNumber,
    status: "draft",
    issue_date: input.issueDate,
    vat_registered: input.vatRegistered,
    vat_rate: input.vatRate,
    wht_rate: input.whtRate,
    discount_percent: input.documentDiscountPercent,
    discount_amount: tax.discountAmount,
    subtotal: tax.subtotal,
    vat_amount: tax.vatAmount,
    total_amount: tax.total,
    wht_amount: tax.whtAmount,
    net_payable: tax.netPayable,
    payment_method: null,
    bank_account_id: null,
    paid_at: null,
    amount_received: null,
    note: input.note.trim() ? input.note : null,
    customer_po_number: input.customerPo.trim() || null,
    task_name: input.taskName.trim() || null,
    ...(input.isDeliveryNote
      ? {
          hide_amounts_on_print: input.hideAmountsOnPrint === true,
          is_blank_form: input.isBlankForm === true,
          show_full_totals: input.showFullTotals === true,
          dn_so_header: null,
        }
      : {}),
    // Print-only tax-invoice title preset; null elsewhere.
    print_title_variant:
      input.docType === "invoice" && input.vatRegistered ? input.printTitleVariant || null : null,
  };
}

export type DealLineRecord = Omit<
  DocumentLineItem,
  "id" | "document_id" | "user_id" | "source_document_id" | "source_line_item_id" | "source_section" | "source_delivered_qty" | "source_unit_price" | "created_at"
> & {
  document_id?: string;
  user_id?: string;
};

/**
 * Build the exact line rows the standalone form inserts (atomic RPC or plain
 * insert). Pass `documentId` + `userId` once the owning document exists; omit
 * them for the atomic `create_deal_document` RPC payload.
 */
export function buildDealLineRecords(input: {
  lines: DealFormLineInput[];
  documentId?: string | null;
  userId?: string | null;
}): DealLineRecord[] {
  const validItems = selectDealFormValidLines(input.lines);
  const ownership =
    input.documentId && input.userId
      ? { document_id: input.documentId, user_id: input.userId }
      : {};

  return validItems.map((line, idx): DealLineRecord => {
    if (line.isSectionMarker) {
      return {
        ...ownership,
        item_id: null,
        item_name: line.item_name.trim(),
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
        line_total: 0,
        image_url: null,
        hide_amounts_on_print: false,
        sort_order: idx,
      };
    }

    const lineCalc = calculateLineAmounts(line);
    const baseQuantity = lineBaseQuantity(line);
    const soldByCarton = isCartonUnitSelected(line);
    return {
      ...ownership,
      item_id: line.item_id,
      item_name: line.item_name,
      line_note: line.line_note.trim() || null,
      item_sku: line.item_sku || null,
      item_type: line.item_type as ItemType,
      unit: line.unit,
      unit_price: line.unit_price,
      quantity: line.quantity,
      base_quantity: baseQuantity,
      discount_percent: line.discount_percent || 0,
      discount_amount: lineCalc.discountAmount,
      qty_carton: soldByCarton ? line.quantity : null,
      carton_unit: soldByCarton ? line.carton_unit ?? null : null,
      line_total: lineCalc.lineTotal,
      image_url: line.image_url || null,
      hide_amounts_on_print: line.hide_amounts_on_print,
      sort_order: idx,
    };
  });
}

export interface QuotationDnTaxLine {
  isSectionMarker: boolean;
  unit_price: number;
  quantity: number;
  discount_percent?: number;
}

export function calculateQuotationDnTax({
  lines,
  vatRegistered,
  vatRate,
  whtRate,
}: {
  lines: QuotationDnTaxLine[];
  vatRegistered: boolean;
  vatRate: number;
  whtRate: number;
}): TaxResult {
  return calculateTax(
    lines
      .filter((line) => !line.isSectionMarker)
      .map((line) => ({
        unit_price: line.unit_price,
        quantity: line.quantity,
        discount_percent: line.discount_percent || 0,
      })),
    vatRegistered,
    vatRate,
    whtRate,
    { discountPercent: 0 },
  );
}

export interface QuotationDnLineInput {
  id: string;
  item_id?: string | null;
  item_name: string;
  item_sku?: string | null;
  item_type?: string | null;
  unit: string;
  unit_price: number;
  quantity: number;
  discount_percent?: number;
  line_note: string;
  base_quantity: number | null;
  qty_carton?: number | null;
  carton_unit?: string | null;
  hide_amounts_on_print: boolean;
  isSectionMarker: boolean;
  source: {
    id: string;
    item_id?: string | null;
    quantity?: number | null;
    unit_price?: number | null;
    base_quantity?: number | null;
    qty_carton?: number | null;
    carton_unit?: string | null;
  } | null;
}

export type QuotationDnDocumentPayload = {
  user_id: string;
  deal_id: string | null;
  customer_id: string;
  doc_type: "delivery_note";
  doc_number: string | null;
  status: DocumentStatus;
  issue_date: string;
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
  customer_po_number: string | null;
  task_name: string | null;
  dn_so_header: null;
  hide_amounts_on_print: boolean;
  is_blank_form: boolean;
  show_full_totals: boolean;
  converted_from_id: string;
};

export interface QuotationDnDocumentSource {
  id: string;
  deal_id: string | null;
  customer_id: string;
  vat_registered: boolean;
  vat_rate: number;
  wht_rate: number;
}

export function buildQuotationDnDocumentPayload(input: {
  userId: string;
  quotation: QuotationDnDocumentSource;
  docNumber: string | null;
  issueDate: string;
  lines: QuotationDnTaxLine[];
  note: string;
  customerPo: string;
  taskName: string;
  hideAmountsOnPrint: boolean;
  isBlankForm: boolean;
  showFullTotals: boolean;
}): QuotationDnDocumentPayload {
  const tax = calculateQuotationDnTax({
    lines: input.lines,
    vatRegistered: input.quotation.vat_registered ?? false,
    vatRate: input.quotation.vat_rate ?? 7,
    whtRate: input.quotation.wht_rate ?? 0,
  });

  return {
    user_id: input.userId,
    deal_id: input.quotation.deal_id,
    customer_id: input.quotation.customer_id,
    doc_type: "delivery_note",
    doc_number: input.docNumber,
    status: "draft",
    issue_date: input.issueDate,
    vat_registered: input.quotation.vat_registered,
    vat_rate: input.quotation.vat_rate,
    wht_rate: input.quotation.wht_rate,
    discount_percent: 0,
    discount_amount: tax.discountAmount,
    subtotal: tax.subtotal,
    vat_amount: 0,
    total_amount: tax.total,
    wht_amount: 0,
    net_payable: tax.total,
    note: input.note || null,
    customer_po_number: input.customerPo.trim() || null,
    task_name: input.taskName.trim() || null,
    dn_so_header: null,
    hide_amounts_on_print: input.hideAmountsOnPrint,
    is_blank_form: input.isBlankForm,
    show_full_totals: input.showFullTotals,
    converted_from_id: input.quotation.id,
  };
}

export type QuotationDnLineRecord = Omit<DocumentLineItem, "id" | "source_section" | "created_at" | "image_url"> & {
  image_url?: string | null;
};

function round3(value: number) {
  return Math.round(value * 1000) / 1000;
}

function getBaseQuantity(source: QuotationDnLineInput["source"], quantity: number) {
  if (!source?.base_quantity || !source.quantity) return quantity;
  return round3((source.base_quantity / source.quantity) * quantity);
}

export function buildQuotationDnLineRecords(input: {
  lines: QuotationDnLineInput[];
  quotationId: string;
  documentId: string;
  userId: string;
  catalogItems: Array<Pick<Item, "id" | "carton_unit" | "qty_per_carton">>;
}): QuotationDnLineRecord[] {
  return input.lines.map((line, index) => {
    if (line.isSectionMarker) {
      return {
        document_id: input.documentId,
        user_id: input.userId,
        item_id: null,
        item_name: line.item_name.trim(),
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
        line_total: 0,
        source_document_id: null,
        source_line_item_id: null,
        source_delivered_qty: null,
        source_unit_price: null,
        hide_amounts_on_print: false,
        sort_order: index,
      };
    }

    const calc = calculateLineAmounts({
      unit_price: line.unit_price,
      quantity: line.quantity,
      discount_percent: line.discount_percent,
    });

    // Carton lines: the paper shows cartons, stock moves in pieces (shared
    // rule — see src/lib/documentLine.ts). The factor lives on the catalog item.
    const cartonItem = line.item_id
      ? input.catalogItems.find((item) => item.id === line.item_id)
      : null;
    const carton =
      cartonItem?.carton_unit && Number(cartonItem.qty_per_carton) > 0
        ? cartonSaveQuantities({
            quantity: line.quantity,
            unit: line.unit,
            cartonUnit: cartonItem.carton_unit,
            qtyPerCarton: Number(cartonItem.qty_per_carton),
          })
        : null;

    return {
      document_id: input.documentId,
      user_id: input.userId,
      item_id: line.item_id ?? line.source?.item_id ?? null,
      item_name: line.item_name,
      line_note: line.line_note.trim() || null,
      item_sku: line.item_sku ?? null,
      item_type: (line.item_type ?? "product") as ItemType,
      unit: line.unit,
      unit_price: line.unit_price,
      quantity: line.quantity,
      base_quantity: carton
        ? carton.baseQuantity
        : line.source
          ? getBaseQuantity(line.source, line.quantity)
          : line.base_quantity,
      discount_percent: line.discount_percent || 0,
      discount_amount: calc.discountAmount,
      qty_carton: carton
        ? carton.qtyCarton
        : line.source
          ? line.source.qty_carton
            ? line.quantity
            : null
          : line.qty_carton ?? null,
      carton_unit: carton
        ? carton.cartonUnit
        : (line.source?.carton_unit ?? line.carton_unit ?? null),
      line_total: calc.lineTotal,
      source_document_id: line.source ? input.quotationId : null,
      source_line_item_id: line.source ? line.source.id : null,
      source_delivered_qty: line.source ? Number(line.source.quantity) || 0 : null,
      source_unit_price: line.source ? Number(line.source.unit_price) || 0 : null,
      hide_amounts_on_print: line.hide_amounts_on_print,
      sort_order: index,
    };
  });
}
