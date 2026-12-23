import type {
  BankAccount,
  BillingNoteInvoice,
  ClientProfile,
  Customer,
  Document,
  DocumentLineItem,
  DocumentType,
  InvoiceDeliveryNote,
  ReceiptInvoice,
} from "../types";
import { getDocumentDetail } from "../hooks/useDocuments";
import { supabase } from "./supabase";

/**
 * Normalize a free-text SO header: blank/whitespace-only collapses to null
 * so every render and pagination predicate agrees on "no header" (empty =
 * today's flat layout, byte-identical).
 */
export function normalizeSoHeader(value: string | null | undefined): string | null {
  const trimmed = String(value || "").trim();
  return trimmed ? trimmed : null;
}

import { isRefSummaryLine } from "./refSummary";
import { resolveSectionSoHeader } from "./dnGroups";
import { acceptPrintReference, getPrintReferenceId } from "./printReference";
import { prepareClientProfileForPrint, resolveHtmlPrintTemplate } from "./printProfile";

// ============================================================
// โหมดอ้างอิง collapse (print-time): each DN group (marker row qty 0 + its
// item lines) prints as ONE line — qty 1, unit ใบ, amounts = group totals.
// Invoice totals are preserved (Σ group totals = Σ lines). Lines outside
// groups pass through.
// ============================================================

export interface RefCollapsibleLine {
  item_name?: string | null;
  line_note?: string | null;
  unit?: string | null;
  quantity?: number | null;
  unit_price?: number | null;
  line_total?: number | null;
  source_document_id?: string | null;
  source_line_item_id?: string | null;
}

export function isDnMarkerLine(line: RefCollapsibleLine): boolean {
  return line.quantity === 0 && !!line.source_document_id && !line.source_line_item_id;
}

export function collapseDeliveryNoteGroups<T extends RefCollapsibleLine>(
  lines: T[],
  markerDate: (marker: T) => string | null,
): T[] {
  if (!lines.some((l) => isDnMarkerLine(l))) return lines;
  const out: T[] = [];
  let group: { marker: T; items: T[] } | null = null;
  const flush = () => {
    if (!group) return;
    const total = Math.round(group.items.reduce((s, l) => s + (Number(l.line_total) || 0), 0) * 100) / 100;
    const date = markerDate(group.marker);
    out.push({
      ...group.marker,
      ref_collapsed: true,
      quantity: 1,
      unit: "ใบ",
      unit_price: total,
      line_total: total,
      source_document_id: null,
      source_line_item_id: null,
      item_name: `${group.marker.item_name || ""}${date ? ` (วันที่ ${date})` : ""}`,
      line_note: null,
    });
    group = null;
  };
  for (const line of lines) {
    if (isDnMarkerLine(line)) {
      flush();
      group = { marker: line, items: [] };
      continue;
    }
    if (group) group.items.push(line);
    else out.push(line);
  }
  flush();
  return out;
}

export type HtmlPrintTemplate = "modern" | "classic_v2";

export interface PrintDocumentData {
  document: Document;
  lineItems: DocumentLineItem[];
  billingNoteInvoices: BillingNoteInvoice[];
  receiptInvoices: ReceiptInvoice[];
  invoiceDeliveryNotes: InvoiceDeliveryNote[];
  clientProfile: ClientProfile;
  customer: Customer;
  referenceDoc?: Document;
  template: HtmlPrintTemplate;
  lineDiscountTotal: number;
  grossSubtotal: number;
  lineDeliveryNoteMap: Record<
    string,
    { number: string; issue_date: string | null; kind?: "delivery_note" | "quotation"; soHeader?: string | null; section?: number | null }
  >;
  showInlineDeliveryNotes: boolean;
  isDeliveryNoteSummaryInvoice: boolean;
  invoiceNumberMap: Record<string, string>;
  receiptOutstanding?: number;
  receiptPaymentNumber?: number;
  receiptCumulativePaid?: number;
  bankAccount?: BankAccount;
  /** True when a receipt's paid rows are shown as its parent billing note. */
  receiptPaidViaBillingNote?: boolean;
}

export interface PrintableDocumentDataBase {
  document: Document;
  lineItems: DocumentLineItem[];
  billingNoteInvoices: BillingNoteInvoice[];
  receiptInvoices: ReceiptInvoice[];
  invoiceDeliveryNotes: InvoiceDeliveryNote[];
  clientProfile: ClientProfile;
  customer: Customer;
  referenceDoc?: Document;
  lineDiscountTotal: number;
  grossSubtotal: number;
  lineDeliveryNoteMap: Record<
    string,
    { number: string; issue_date: string | null; kind?: "delivery_note" | "quotation"; soHeader?: string | null; section?: number | null }
  >;
  showInlineDeliveryNotes: boolean;
  isDeliveryNoteSummaryInvoice: boolean;
  invoiceNumberMap: Record<string, string>;
  receiptOutstanding?: number;
  receiptPaymentNumber?: number;
  receiptCumulativePaid?: number;
  bankAccount?: BankAccount;
  /** True when a receipt's paid rows are shown as its parent billing note. */
  receiptPaidViaBillingNote?: boolean;
}

export interface PrintableSourceDoc {
  id: string;
  doc_number: string | null;
  issue_date: string | null;
  doc_type: DocumentType;
  dn_so_header?: string | null;
}

export interface AssemblePrintablePrintDataInput {
  document: Document;
  lineItems: DocumentLineItem[];
  customer: Customer;
  /** Raw client profile — prepared (proxied images / visibility flags) here. */
  clientProfile: ClientProfile;
  referenceDoc?: Document;
  /** Rows fetched for `lineItems[].source_document_id` outside invoice links. */
  sourceDocs?: PrintableSourceDoc[];
  /** Resolved invoice delivery-note links (empty for delivery notes). */
  invoiceDeliveryNotes?: InvoiceDeliveryNote[];
  parentBillingNote?: Document;
  bankAccount?: BankAccount;
  receiptOutstanding?: number;
  receiptPaymentNumber?: number;
  receiptCumulativePaid?: number;
}

/**
 * The pure decoration step shared by the saved-document print loader and the
 * live delivery-note preview. Given the exact persisted document + line rows
 * (plus the fetched lookups), it derives every field the print templates read:
 * discounts/subtotal, the source-document reference map, inline-DN flags,
 * invoice refs, receipt state and the prepared client profile. Keeping this in
 * one place prevents a second preview data path from drifting from print.
 */
export function assemblePrintablePrintData(
  input: AssemblePrintablePrintDataInput,
): PrintableDocumentDataBase {
  const { document, customer } = input;
  const lineItems = input.lineItems;
  const lineDiscountTotal = lineItems.reduce(
    (sum, item) => sum + (item.discount_amount || 0),
    0,
  );
  const grossSubtotal =
    document.subtotal + (document.discount_amount || 0) + lineDiscountTotal;
  const invoiceDeliveryNotes = input.invoiceDeliveryNotes ?? document.invoice_delivery_notes ?? [];
  const clientProfile = prepareClientProfileForPrint(input.clientProfile, document.doc_type);

  const dnBySourceId = new Map<string, InvoiceDeliveryNote>();
  for (const dn of invoiceDeliveryNotes) {
    dnBySourceId.set(dn.delivery_note_id, dn);
  }

  const sourceDocInfo = new Map<
    string,
    { number: string; issue_date: string | null; kind: "delivery_note" | "quotation"; soHeader?: string | null }
  >();
  for (const sd of input.sourceDocs || []) {
    sourceDocInfo.set(sd.id, {
      number: sd.doc_number || sd.id.slice(0, 8),
      issue_date: sd.issue_date,
      kind: sd.doc_type === "quotation" ? "quotation" : "delivery_note",
      soHeader: normalizeSoHeader(sd.dn_so_header),
    });
  }

  const lineDeliveryNoteMap: Record<
    string,
    { number: string; issue_date: string | null; kind?: "delivery_note" | "quotation"; soHeader?: string | null; section?: number | null }
  > = {};
  for (const item of lineItems) {
    const dn = item.source_document_id
      ? dnBySourceId.get(item.source_document_id)
      : undefined;
    if (dn) {
      const section = item.source_section ?? null;
      lineDeliveryNoteMap[item.id] = {
        number: dn.delivery_note_number,
        issue_date: dn.issue_date,
        kind: "delivery_note",
        // Frozen snapshot from billing time — later DN edits never leak in.
        // Section lines resolve their own entry; the rest keep the whole.
        soHeader: resolveSectionSoHeader(dn.so_header, section),
        section,
      };
    } else {
      const info = item.source_document_id
        ? sourceDocInfo.get(item.source_document_id)
        : undefined;
      if (info) {
        lineDeliveryNoteMap[item.id] = info;
      }
    }
  }
  const summarySourceIds = new Set(
    invoiceDeliveryNotes.map((dn) => dn.delivery_note_id),
  );
  const isDeliveryNoteSummaryInvoice =
    document.doc_type === "invoice" &&
    invoiceDeliveryNotes.length > 0 &&
    lineItems.length === invoiceDeliveryNotes.length &&
    lineItems.every(
      (item) =>
        item.source_document_id &&
        summarySourceIds.has(item.source_document_id) &&
        !item.source_line_item_id,
    );
  const showInlineDeliveryNotes =
    !isDeliveryNoteSummaryInvoice &&
    new Set(Object.values(lineDeliveryNoteMap).map((ref) => ref.number)).size >=
      1;

  const invoiceNumberMap: Record<string, string> = {};
  for (const ri of document.receipt_invoices || []) {
    invoiceNumberMap[ri.invoice_id] = ri.invoice_number;
  }
  for (const bi of document.billing_invoices || []) {
    invoiceNumberMap[bi.invoice_id] = bi.invoice_number;
  }

  // Receipt whose parent is a billing note: show the ใบวางบิล itself as the
  // single paid row — the document the user actually settled against.
  // Applies to drafts and confirmed receipts alike.
  let receiptInvoices = document.receipt_invoices || [];
  let receiptPaidViaBillingNote = false;
  if (document.doc_type === "receipt" && input.parentBillingNote) {
    const bn = input.parentBillingNote;
    receiptPaidViaBillingNote = true;
    receiptInvoices = [
      {
        id: `bn-${bn.id}`,
        receipt_id: document.id,
        invoice_id: bn.id,
        source_billing_note_id: bn.id,
        user_id: document.user_id,
        invoice_number: bn.doc_number || "",
        issue_date: bn.issue_date,
        subtotal: bn.subtotal || 0,
        vat_amount: bn.vat_amount || 0,
        total_amount: bn.total_amount || bn.net_payable || 0,
        paid_amount: document.net_payable || 0,
        created_at: document.created_at || new Date().toISOString(),
      } as ReceiptInvoice,
    ];
  }

  return {
    document,
    lineItems,
    billingNoteInvoices: document.billing_invoices || [],
    receiptInvoices,
    receiptPaidViaBillingNote,
    invoiceDeliveryNotes,
    clientProfile,
    customer,
    referenceDoc: input.referenceDoc,
    lineDiscountTotal,
    grossSubtotal,
    lineDeliveryNoteMap,
    showInlineDeliveryNotes,
    isDeliveryNoteSummaryInvoice,
    invoiceNumberMap,
    receiptOutstanding: input.receiptOutstanding,
    receiptPaymentNumber: input.receiptPaymentNumber,
    receiptCumulativePaid: input.receiptCumulativePaid,
    bankAccount: input.bankAccount,
  };
}

export function resolvePrintTemplate(
  data: Pick<PrintableDocumentDataBase, "clientProfile">,
): HtmlPrintTemplate {
  return resolveHtmlPrintTemplate(data.clientProfile);
}

export async function getPrintableDocumentDataBase(
  documentId: string,
): Promise<PrintableDocumentDataBase> {
  const document = await getDocumentDetail(documentId);
  const customer = document.customer as Customer | undefined;

  if (!customer) {
    throw new Error("Customer data is missing for this document.");
  }

  // These reads depend only on fields already on `document`, so start them now
  // and await them where they are consumed below — overlapping them with the
  // reference / deal-note resolution instead of paying for each round trip
  // serially. (Awaiting later cannot change results: none of them read state
  // that the intervening reads mutate.)
  const clientProfilePromise = supabase
    .from("client_profiles")
    .select("*")
    .eq("user_id", document.user_id)
    .single();

  const bankAccountPromise = document.bank_account_id
    ? supabase
        .from("bank_accounts")
        .select("*")
        .eq("id", document.bank_account_id)
        .single()
    : null;

  // getDocumentDetail already fetched invoice_delivery_notes for invoices
  // (even when empty), so only query here if that field is genuinely absent.
  // This removes the duplicate query that ran for invoices with no linked DNs.
  const invoiceDeliveryNotesPromise =
    document.doc_type === "invoice" && document.invoice_delivery_notes == null
      ? supabase
          .from("invoice_delivery_notes")
          .select("*")
          .eq("invoice_id", documentId)
          .order("issue_date", { ascending: true })
      : null;

  let referenceDoc: Document | undefined;
  let receiptOutstanding: number | undefined;
  let receiptPaymentNumber: number | undefined;
  let receiptCumulativePaid: number | undefined;
  const referenceId = getPrintReferenceId(document);

  // Independent reads start together: reference document + deal documents
  // (the receipt/billing-note path) only depend on fields on `document`.
  const referenceDocPromise = referenceId
    ? supabase.from("documents").select("*").eq("id", referenceId).single()
    : null;
  const dealDocsPromise =
    (document.doc_type === "receipt" || document.doc_type === "billing_note") &&
    document.deal_id
      ? supabase
          .from("documents")
          .select("*")
          .eq("deal_id", document.deal_id)
          .order("created_at", { ascending: true })
      : null;

  if (referenceDocPromise) {
    const { data: referenceData } = await referenceDocPromise;

    if (referenceData) {
      referenceDoc = acceptPrintReference(document, referenceData as Document);
    }
  }

  let lineItems = document.line_items || [];

  // Receipts settled via a billing note reference the ใบวางบิล itself.
  let parentBillingNote: Document | undefined;

  if (dealDocsPromise) {
    const { data: dealDocs } = await dealDocsPromise;

    const docList = (dealDocs || []) as Document[];

    const hasParentRef = Boolean(document.converted_from_id);
    const billingNote = hasParentRef
      ? docList.find((d) => d.id === document.converted_from_id && d.doc_type === "billing_note")
      : document.doc_type === "billing_note"
        ? // Printing a billing note: its own linked invoices are the source,
          // never another (earlier) BN in the same deal.
          document
        : docList.find((d) => d.doc_type === "billing_note");
    if (document.doc_type === "receipt") parentBillingNote = billingNote;
    const sourceInvoice = hasParentRef
      ? docList.find(
          (d) => d.id === document.converted_from_id && d.doc_type === "invoice",
        )
      : docList.find((d) => d.doc_type === "invoice");

    if (billingNote) {
      if (document.doc_type === "receipt") {
        const priorReceipts = docList.filter((doc) => doc.doc_type === "receipt" && doc.converted_from_id === billingNote.id && doc.status !== "voided" && doc.created_at <= document.created_at);
        const receivedForBillingNote = priorReceipts.reduce((sum, receipt) => sum + (receipt.total_amount || (receipt.amount_received || 0) + (receipt.wht_amount || 0)), 0);
        receiptOutstanding = Math.max(0, (billingNote.total_amount || billingNote.net_payable || 0) - receivedForBillingNote);
        receiptPaymentNumber = priorReceipts.length;
        receiptCumulativePaid = receivedForBillingNote;
      }
      const { data: linkedInvoices } = await supabase
        .from("billing_note_invoices")
        .select("invoice_id")
        .eq("billing_note_id", billingNote.id);

      const linkedIds = (linkedInvoices || []).map(
        (r: { invoice_id: string }) => r.invoice_id,
      );

      if (linkedIds.length > 0) {
        // Only receipts reference the billing note — a billing note must not
        // reference itself (it would print its own number as REF. NO.).
        if (document.doc_type === "receipt") referenceDoc = billingNote;

        const { data: allItems } = await supabase
          .from("document_line_items")
          .select("*")
          .in("document_id", linkedIds)
          .order("sort_order", { ascending: true });

        if (allItems && allItems.length > 0) {
          // Ref-summary marker rows (โหมดอ้างอิง headers like "ใบส่งของ DN-…")
          // belong to the invoice's grouped print layout — never to receipts.
          lineItems = (allItems as DocumentLineItem[]).filter((item) => !isRefSummaryLine(item));
        }
      } else {
        if (document.doc_type === "receipt") referenceDoc = billingNote;
        const { data: bnItems } = await supabase
          .from("billing_note_invoices")
          .select("*")
          .eq("billing_note_id", billingNote.id);
        if (bnItems && bnItems.length > 0) {
          lineItems = bnItems as unknown as DocumentLineItem[];
        }
      }
    } else if (sourceInvoice) {
      if (document.doc_type === "receipt") {
        const priorReceipts = docList.filter((doc) => doc.doc_type === "receipt" && doc.converted_from_id === sourceInvoice.id && doc.status !== "voided" && doc.created_at <= document.created_at);
        const receivedForInvoice = priorReceipts.reduce((sum, receipt) => sum + (receipt.total_amount || (receipt.amount_received || 0) + (receipt.wht_amount || 0)), 0);
        receiptOutstanding = Math.max(0, (sourceInvoice.total_amount || sourceInvoice.net_payable || 0) - receivedForInvoice);
        receiptPaymentNumber = priorReceipts.length;
        receiptCumulativePaid = receivedForInvoice;
      }
      referenceDoc = sourceInvoice;
      const { data: invItems } = await supabase
        .from("document_line_items")
        .select("*")
        .eq("document_id", sourceInvoice.id)
        .order("sort_order", { ascending: true });
      if (invItems && invItems.length > 0) {
        // Same: strip ref-summary markers when copying straight from an invoice.
        lineItems = (invItems as DocumentLineItem[]).filter((item) => !isRefSummaryLine(item));
      }
    }
  }

  let invoiceDeliveryNotes = document.invoice_delivery_notes || [];

  if (invoiceDeliveryNotesPromise) {
    const { data: deliveryNotes } = await invoiceDeliveryNotesPromise;
    invoiceDeliveryNotes = (deliveryNotes || []) as InvoiceDeliveryNote[];
  }

  const linkedSourceIds = new Set(
    invoiceDeliveryNotes.map((dn) => dn.delivery_note_id),
  );
  const otherSourceIds = [
    ...new Set(
      lineItems
        .map((item) => item.source_document_id)
        .filter((id): id is string => !!id && !linkedSourceIds.has(id)),
    ),
  ];
  // Source-document metadata is independent of the profile/logo styling —
  // start it before awaiting the already-in-flight profile/bank promises.
  const sourceDocsPromise =
    otherSourceIds.length > 0
      ? supabase
          .from("documents")
          .select("id, doc_number, issue_date, doc_type, dn_so_header")
          .in("id", otherSourceIds)
      : null;

  const { data: clientProfileData, error: clientProfileError } =
    await clientProfilePromise;
  if (clientProfileError || !clientProfileData) {
    throw clientProfileError || new Error("Client profile not found.");
  }
  const rawClientProfile = clientProfileData as ClientProfile;

  let bankAccount: BankAccount | undefined;
  if (bankAccountPromise) {
    const { data: bankAccountData } = await bankAccountPromise;
    if (bankAccountData) {
      bankAccount = bankAccountData as BankAccount;
    }
  }

  let sourceDocs: PrintableSourceDoc[] = [];
  if (sourceDocsPromise) {
    const { data } = await sourceDocsPromise;
    sourceDocs = (data || []) as PrintableSourceDoc[];
  }

  return assemblePrintablePrintData({
    document,
    lineItems,
    customer,
    clientProfile: rawClientProfile,
    referenceDoc,
    sourceDocs,
    invoiceDeliveryNotes,
    parentBillingNote,
    bankAccount,
    receiptOutstanding,
    receiptPaymentNumber,
    receiptCumulativePaid,
  });
}

export async function getPrintDocumentData(
  documentId: string,
): Promise<PrintDocumentData> {
  const baseData = await getPrintableDocumentDataBase(documentId);
  return { ...baseData, template: resolvePrintTemplate(baseData) };
}
