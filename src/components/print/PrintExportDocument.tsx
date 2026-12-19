import { useEffect } from "react";
import { PrintDocumentSheet } from "./PrintDocumentSheet";
import { PrintErrorBoundary } from "./PrintErrorBoundary";
import { PrintAppendix } from "./PrintAppendix";
import { applyAppendixToData, type PrintDocumentData } from "../../lib/print";
import { buildPrintSheetPlan } from "../../lib/printSheets";
import type { CopyType } from "./PrintDocument";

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
  const entries = buildPrintSheetPlan(data, { copyTypes, interleave, blankForm });
  const { appendix } = applyAppendixToData({
    ...data,
    document: { ...data.document, dn_appendix: dnAppendix },
  });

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
        {entries.map((entry) => (
          <div className="print-export-page" key={entry.key}>
            <PrintDocumentSheet data={data} entry={entry} />
          </div>
        ))}
        {appendix.enabled && (
          <div className="print-export-page">
            <PrintAppendix data={appendix} template={data.template} />
          </div>
        )}
      </PrintErrorBoundary>
    </div>
  );
}
