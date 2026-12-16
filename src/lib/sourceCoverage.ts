/**
 * Shared remaining-quantity rules for invoice forms built from source
 * documents (delivery notes / quotations).
 *
 * Active invoice lines can have three shapes:
 *  - detail billing line: `source_line_item_id` set, quantity > 0
 *  - detail-mode group marker: `source_line_item_id` NULL, quantity 0
 *  - reference-mode summary row: `source_line_item_id` NULL, quantity > 0
 *
 * Only detail lines contribute to line-to-line remaining quantities. A
 * positive reference row bills the WHOLE source document, so that source is
 * fully covered (remaining 0 / excluded from billing). Zero-qty markers are
 * ignored and must never mark a source covered.
 */
export const SOURCE_COVERAGE_EPS = 1e-9;

export interface SourceCoverageInvoiceLine {
  document_id: string;
  source_document_id?: string | null;
  source_line_item_id?: string | null;
  quantity?: number | null;
}

export interface SourceCoverageSourceLine {
  id: string;
  quantity?: number | null;
}

export interface SourceCoverageLineResult {
  id: string;
  billedQty: number;
  remaining: number;
}

export interface SourceCoverageResult {
  referenceCovered: boolean;
  byLineId: Map<string, SourceCoverageLineResult>;
  hasBillable: boolean;
}

export function computeSourceCoverage(
  sourceId: string,
  sourceLines: SourceCoverageSourceLine[],
  invoiceLines: SourceCoverageInvoiceLine[],
  activeInvoiceIds: ReadonlySet<string> | readonly string[],
): SourceCoverageResult {
  const activeIds =
    activeInvoiceIds instanceof Set ? activeInvoiceIds : new Set(activeInvoiceIds);

  let referenceCovered = false;
  const billedByLine = new Map<string, number>();

  for (const line of invoiceLines) {
    if (line.source_document_id !== sourceId) continue;
    if (!activeIds.has(line.document_id)) continue;
    const quantity = Number(line.quantity) || 0;

    if (line.source_line_item_id) {
      if (quantity > 0) {
        billedByLine.set(
          line.source_line_item_id,
          (billedByLine.get(line.source_line_item_id) || 0) + quantity,
        );
      }
      continue;
    }

    // Null source_line_item_id: detail group marker (qty 0) or reference-mode
    // summary billing row (positive qty). Only a positive row bills.
    if (quantity > SOURCE_COVERAGE_EPS) referenceCovered = true;
  }

  const byLineId = new Map<string, SourceCoverageLineResult>();
  let hasBillable = false;
  for (const line of sourceLines) {
    const sourceQty = Math.max(0, Number(line.quantity) || 0);
    const billedQty = referenceCovered ? sourceQty : billedByLine.get(line.id) || 0;
    const remaining = referenceCovered
      ? 0
      : Math.max(0, sourceQty - billedQty);
    byLineId.set(line.id, { id: line.id, billedQty, remaining });
    if (remaining > SOURCE_COVERAGE_EPS) hasBillable = true;
  }

  return { referenceCovered, byLineId, hasBillable };
}
