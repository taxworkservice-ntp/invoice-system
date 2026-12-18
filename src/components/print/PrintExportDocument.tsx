import { useEffect } from "react";
import { PrintDocument, type CopyType } from "./PrintDocument";
import { PrintDocumentClassicV2 } from "./PrintDocumentClassicV2";
import { PrintErrorBoundary } from "./PrintErrorBoundary";
import { PrintAppendix } from "./PrintAppendix";
import { applyAppendixToData, type PrintDocumentData } from "../../lib/print";
import { getPrintBatches } from "../../lib/printBatches";

const READY_ASSET_CAP_MS = 5000;

function waitForFonts(capMs: number): Promise<void> {
  const ready = document.fonts?.ready;
  if (!ready) return Promise.resolve();
  return Promise.race([
    ready.then(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, capMs)),
  ]);
}

function waitForPendingImages(capMs: number): Promise<void> {
  const pending = Array.from(document.images).filter((img) => !img.complete);
  if (pending.length === 0) return Promise.resolve();
  return Promise.race([
    Promise.all(
      pending.map(
        (img) =>
          new Promise<void>((resolve) => {
            img.addEventListener("load", () => resolve(), { once: true });
            img.addEventListener("error", () => resolve(), { once: true });
          }),
      ),
    ).then(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, capMs)),
  ]);
}

/**
 * The print page's PDF export body. Shared by the lean export root (used by
 * the server-side renderer) and the full print preview page's export branch
 * so both render the exact same DOM, classes and styles.
 *
 * Marks `html[data-print-ready="true"]` once fonts + images have settled so
 * the handler can wait on an explicit signal (it still has a robust fallback).
 */
export function PrintExportDocument({
  data,
  copyTypes,
  interleave,
  blankForm = false,
  dnAppendix = data.document.dn_appendix,
}: {
  data: PrintDocumentData;
  copyTypes: CopyType[];
  interleave: boolean;
  blankForm?: boolean;
  dnAppendix?: boolean;
}) {
  const batches = getPrintBatches(data, blankForm);
  const { appendix } = applyAppendixToData({
    ...data,
    document: { ...data.document, dn_appendix: dnAppendix },
  });
  // Two-copy page order (interleave=false restores the legacy layout where
  // each copy prints complete first). Default interleaves page-by-page
  // (original p1, copy p1, …) so page pairs stay together; copyTypes order
  // still decides which copy leads each pair, and page numbers stay per-copy
  // (หน้า i/N of that copy), not per-PDF.
  const pagePlan = interleave
    ? batches.flatMap((_, i) => copyTypes.map((type) => ({ type, index: i })))
    : copyTypes.flatMap((type) => batches.map((_, i) => ({ type, index: i })));

  useEffect(() => {
    let cancelled = false;
    const root = document.documentElement;
    root.classList.add("print-export-document");
    document.body.classList.add("print-export-document");
    root.dataset.accentMode = "element";

    const markReady = async () => {
      try {
        // Bound both assets so a never-settling font/image can still mark
        // readiness (the handler also has its own deadline guard).
        await Promise.all([
          waitForFonts(READY_ASSET_CAP_MS),
          waitForPendingImages(READY_ASSET_CAP_MS),
        ]);
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      } finally {
        if (!cancelled) root.dataset.printReady = "true";
      }
    };
    void markReady();

    return () => {
      cancelled = true;
      delete root.dataset.printReady;
      root.classList.remove("print-export-document");
      document.body.classList.remove("print-export-document");
      delete root.dataset.accentMode;
    };
  }, [data]);

  return (
    <div className="print-export-stack" data-print-export="true">
      <PrintErrorBoundary
        onError={(err) => {
          // The PDF renderer collects console errors into its render log, so
          // a crashed sheet shows up there instead of as a mystery blank page
          // in the downloaded file.
          console.error("[print] export render failed", err);
        }}
      >
        {pagePlan.map(({ type, index: i }) => {
          const { kind, batch } = batches[i];
          return (
            <div className="print-export-page" key={`${type}-p${i}`}>
              {data.template === "classic_v2" ? (
                <PrintDocumentClassicV2
                  data={data}
                  copyType={type}
                  pageMode={batch.mode}
                  pageIndex={i + 1}
                  totalPages={batches.length}
                  batchLineItems={kind === "line_items" ? batch.items : undefined}
                  batchBillingNoteInvoices={kind === "billing_invoices" ? batch.items : undefined}
                  batchReceiptInvoices={kind === "receipt_invoices" ? batch.items : undefined}
                  batchStartIndex={kind === "line_items" ? batch.startIndex : undefined}
                  summaryStartIndex={batch.startIndex}
                  blankForm={blankForm}
                />
              ) : (
                <PrintDocument
                  data={data}
                  copyType={type}
                  pageMode={batch.mode}
                  pageIndex={i + 1}
                  totalPages={batches.length}
                  batchLineItems={kind === "line_items" ? batch.items : undefined}
                  batchBillingNoteInvoices={kind === "billing_invoices" ? batch.items : undefined}
                  batchReceiptInvoices={kind === "receipt_invoices" ? batch.items : undefined}
                  summaryStartIndex={batch.startIndex}
                  blankForm={blankForm}
                />
              )}
            </div>
          );
        })}
        {appendix.enabled && (
          <div className="print-export-page">
            <PrintAppendix data={appendix} template={data.template} />
          </div>
        )}
      </PrintErrorBoundary>
    </div>
  );
}
