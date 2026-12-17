import { COLLECTION_DOC_TYPES } from "./receivable";

/**
 * Structural subset used by the money math — full Document rows and
 * narrower dashboard picks both satisfy it.
 */
export interface FinancialsDocLike {
  /** Optional but needed to link receipts / billing notes to their source. */
  id?: string;
  status: string;
  doc_type: string;
  total_amount?: number | null;
  vat_amount?: number | null;
  wht_amount?: number | null;
  net_payable?: number | null;
  amount_received?: number | null;
  converted_from_id?: string | null;
  /** Optional links attached to a billing-note row (billing_note_invoices). */
  billing_invoices?: ReadonlyArray<{ invoice_id?: string | null }> | null;
  paid_at?: string | null;
  issue_date?: string | null;
}

export interface DealFinancialSummaryOptions {
  /**
   * Invoice ids covered by an active (non-draft, non-voided) billing note.
   * Callers that load the billing_note_invoices junction pass their ids here
   * so a covered invoice is never counted alongside its billing note, even
   * after the note marks the invoice paid.
   */
  invoiceIdsInBillingNote?: ReadonlySet<string>;
}

export interface DealFinancialSummary {
  /** Aggregated total incl. VAT (ยอดรวม) */
  grossAmount: number;
  /** Aggregated amount before VAT (ยอดก่อน VAT) */
  subtotalBeforeVat: number;
  /** Aggregated VAT amount */
  vatAmount: number;
  /** Aggregated net payable after WHT (ยอดสุทธิตามเอกสาร) */
  netPayable: number;
  /** Cash actually received per receipts / source documents */
  amountReceived: number;
  /** Unpaid portion after adjustments */
  outstanding: number;
  /** Net payable + debit nets − credit nets */
  afterAdjustment: number;
  /** Active credit-note totals incl. VAT */
  creditTotal: number;
  /** Active credit-note totals NET of their own WHT — the real cash effect */
  creditNet: number;
  /** WHT stated on active credit notes (released back to the customer) */
  creditWht: number;
  /** Active debit-note totals incl. VAT */
  debitTotal: number;
  /** Active debit-note totals NET of their own WHT */
  debitNet: number;
  /** WHT stated on active debit notes */
  debitWht: number;
  /** Cash received beyond what remains due (refundable/offsettable) */
  customerCredit: number;
  /** WHT accumulated from actual receipts (proportional) */
  whtAmount: number;
  /** WHT stated on the collection documents (or fallback reference doc) */
  expectedWhtAmount: number;
  /** Primary collection doc_type the amounts come from (null = no documents) */
  sourceDocType: string | null;
  /** A real collection document exists (billing note / invoice) */
  hasCollectionDoc: boolean;
  receiptCount: number;
}

const RECEIPT_STATUSES = ["generated", "issued", "paid"];
const ADJUSTMENT_STATUSES_EXCLUDED = ["draft"];
const NON_COLLECTION_STATUSES = ["draft", "voided"];

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function moneySum(docs: FinancialsDocLike[], pick: (doc: FinancialsDocLike) => number): number {
  return round2(docs.reduce((sum, doc) => sum + pick(doc), 0));
}

/**
 * Order-independent money reconciliation for a deal.
 *
 *   due after adjustment = net payable + debits − credits
 *   outstanding          = unpaid portion of that
 *   customer credit      = cash received beyond it (e.g. a credit note
 *                          issued against a fully-paid invoice)
 *
 * All active collection documents of the deal are aggregated: voided and
 * draft collection rows are ignored, and an invoice held by an active billing
 * note is counted through that note instead of twice. A non-voided fallback
 * document (including a draft invoice / billing note) still supplies reference
 * amounts when no active collection document exists, but never sets
 * `hasCollectionDoc` or produces outstanding. Receipts and source-document
 * `amount_received` values are reconciled per coherent source (max, not sum)
 * so mirrored data is not double-counted while mixed payment paths still add
 * up.
 *
 * Callers may pass every document of the deal; voided rows are ignored here.
 * `fallbackSource` is the deal's display-amount document used when no active
 * collection document exists yet.
 */
export function computeDealFinancialSummary(
  documents: FinancialsDocLike[],
  fallbackSource?: FinancialsDocLike | null,
  options: DealFinancialSummaryOptions = {},
): DealFinancialSummary {
  const active = documents.filter((doc) => doc.status !== "voided");
  const receipts = active.filter(
    (doc) => doc.doc_type === "receipt" && RECEIPT_STATUSES.includes(doc.status),
  );
  const receiptSourceIds = new Set<string>();
  for (const receipt of receipts) {
    if (receipt.converted_from_id) receiptSourceIds.add(receipt.converted_from_id);
  }

  const collectionCandidates = active.filter(
    (doc) =>
      (COLLECTION_DOC_TYPES as readonly string[]).includes(doc.doc_type) &&
      !NON_COLLECTION_STATUSES.includes(doc.status),
  );
  const activeBillingNotes = collectionCandidates.filter(
    (doc) => doc.doc_type === "billing_note",
  );

  const invoiceIdsInBillingNote = new Set<string>();
  for (const id of options.invoiceIdsInBillingNote || []) {
    if (id) invoiceIdsInBillingNote.add(id);
  }
  for (const note of activeBillingNotes) {
    for (const link of note.billing_invoices || []) {
      if (link?.invoice_id) invoiceIdsInBillingNote.add(link.invoice_id);
    }
  }

  const hasActiveBillingNote = activeBillingNotes.length > 0;
  const isCoveredInvoice = (doc: FinancialsDocLike): boolean => {
    if (doc.doc_type !== "invoice") return false;
    if (doc.id && invoiceIdsInBillingNote.has(doc.id)) return true;
    if (!hasActiveBillingNote) return false;
    // Status fallback for callers without the junction links: a billing note
    // flips its invoices to in_billing (sent note) or paid without touching
    // their amount_received (paid note). An unrelated sent/partially paid
    // invoice alongside a note stays counted.
    if (doc.status === "in_billing") return true;
    if (
      doc.status === "paid" &&
      !(Number(doc.amount_received) > 0) &&
      !(doc.id && receiptSourceIds.has(doc.id))
    ) {
      return true;
    }
    return false;
  };
  const collectionDocs = collectionCandidates.filter((doc) => !isCoveredInvoice(doc));

  const creditNoteDocs = active.filter(
    (doc) => doc.doc_type === "credit_note" && !ADJUSTMENT_STATUSES_EXCLUDED.includes(doc.status),
  );
  const debitNoteDocs = active.filter(
    (doc) => doc.doc_type === "debit_note" && !ADJUSTMENT_STATUSES_EXCLUDED.includes(doc.status),
  );
  const creditTotal = moneySum(creditNoteDocs, (d) => d.total_amount || 0);
  const creditNet = moneySum(creditNoteDocs, (d) => d.net_payable || 0);
  const creditWht = moneySum(creditNoteDocs, (d) => d.wht_amount || 0);
  const debitTotal = moneySum(debitNoteDocs, (d) => d.total_amount || 0);
  const debitNet = moneySum(debitNoteDocs, (d) => d.net_payable || 0);
  const debitWht = moneySum(debitNoteDocs, (d) => d.wht_amount || 0);

  const fallback = fallbackSource && fallbackSource.status !== "voided" ? fallbackSource : null;
  const amountDocs = collectionDocs.length > 0 ? collectionDocs : fallback ? [fallback] : [];

  const grossAmount = moneySum(amountDocs, (d) => d.total_amount || 0);
  const vatAmount = moneySum(amountDocs, (d) => d.vat_amount || 0);
  const subtotalBeforeVat = round2(
    amountDocs.reduce((sum, d) => sum + ((d.total_amount || 0) - (d.vat_amount || 0)), 0),
  );
  const netPayable = moneySum(amountDocs, (d) => d.net_payable || 0);
  const expectedWhtAmount = moneySum(amountDocs, (d) => d.wht_amount || 0);

  const sourceDocType =
    collectionDocs.find((d) => d.doc_type === "billing_note")?.doc_type ??
    collectionDocs.find((d) => d.doc_type === "invoice")?.doc_type ??
    collectionDocs[0]?.doc_type ??
    fallback?.doc_type ??
    null;

  // Group receipts with the source document they pay (converted_from_id).
  // Within a group receipt and source totals mirror the same cash, so take
  // max; across groups sum. Unlinked receipts are reconciled the same way
  // against source documents that have no linked receipt.
  const groups = new Map<string, { sourceReceived: number; receiptReceived: number; receiptCount: number }>();
  for (const doc of collectionDocs) {
    if (!doc.id) continue;
    const group = groups.get(doc.id);
    if (group) {
      group.sourceReceived += Number(doc.amount_received) || 0;
    } else {
      groups.set(doc.id, {
        sourceReceived: Number(doc.amount_received) || 0,
        receiptReceived: 0,
        receiptCount: 0,
      });
    }
  }
  let unlinkedSourceReceived = 0;
  for (const doc of collectionDocs) {
    if (!doc.id) unlinkedSourceReceived += Number(doc.amount_received) || 0;
  }
  let unlinkedReceiptReceived = 0;
  for (const receipt of receipts) {
    const amount = Number(receipt.amount_received) || 0;
    const group = receipt.converted_from_id ? groups.get(receipt.converted_from_id) : undefined;
    if (group) {
      group.receiptReceived += amount;
      group.receiptCount += 1;
    } else {
      unlinkedReceiptReceived += amount;
    }
  }
  let groupedReceived = 0;
  for (const group of groups.values()) {
    if (group.receiptCount > 0) {
      groupedReceived += Math.max(group.sourceReceived, group.receiptReceived);
    } else {
      unlinkedSourceReceived += group.sourceReceived;
    }
  }
  const amountReceived = round2(
    groupedReceived + Math.max(unlinkedReceiptReceived, unlinkedSourceReceived),
  );

  // Recalculate accumulated WHT proportionally from the aggregated documents
  // and collected amount so legacy receipts do not distort the summary.
  let whtAmount = 0;
  if (expectedWhtAmount > 0 && netPayable > 0 && Number.isFinite(amountReceived)) {
    const proportional = round2((expectedWhtAmount * amountReceived) / netPayable);
    if (Number.isFinite(proportional)) {
      whtAmount = Math.min(expectedWhtAmount, Math.max(0, proportional));
    }
  }

  // Adjustment notes are reconciled on their NET amounts (gross incl. VAT
  // minus the WHT they release), matching the invoice's net basis:
  //   a CN of gross 139,100 with WHT 3,900 reduces the due by 135,200.
  const afterAdjustment = round2(netPayable + debitNet - creditNet);
  const hasCollectionDoc = collectionDocs.length > 0;
  // Reference-only amounts (fallback quotation / draft document) are display
  // figures, not a receivable: nothing is outstanding until a collection
  // document is active.
  const dueAfterAdjustment = hasCollectionDoc ? Math.max(0, afterAdjustment) : 0;
  const outstanding = Math.max(0, round2(dueAfterAdjustment - amountReceived));
  const customerCredit = Math.max(0, round2(amountReceived - dueAfterAdjustment));

  return {
    grossAmount,
    subtotalBeforeVat,
    vatAmount,
    netPayable,
    amountReceived,
    outstanding,
    afterAdjustment,
    creditTotal,
    creditNet,
    creditWht,
    debitTotal,
    debitNet,
    debitWht,
    customerCredit,
    whtAmount,
    expectedWhtAmount,
    sourceDocType,
    hasCollectionDoc,
    receiptCount: receipts.length,
  };
}

/**
 * The document shown as the "last payment" on a completed deal's success
 * card: billing note > invoice > receipt, newest paid/issue date first.
 * Partially paid documents are eligible too, though a completed deal normally
 * has none.
 */
export function pickDealLastPaidDocument<T extends FinancialsDocLike>(documents: T[]): T | null {
  const eligible = documents
    .filter((doc) => {
      if (doc.status === "voided") return false;
      if (["quotation", "delivery_note", "credit_note"].includes(doc.doc_type)) return false;
      return ["paid", "generated", "issued", "partially_paid"].includes(doc.status);
    })
    .sort((a, b) => {
      const priority = (doc: T) =>
        doc.doc_type === "billing_note"
          ? 1
          : doc.doc_type === "invoice"
            ? 3
            : doc.doc_type === "receipt"
              ? 4
              : 5;
      const pa = priority(a);
      const pb = priority(b);
      if (pa !== pb) return pa - pb;
      const da = a.paid_at || a.issue_date || "";
      const db = b.paid_at || b.issue_date || "";
      return db.localeCompare(da);
    });
  return eligible[0] || null;
}

/**
 * Success-card totals for a completed deal. `totalCollected` comes from the
 * unified financial summary (all active collection docs/receipts, without
 * double counting); `lastPaid` and `docCount` keep their display semantics.
 */
export function computeDealCompletionStats<T extends FinancialsDocLike>(
  documents: T[],
  summary: Pick<DealFinancialSummary, "amountReceived">,
): { totalCollected: number; lastPaid: T | null; docCount: number } {
  const nonVoided = documents.filter((doc) => doc.status !== "voided");
  return {
    totalCollected: summary.amountReceived,
    lastPaid: pickDealLastPaidDocument(nonVoided),
    docCount: nonVoided.length,
  };
}

export type FinancialSummaryBadgeTone = "neutral" | "warning" | "success" | "info";

/**
 * Deal-page financial summary badge. No collection document yet (quotation /
 * delivery note only) must never read as "paid in full" — it stays neutral.
 * Once a collection document exists, an outstanding balance is amber; green
 * ("received in full") requires actual money received, so an invoice wiped out
 * by a full credit note / adjustment with no receipt reads as blue "settled
 * per documents" instead.
 */
export function getFinancialSummaryBadge(
  summary: Pick<DealFinancialSummary, "hasCollectionDoc" | "outstanding" | "amountReceived">,
): { label: string; tone: FinancialSummaryBadgeTone } {
  if (!summary.hasCollectionDoc) {
    return { label: "ยังไม่มีเอกสารเรียกเก็บ", tone: "neutral" };
  }
  if (summary.outstanding > 0) {
    return { label: "ยังมียอดค้าง", tone: "warning" };
  }
  if (summary.amountReceived <= 0) {
    return { label: "ครบตามเอกสาร", tone: "info" };
  }
  return { label: "รับครบแล้ว", tone: "success" };
}
