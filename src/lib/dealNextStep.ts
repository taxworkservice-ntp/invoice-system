import type { DocumentType } from "../types";
import { isDocumentOverdue } from "./dealStatus";
import {
  deriveDealStage,
  getQuotationDeliveryProgress,
  type DealStageInfo,
  type WorkflowDoc,
} from "./dealWorkflow";
import { sourceNeedsBilling } from "./workflowCoverage";

/**
 * Shared, pure deal workflow helpers: document completion, overdue selection
 * and the next-step plan. Both the deal page and Home consume these rules so
 * the lifecycle, queue, overdue banner and next-step cards cannot drift.
 *
 * `line_items` comes from the loaded document detail (RPC or legacy path).
 * `billing_invoice_ids` is the flattened `billing_note_invoices` link list on
 * a billing note document.
 */
export interface DealNextStepDoc extends WorkflowDoc {
  due_date?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  converted_from_id?: string | null;
  billing_invoice_ids?: string[] | null;
}

export interface DealNextStepCapabilities {
  canSendDocumentType: (docType: DocumentType) => boolean;
  canRecordPayments: boolean;
}

export type DealNextStepActionType =
  | "send_draft"
  | "convert"
  | "delivery_from_quote"
  | "invoice_from_dns"
  | "billing"
  | "confirm_receipt"
  | "collect";

export type DealActionVariant =
  | "collect_billing_note"
  | "collect_invoice_shortcut"
  | "collect_partial"
  | "convert_continuation"
  | "convert_shortcut"
  | "delivery_shortcut";

export interface PlannedDealAction<T extends DealNextStepDoc = DealNextStepDoc> {
  type: DealNextStepActionType;
  doc: T;
  label: string;
  danger?: boolean;
  /** For `invoice_from_dns`: every sent delivery note the form preselects. */
  dnIds?: string[];
  /** Semantic role for secondary card copy (shortcut vs full path). */
  variant?: DealActionVariant;
}

export interface SecondaryActionCopy {
  tag?: string;
  consequence?: string;
}

/** Copy for a secondary (non-primary) action card, keyed by semantic role. */
export function getSecondaryActionCopy(variant?: DealActionVariant): SecondaryActionCopy {
  if (variant === "collect_invoice_shortcut") {
    return {
      tag: "ข้ามใบวางบิล",
      consequence: "เก็บเงินตามใบแจ้งหนี้ทีละใบ ไม่มีเอกสารรวมยอด",
    };
  }
  if (variant === "convert_shortcut") {
    return {
      tag: "ข้ามใบส่งของ",
      consequence: "ออกใบแจ้งหนี้โดยไม่บันทึกการส่งของ",
    };
  }
  return {};
}

export interface DealNextStepInput<T extends DealNextStepDoc = DealNextStepDoc> {
  documents: T[];
  manualStage?: string | null;
  /** Optional override date (YYYY-MM-DD) for deterministic tests. */
  today?: string;
  permissions?: DealNextStepCapabilities;
  /** Documents held/billed in another deal: never offered as local actions. */
  unavailableDocIds?: Iterable<string>;
  /** Active billing-note held invoices (Home done-table parity). */
  billingHeldIds?: Iterable<string>;
}

export interface DealNextStepPlan<T extends DealNextStepDoc = DealNextStepDoc> {
  isDone: boolean;
  isOverdue: boolean;
  overdueDocument: T | null;
  latestDocument: T | null;
  stage: DealStageInfo;
  primaryAction: PlannedDealAction<T> | null;
  secondaryAction: PlannedDealAction<T> | null;
  /** Sent delivery notes still awaiting an invoice (non-voided). */
  pendingDns: T[];
}

const RESOLVED_STATUSES = new Set([
  "paid",
  "converted",
  "generated",
  "voided",
  "issued",
]);

/**
 * True when a document no longer needs local follow-up. For quotations and
 * delivery notes the stored `converted` status is not enough on its own:
 * - a `sent`/`overdue` source whose billable quantity is fully covered by
 *   active invoices (or, for a quotation, delivered via DNs) is resolved even
 *   if a legacy/recreated draft-send path never flipped its status;
 * - a stale `converted` source that still has uncovered quantity stays open
 *   for continuation (guards against partial-delivery cascades).
 * Unknown line items never resolve a sent source.
 */
export function isDocWorkflowResolved(
  doc: DealNextStepDoc,
  documents?: DealNextStepDoc[],
): boolean {
  if (doc.doc_type === "quotation" || doc.doc_type === "delivery_note") {
    // `converted` is terminal for local workflows (forms/RPC only accept
    // `sent` sources). Coverage-aware completion applies to open sent docs:
    // a sent source fully covered by active invoices/deliveries resolves even
    // if a legacy draft-send path never flipped its status.
    if (RESOLVED_STATUSES.has(doc.status)) return true;
    if (doc.status !== "sent" && doc.status !== "overdue") return false;
    if (!documents) return false;
    return !sourceNeedsBilling(doc, documents);
  }
  if (RESOLVED_STATUSES.has(doc.status)) return true;
  switch (doc.doc_type) {
    case "invoice":
    case "billing_note":
      return false;
    case "receipt":
    case "credit_note":
    case "debit_note":
      // Drafts are open; every other non-voided status is final (credits/debits
      // are issued, receipts generated/issued/paid).
      return doc.status !== "draft";
    default:
      return false;
  }
}

/**
 * Real closure guard for the deal page (`allDone`): a lone converted document
 * or adjustment note must not close a deal by itself. Home keeps its baseline
 * all-resolved rule via `isDashboardDealDone`.
 */
export function isDealWorkflowComplete(
  documents: DealNextStepDoc[],
  billingHeldIds?: Iterable<string>,
): boolean {
  const nonVoided = documents.filter((doc) => doc.status !== "voided");
  if (nonVoided.length === 0) return false;
  const held = billingHeldIds ? new Set(billingHeldIds) : null;
  const everyResolved = nonVoided.every(
    (doc) =>
      isDocWorkflowResolved(doc, nonVoided) ||
      (doc.status === "in_billing" && Boolean(held?.has(doc.id))),
  );
  if (!everyResolved) return false;
  return nonVoided.some(
    (doc) =>
      doc.status !== "converted" &&
      doc.doc_type !== "credit_note" &&
      doc.doc_type !== "debit_note",
  );
}

/**
 * Home done-table rule: an empty/fully-voided deal is still "done"; otherwise
 * every document must be resolved (lone converted/adjustment deals stay done
 * as in the baseline Home table). Held in_billing invoices count when supplied.
 */
export function isDashboardDealDone(
  documents: DealNextStepDoc[],
  billingHeldIds?: Iterable<string>,
): boolean {
  const nonVoided = documents.filter((doc) => doc.status !== "voided");
  if (nonVoided.length === 0) return true;
  const held = billingHeldIds ? new Set(billingHeldIds) : null;
  return nonVoided.every(
    (doc) =>
      isDocWorkflowResolved(doc, nonVoided) ||
      (doc.status === "in_billing" && Boolean(held?.has(doc.id))),
  );
}

function sortDocsNewestFirst<T extends DealNextStepDoc>(documents: T[]): T[] {
  return [...documents].sort((a, b) => {
    const updated = (b.updated_at || "").localeCompare(a.updated_at || "");
    if (updated !== 0) return updated;
    const created = (b.created_at || "").localeCompare(a.created_at || "");
    if (created !== 0) return created;
    return b.id.localeCompare(a.id);
  });
}

export function getOverdueDocuments<T extends DealNextStepDoc>(
  documents: T[],
  today?: string,
): T[] {
  const nonVoided = documents.filter((doc) => doc.status !== "voided");
  return nonVoided
    .filter(
      (doc) =>
        isDocumentOverdue(doc, today) && !isDocWorkflowResolved(doc, nonVoided),
    )
    .sort((a, b) =>
      (a.due_date || "9999-12-31").localeCompare(b.due_date || "9999-12-31"),
    );
}

export function getOverdueDocument<T extends DealNextStepDoc>(
  documents: T[],
  today?: string,
): T | null {
  return getOverdueDocuments(documents, today)[0] || null;
}

export function getLatestRelevantDocument<T extends DealNextStepDoc>(
  documents: T[],
): T | null {
  const nonVoided = documents.filter((doc) => doc.status !== "voided");
  if (nonVoided.length === 0) return null;
  const unresolved = nonVoided.filter((doc) => !isDocWorkflowResolved(doc, nonVoided));
  const sorted = sortDocsNewestFirst(unresolved.length > 0 ? unresolved : nonVoided);
  const top = sorted[0] || null;
  if (top?.doc_type === "invoice" && top.status === "in_billing") {
    // Saving a draft billing note bumps the held invoice's updated_at after
    // the note's. The note is the real pending draft in that state.
    const draftNotes = sorted.filter(
      (doc) => doc.doc_type === "billing_note" && doc.status === "draft",
    );
    const linkedDraft = draftNotes.find((note) =>
      (note.billing_invoice_ids || []).includes(top.id),
    );
    // Home document rows do not carry billing links: only use an unlinked
    // draft note when it is unambiguous (a single draft billing note).
    const uniqueUnlinkedDraft =
      draftNotes.length === 1 &&
      (!draftNotes[0].billing_invoice_ids || draftNotes[0].billing_invoice_ids.length === 0)
        ? draftNotes[0]
        : undefined;
    const holdingDraft = linkedDraft || uniqueUnlinkedDraft;
    if (holdingDraft) return holdingDraft;
  }
  return top;
}

/** Home + deal page: earliest-due overdue document, else latest relevant. */
export function getMostUrgentDocument<T extends DealNextStepDoc>(
  documents: T[],
  today?: string,
): T | null {
  const overdue = getOverdueDocument(documents, today);
  return overdue || getLatestRelevantDocument(documents);
}

function hasQuotationDeliveryActivity(
  quoteId: string,
  documents: DealNextStepDoc[],
): boolean {
  return documents.some((doc) => {
    if (doc.doc_type !== "delivery_note") return false;
    if (doc.converted_from_id === quoteId) return true;
    return (doc.line_items || []).some((line) => line.source_document_id === quoteId);
  });
}

function sendDraftLabel(doc: DealNextStepDoc): string {
  if (doc.doc_type === "quotation") return "ส่งใบเสนอราคาให้ลูกค้า";
  if (doc.doc_type === "invoice") return "ส่งใบแจ้งหนี้ให้ลูกค้า";
  if (doc.doc_type === "delivery_note") return "บันทึกการส่งของ";
  if (doc.doc_type === "credit_note") return "ออกใบลดหนี้ให้ลูกค้า";
  if (doc.doc_type === "debit_note") return "ออกใบเพิ่มหนี้ให้ลูกค้า";
  return "ส่งใบวางบิลให้ลูกค้า";
}

interface ActionContext<T extends DealNextStepDoc> {
  documents: T[];
  unavailable: Set<string>;
  capabilities: DealNextStepCapabilities;
  today?: string;
  draftBillingNoteFor: Map<string, T>;
}

function actionForDoc<T extends DealNextStepDoc>(
  doc: T,
  ctx: ActionContext<T>,
): PlannedDealAction<T> | null {
  if (ctx.unavailable.has(doc.id)) return null;
  const { capabilities } = ctx;

  if (doc.doc_type === "receipt") {
    if (doc.status !== "draft") return null;
    if (!capabilities.canRecordPayments) return null;
    return { type: "confirm_receipt", doc, label: "ยืนยันการรับเงิน" };
  }

  if (doc.doc_type === "quotation") {
    if (doc.status === "draft") {
      if (!capabilities.canSendDocumentType("quotation")) return null;
      return { type: "send_draft", doc, label: sendDraftLabel(doc) };
    }
    if (doc.status === "sent" || doc.status === "overdue") {
      if (!capabilities.canSendDocumentType("quotation")) return null;
      if (!sourceNeedsBilling(doc, ctx.documents)) return null;
      return hasQuotationDeliveryActivity(doc.id, ctx.documents)
        ? { type: "delivery_from_quote", doc, label: "บันทึกการส่งของ" }
        : { type: "convert", doc, label: "ออกใบแจ้งหนี้ต่อ" };
    }
    return null;
  }

  if (doc.doc_type === "delivery_note") {
    if (doc.status === "draft") {
      if (!capabilities.canSendDocumentType("delivery_note")) return null;
      return { type: "send_draft", doc, label: sendDraftLabel(doc) };
    }
    if (doc.status === "sent" || doc.status === "overdue") {
      if (!capabilities.canSendDocumentType("delivery_note")) return null;
      if (!sourceNeedsBilling(doc, ctx.documents)) return null;
      return {
        type: "invoice_from_dns",
        doc,
        label: "ออกใบแจ้งหนี้จากใบส่งของ",
        dnIds: [doc.id],
      };
    }
    return null;
  }

  if (doc.doc_type === "invoice") {
    if (doc.status === "draft") {
      if (!capabilities.canSendDocumentType("invoice")) return null;
      return { type: "send_draft", doc, label: sendDraftLabel(doc) };
    }
    if (doc.status === "in_billing") {
      const draftNote = ctx.draftBillingNoteFor.get(doc.id);
      if (draftNote && capabilities.canSendDocumentType("billing_note")) {
        return { type: "send_draft", doc: draftNote, label: sendDraftLabel(draftNote) };
      }
      if (capabilities.canRecordPayments) {
        return { type: "billing", doc, label: "ออกใบวางบิล" };
      }
      return null;
    }
    if (doc.status === "sent" || doc.status === "overdue") {
      if (!capabilities.canRecordPayments) return null;
      const overdue =
        doc.status === "overdue" || isDocumentOverdue(doc, ctx.today);
      return {
        type: "billing",
        doc,
        label: overdue ? "เกินกำหนด — ออกใบวางบิล" : "ออกใบวางบิล",
        danger: overdue || undefined,
      };
    }
    if (doc.status === "partially_paid") {
      if (!capabilities.canRecordPayments) return null;
      return {
        type: "collect",
        doc,
        label: "รับชำระเพิ่ม",
        variant: "collect_partial",
      };
    }
    return null;
  }

  if (doc.doc_type === "billing_note") {
    if (doc.status === "draft") {
      if (!capabilities.canSendDocumentType("billing_note")) return null;
      return { type: "send_draft", doc, label: sendDraftLabel(doc) };
    }
    if (doc.status === "sent" || doc.status === "overdue") {
      if (!capabilities.canRecordPayments) return null;
      const overdue =
        doc.status === "overdue" || isDocumentOverdue(doc, ctx.today);
      return {
        type: "collect",
        doc,
        label: overdue ? "เกินกำหนด — บันทึกรับเงิน" : "บันทึกรับเงิน",
        danger: overdue || undefined,
        variant: "collect_billing_note",
      };
    }
    if (doc.status === "partially_paid") {
      if (!capabilities.canRecordPayments) return null;
      return {
        type: "collect",
        doc,
        label: "รับชำระเพิ่ม",
        variant: "collect_partial",
      };
    }
    return null;
  }

  if (doc.doc_type === "credit_note" || doc.doc_type === "debit_note") {
    if (doc.status !== "draft") return null;
    if (!capabilities.canSendDocumentType(doc.doc_type)) return null;
    return { type: "send_draft", doc, label: sendDraftLabel(doc) };
  }

  return null;
}

function pairedAlternativeFor<T extends DealNextStepDoc>(
  primary: PlannedDealAction<T>,
  ctx: ActionContext<T>,
): PlannedDealAction<T> | null {
  const doc = primary.doc;
  if (
    doc.doc_type === "quotation" &&
    (doc.status === "sent" || doc.status === "overdue") &&
    ctx.capabilities.canSendDocumentType("quotation")
  ) {
    if (primary.type === "delivery_from_quote") {
      return {
        type: "convert",
        doc,
        label: "ออกใบแจ้งหนี้โดยไม่บันทึกการส่ง",
        variant: "convert_shortcut",
      };
    }
    if (primary.type === "convert") {
      return {
        type: "delivery_from_quote",
        doc,
        label: "ส่งของก่อน แล้วออกใบแจ้งหนี้ภายหลัง",
        variant: "delivery_shortcut",
      };
    }
  }
  if (
    doc.doc_type === "invoice" &&
    (doc.status === "sent" || doc.status === "overdue") &&
    primary.type === "billing" &&
    ctx.capabilities.canRecordPayments
  ) {
    return {
      type: "collect",
      doc,
      label: "รับเงินโดยไม่ออกใบวางบิล",
      variant: "collect_invoice_shortcut",
    };
  }
  return null;
}

function buildBulkDnAction<T extends DealNextStepDoc>(
  dns: T[],
  capabilities: DealNextStepCapabilities,
): PlannedDealAction<T> | null {
  if (dns.length === 0) return null;
  if (!capabilities.canSendDocumentType("delivery_note")) return null;
  const count = dns.length;
  return {
    type: "invoice_from_dns",
    doc: dns[dns.length - 1],
    label:
      count > 1
        ? `ออกใบแจ้งหนี้จากใบส่งของ ${count} ใบ`
        : "ออกใบแจ้งหนี้จากใบส่งของ",
    dnIds: dns.map((doc) => doc.id),
  };
}

function buildQuotationContinuationAction<T extends DealNextStepDoc>(
  quote: T,
  ctx: ActionContext<T>,
): PlannedDealAction<T> | null {
  if (!ctx.capabilities.canSendDocumentType("quotation")) return null;
  if (quote.status !== "sent" && quote.status !== "overdue") return null;
  if (!sourceNeedsBilling(quote, ctx.documents)) return null;
  return {
    type: "convert",
    doc: quote,
    label: hasQuotationDeliveryActivity(quote.id, ctx.documents)
      ? "ออกใบแจ้งหนี้โดยไม่บันทึกการส่ง"
      : "ออกใบแจ้งหนี้ต่อ",
    variant: "convert_continuation",
  };
}

function sameAction<T extends DealNextStepDoc>(
  a: PlannedDealAction<T>,
  b: PlannedDealAction<T>,
): boolean {
  if (a.type !== b.type) return false;
  if (a.type === "invoice_from_dns") {
    const aIds = a.dnIds || [a.doc.id];
    const bIds = b.dnIds || [b.doc.id];
    return aIds.length === bIds.length && aIds.every((id) => bIds.includes(id));
  }
  return a.doc.id === b.doc.id;
}

function isInvoiceLinkedToNonVoidedBillingNote(
  invoiceId: string,
  documents: DealNextStepDoc[],
): boolean {
  return documents.some(
    (doc) =>
      doc.doc_type === "billing_note" &&
      doc.status !== "voided" &&
      (doc.billing_invoice_ids || []).some((id) => id === invoiceId),
  );
}

const DEFAULT_CAPABILITIES: DealNextStepCapabilities = {
  canSendDocumentType: () => true,
  canRecordPayments: true,
};

export function buildDealNextStepPlan<T extends DealNextStepDoc>(
  input: DealNextStepInput<T>,
): DealNextStepPlan<T> {
  const documents = input.documents;
  const nonVoided = documents.filter((doc) => doc.status !== "voided");
  const unavailable = new Set(input.unavailableDocIds || []);
  const capabilities = input.permissions ?? DEFAULT_CAPABILITIES;
  const today = input.today;

  const overdueDocument = getOverdueDocument(nonVoided, today);
  const isOverdue = overdueDocument !== null;
  const latestDocument = getMostUrgentDocument(nonVoided, today);
  const isDone = isDealWorkflowComplete(nonVoided, input.billingHeldIds);

  const baseStage = deriveDealStage({
    documents: nonVoided,
    latestDocument,
    isDone,
    isOverdue,
    manualStage: null,
  });
  const stage = deriveDealStage({
    documents: nonVoided,
    latestDocument,
    isDone,
    isOverdue,
    manualStage: input.manualStage ?? null,
  });

  const pendingDns = nonVoided.filter(
    (doc) =>
      doc.doc_type === "delivery_note" &&
      (doc.status === "sent" || doc.status === "overdue") &&
      sourceNeedsBilling(doc, nonVoided),
  );
  const availablePendingDns = pendingDns.filter((doc) => !unavailable.has(doc.id));

  const draftBillingNoteFor = new Map<string, T>();
  for (const doc of nonVoided) {
    if (doc.doc_type !== "billing_note" || doc.status !== "draft") continue;
    for (const invoiceId of doc.billing_invoice_ids || []) {
      draftBillingNoteFor.set(invoiceId, doc);
    }
  }

  const ctx: ActionContext<T> = {
    documents: nonVoided,
    unavailable,
    capabilities,
    today,
    draftBillingNoteFor,
  };

  let primaryAction: PlannedDealAction<T> | null = null;
  if (!isDone) {
    const queue = baseStage.queue;
    const tryDoc = (doc: T | null | undefined) => {
      if (!doc) return null;
      const action = actionForDoc(doc, ctx);
      if (!action) return null;
      // Any delivery-note invoice action surfaced as primary bills every
      // billable sent delivery note, so stale headers cannot omit siblings.
      if (action.type === "invoice_from_dns") {
        return buildBulkDnAction(availablePendingDns, capabilities) ?? action;
      }
      return action;
    };

    if (queue === "overdue") {
      for (const doc of getOverdueDocuments(nonVoided, today)) {
        primaryAction = tryDoc(doc);
        if (primaryAction) break;
      }
    }

    if (!primaryAction && queue === "partial") {
      const partiallyPaid = [...nonVoided]
        .reverse()
        .filter((doc) => doc.status === "partially_paid");
      for (const doc of partiallyPaid) {
        primaryAction = tryDoc(doc);
        if (primaryAction) break;
      }
    }

    if (!primaryAction && queue === "wait_invoice") {
      primaryAction = buildBulkDnAction(availablePendingDns, capabilities);
    }

    if (!primaryAction && queue === "wait_collect") {
      const draftReceipts = [...nonVoided]
        .reverse()
        .filter((doc) => doc.doc_type === "receipt" && doc.status === "draft");
      for (const doc of draftReceipts) {
        primaryAction = tryDoc(doc);
        if (primaryAction) break;
      }
      if (!primaryAction) {
        const waitingBillingNotes = [...nonVoided]
          .reverse()
          .filter(
            (doc) =>
              doc.doc_type === "billing_note" &&
              (doc.status === "sent" || doc.status === "overdue"),
          );
        for (const doc of waitingBillingNotes) {
          primaryAction = tryDoc(doc);
          if (primaryAction) break;
        }
      }
    }

    if (!primaryAction && queue === "wait_send") {
      primaryAction = tryDoc(latestDocument);
    }

    if (!primaryAction && queue === "progress") {
      const quoteProgress = getQuotationDeliveryProgress(nonVoided);
      if (quoteProgress) {
        const quotation = [...nonVoided]
          .reverse()
          .find((doc) => doc.doc_type === "quotation");
        if (quotation) primaryAction = tryDoc(quotation);
      }
      if (!primaryAction) primaryAction = tryDoc(latestDocument);
    }

    if (!primaryAction) {
      // Fallback when the stage's nominal target is unavailable (e.g. a
      // document billed in another deal) or permission-restricted: surface any
      // remaining local obligation instead of hiding all work.
      const unresolved = [...nonVoided]
        .reverse()
        .filter((doc) => !isDocWorkflowResolved(doc, nonVoided));
      for (const doc of unresolved) {
        primaryAction = tryDoc(doc);
        if (primaryAction) break;
      }
    }
  }

  let secondaryAction: PlannedDealAction<T> | null = null;
  if (!isDone && primaryAction) {
    const primary = primaryAction as PlannedDealAction<T>;
    const extras: PlannedDealAction<T>[] = [];
    const hasDraftReceipt = nonVoided.some(
      (doc) => doc.doc_type === "receipt" && doc.status === "draft",
    );

    // 1. Draft documents still needing a send/confirm are the most immediate
    //    local obligation — never hide them behind queue extras.
    for (const doc of [...nonVoided].reverse()) {
      if (doc.id === primary.doc.id) continue;
      if (unavailable.has(doc.id)) continue;
      if (doc.status !== "draft") continue;
      const action = actionForDoc(doc, ctx);
      if (!action) continue;
      if (action.type !== "send_draft" && action.type !== "confirm_receipt") continue;
      if (sameAction(action, primary)) continue;
      extras.push(action);
      break;
    }

    // 2. A waiting billing note's collection action must stay reachable even
    //    when a sent DN / rollable quotation also needs attention. While a
    //    draft receipt is awaiting confirmation, the receipt is the payment
    //    path — do not offer a second collection action beside it.
    if (extras.length === 0 && !hasDraftReceipt) {
      const waitingNotes = [...nonVoided]
        .reverse()
        .filter(
          (doc) =>
            doc.doc_type === "billing_note" &&
            (doc.status === "sent" ||
              doc.status === "overdue" ||
              doc.status === "partially_paid"),
        );
      for (const note of waitingNotes) {
        const action = actionForDoc(note, ctx);
        if (!action || action.type !== "collect") continue;
        if (sameAction(action, primary)) continue;
        extras.push(action);
        break;
      }
    }

    // 3. Quotation remainder continuation (also covers a converted quote that
    //    still has billable quantity left).
    if (extras.length === 0) {
      const billableQuotation = [...nonVoided]
        .reverse()
        .find(
          (doc) =>
            doc.doc_type === "quotation" &&
            doc.id !== primary.doc.id &&
            (doc.status === "sent" || doc.status === "overdue") &&
            !unavailable.has(doc.id) &&
            sourceNeedsBilling(doc, nonVoided),
        );
      if (billableQuotation) {
        const quoteAction = buildQuotationContinuationAction(billableQuotation, ctx);
        if (quoteAction && !sameAction(quoteAction, primary)) extras.push(quoteAction);
      }
    }

    const primaryCoversAllDns =
      primary.type === "invoice_from_dns" &&
      availablePendingDns.every((doc) =>
        (primary.dnIds || [primary.doc.id]).includes(doc.id),
      );
    const pendingDnAction =
      availablePendingDns.length > 0 && !primaryCoversAllDns
        ? buildBulkDnAction(availablePendingDns, capabilities)
        : null;

    if (extras.length === 0) {
      const paired = pairedAlternativeFor(primary, ctx);
      if (primary.doc.doc_type === "quotation" && pendingDnAction) {
        // Keep the DN obligation reachable when a quotation leads the stage.
        if (!sameAction(pendingDnAction, primary)) extras.push(pendingDnAction);
      } else if (paired) {
        extras.push(paired);
      } else if (pendingDnAction && !sameAction(pendingDnAction, primary)) {
        // Pending sent/converted-partial delivery notes (bulk invoice action).
        extras.push(pendingDnAction);
      }
    }

    if (extras.length > 0) {
      secondaryAction = extras[0];
    } else {
      for (const doc of [...nonVoided].reverse()) {
        if (doc.id === primary.doc.id) continue;
        if (unavailable.has(doc.id)) continue;
        if (doc.doc_type === "quotation") continue;
        if (doc.doc_type === "delivery_note" && sourceNeedsBilling(doc, nonVoided)) {
          continue;
        }
        if (
          hasDraftReceipt &&
          (doc.doc_type === "invoice" || doc.doc_type === "billing_note")
        ) {
          continue;
        }
        if (
          doc.doc_type === "invoice" &&
          isInvoiceLinkedToNonVoidedBillingNote(doc.id, nonVoided)
        ) {
          continue;
        }
        const action = actionForDoc(doc, ctx);
        if (!action) continue;
        if (sameAction(action, primary)) continue;
        if (primary.type === "billing" && action.type === "billing") continue;
        if (action.type === "invoice_from_dns" && availablePendingDns.length > 0) {
          const bulk = buildBulkDnAction(availablePendingDns, capabilities);
          if (bulk && !sameAction(bulk, primary)) {
            secondaryAction = bulk;
            break;
          }
          continue;
        }
        secondaryAction = action;
        break;
      }
    }
  }

  return {
    isDone,
    isOverdue,
    overdueDocument,
    latestDocument,
    stage,
    primaryAction,
    secondaryAction,
    pendingDns,
  };
}
