import { useEffect, useState } from "react";
import { getPrintDocumentData, type PrintDocumentData } from "../../../lib/print";
import { PrintExportDocument } from "../../../components/print/PrintExportDocument";
import type { PrintExportTarget } from "../../../lib/printExportRoute";

/**
 * Lean root for the server-side PDF export route
 * (`/documents/:id/print?export=pdf`). It skips the app shell, auth context
 * and workspace bootstrap queries and mounts only the print data loader +
 * export document, so headless Chromium renders with the same DOM/classes as
 * the in-app preview's export branch but without ~15 duplicate queries.
 */
export function PrintExportRoot({ target }: { target: PrintExportTarget }) {
  const [data, setData] = useState<PrintDocumentData | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError("");
    getPrintDocumentData(target.documentId).then(
      (result) => {
        if (!cancelled) setData(result);
      },
      (err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "ไม่สามารถเปิดหน้าแสดงเอกสารได้");
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [target.documentId]);

  if (error) {
    return (
      <div className="print-preview-shell min-h-screen bg-page-bg px-6 py-10">
        <div className="mx-auto max-w-3xl rounded-card border border-line bg-paper p-8">
          <h1 className="text-subtitle font-semibold text-ink-900">ไม่สามารถแสดงเอกสารได้</h1>
          <p className="mt-3 text-body text-ink-600">{error}</p>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="print-preview-shell flex min-h-screen items-center justify-center bg-page-bg">
        <span className="text-label text-ink-500">กำลังเตรียมเอกสาร…</span>
      </div>
    );
  }

  return (
    <PrintExportDocument
      data={data}
      copyTypes={target.copyTypes}
      interleave={target.interleave}
      blankForm={data.document.is_blank_form === true}
      dnAppendix={false}
    />
  );
}
