import { computeSourceCoverage, SOURCE_COVERAGE_EPS } from "./sourceCoverage";

/**
 * Shared coverage rules for quotation / delivery-note sources. Lives in its
 * own module so both the stage deriver (`dealWorkflow`) and the next-step
 * planner (`dealNextStep`) can ask the same question without a cycle.
 */
export interface WorkflowCoverageLine {
  id: string;
  quantity?: number | null;
  source_document_id?: string | null;
  source_line_item_id?: string | null;
}

export interface WorkflowCoverageDoc {
  id: string;
  doc_type: string;
  status: string;
  line_items?: WorkflowCoverageLine[] | null;
}

export interface SourceCoverageState {
  /** False when line items were not loaded yet; callers must stay conservative. */
  known: boolean;
  /** True when some source quantity is still billable/undelivered. */
  remaining: boolean;
}

const ACTIVE_DN_STATUSES = new Set(["sent", "converted", "overdue"]);
const OPEN_SOURCE_STATUSES = new Set(["sent", "overdue", "converted"]);

function activeInvoices(documents: WorkflowCoverageDoc[]): WorkflowCoverageDoc[] {
  return documents.filter(
    (doc) =>
      doc.doc_type === "invoice" && doc.status !== "voided" && doc.status !== "draft",
  );
}

function hasPositiveReferenceInvoiceLine(
  sourceId: string,
  invoices: WorkflowCoverageDoc[],
): boolean {
  return invoices.some((invoice) =>
    (invoice.line_items || []).some(
      (line) =>
        line.source_document_id === sourceId &&
        !line.source_line_item_id &&
        (Number(line.quantity) || 0) > SOURCE_COVERAGE_EPS,
    ),
  );
}

export function getSourceCoverageState(
  doc: WorkflowCoverageDoc,
  documents: WorkflowCoverageDoc[],
): SourceCoverageState {
  if (doc.doc_type !== "quotation" && doc.doc_type !== "delivery_note") {
    return { known: true, remaining: true };
  }
  if (doc.line_items === undefined || doc.line_items === null) {
    // Unknown line items must not resolve a sent source accidentally.
    return { known: false, remaining: true };
  }
  const invoices = activeInvoices(documents);
  const invoiceLinesKnown = invoices.every(
    (invoice) => invoice.line_items !== undefined && invoice.line_items !== null,
  );
  if (!invoiceLinesKnown) return { known: false, remaining: true };

  if (doc.line_items.length === 0) {
    if (hasPositiveReferenceInvoiceLine(doc.id, invoices)) {
      return { known: true, remaining: false };
    }
    if (doc.status === "converted") {
      return { known: true, remaining: false };
    }
    // Legacy/fixture sources without rows keep their open stage until billed.
    return { known: true, remaining: true };
  }

  const activeIds = new Set(invoices.map((invoice) => invoice.id));
  const invoiceLines = invoices.flatMap((invoice) =>
    (invoice.line_items || []).map((line) => ({
      document_id: invoice.id,
      source_document_id: line.source_document_id,
      source_line_item_id: line.source_line_item_id,
      quantity: Number(line.quantity) || 0,
    })),
  );
  const coverage = computeSourceCoverage(
    doc.id,
    doc.line_items.map((line) => ({ id: line.id, quantity: Number(line.quantity) || 0 })),
    invoiceLines,
    activeIds,
  );

  if (doc.doc_type === "quotation") {
    // A quotation can also be fulfilled through delivery notes. Count the
    // delivered quantity on non-voided DNs sourced from each quote line, and
    // compare it with direct invoice coverage so a fully delivered/billed
    // quote resolves while a partial-delivery cascade stays open.
    const deliveredByLine = new Map<string, number>();
    for (const other of documents) {
      if (other.status === "voided") continue;
      if (other.doc_type !== "delivery_note") continue;
      if (!ACTIVE_DN_STATUSES.has(other.status)) continue;
      for (const line of other.line_items || []) {
        if (line.source_document_id !== doc.id || !line.source_line_item_id) continue;
        const qty = Math.max(0, Number(line.quantity) || 0);
        deliveredByLine.set(
          line.source_line_item_id,
          (deliveredByLine.get(line.source_line_item_id) || 0) + qty,
        );
      }
    }
    for (const line of doc.line_items) {
      const quoted = Math.max(0, Number(line.quantity) || 0);
      if (quoted <= SOURCE_COVERAGE_EPS) continue;
      const direct = coverage.byLineId.get(line.id);
      const directCovered = direct ? Math.max(0, quoted - Math.max(0, direct.remaining)) : 0;
      const delivered = deliveredByLine.get(line.id) || 0;
      const covered = Math.max(directCovered, delivered);
      if (covered < quoted - SOURCE_COVERAGE_EPS) {
        return { known: true, remaining: true };
      }
    }
    return { known: true, remaining: false };
  }

  return { known: true, remaining: coverage.hasBillable };
}

/**
 * True when a sent/overdue (or stale-converted) quotation or delivery note is
 * still open for billing/continuation. Unknown line items stay conservative:
 * open sent docs are not resolved; converted docs trust their status.
 */
export function sourceNeedsBilling(
  doc: WorkflowCoverageDoc,
  documents: WorkflowCoverageDoc[],
): boolean {
  if (doc.doc_type !== "quotation" && doc.doc_type !== "delivery_note") return false;
  if (!OPEN_SOURCE_STATUSES.has(doc.status)) return false;
  const state = getSourceCoverageState(doc, documents);
  if (state.known) return state.remaining;
  return doc.status !== "converted";
}
