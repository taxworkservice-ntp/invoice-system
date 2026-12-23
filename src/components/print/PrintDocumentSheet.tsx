import { PrintDocument } from "./PrintDocument";
import { PrintDocumentClassicV2 } from "./PrintDocumentClassicV2";
import type { PrintDocumentData } from "../../lib/print";
import type { PrintSheetEntry } from "../../lib/printSheets";

/**
 * Renders one planned document page with the exact template component and
 * props contract used by `/documents/:id/print`, its export DOM and the live
 * DN preview. Template selection, batch slicing, page numbering and the
 * blank-form flag all come from the shared entry — callers never assemble
 * props themselves.
 */
export function PrintDocumentSheet({
  data,
  entry,
}: {
  data: PrintDocumentData;
  entry: PrintSheetEntry;
}) {
  const { kind, batch } = entry.batch;
  const props = {
    data,
    copyType: entry.copyType,
    pageMode: batch.mode,
    pageIndex: entry.pageIndex,
    totalPages: entry.totalPages,
    batchLineItems: kind === "line_items" ? batch.items : undefined,
    batchBillingNoteInvoices: kind === "billing_invoices" ? batch.items : undefined,
    batchReceiptInvoices: kind === "receipt_invoices" ? batch.items : undefined,
    batchDnReference: kind === "dn_reference" ? batch.items : undefined,
    batchStartIndex: kind === "line_items" ? batch.startIndex : undefined,
    summaryStartIndex: batch.startIndex,
    dnReferenceStartIndex: kind === "dn_reference" ? batch.startIndex : undefined,
    dnReferenceSection: kind === "dn_reference" ? true : undefined,
    blankForm: entry.blankForm,
  };

  return data.template === "classic_v2" ? (
    <PrintDocumentClassicV2 key={entry.key} {...props} />
  ) : (
    <PrintDocument key={entry.key} {...props} />
  );
}
