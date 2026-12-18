export type PrintExportCopyType = "original" | "copy";

export interface PrintExportTarget {
  documentId: string;
  copyTypes: PrintExportCopyType[];
  interleave: boolean;
}

/**
 * Detect the server-side PDF render route before the app boots.
 * Matches `/documents/:id/print?export=pdf...` and parses the same options the
 * print page reads (copyTypes / copyType / interleave).
 */
export function parsePrintExportTarget(pathname: string, search: string): PrintExportTarget | null {
  const match = /^\/documents\/([^/]+)\/print\/?$/.exec(pathname);
  if (!match) return null;

  const params = new URLSearchParams(search);
  if (params.get("export") !== "pdf") return null;

  let documentId: string;
  try {
    documentId = decodeURIComponent(match[1]);
  } catch {
    documentId = match[1];
  }

  const copyTypesParam = params.get("copyTypes");
  const copyTypes: PrintExportCopyType[] =
    copyTypesParam === "copy,original"
      ? ["copy", "original"]
      : copyTypesParam === "original,copy"
        ? ["original", "copy"]
        : [params.get("copyType") === "copy" ? "copy" : "original"];

  return {
    documentId,
    copyTypes,
    interleave: params.get("interleave") !== "0",
  };
}

/** Apply the export document classes before the first paint. */
export function applyPrintExportDocumentClasses(): void {
  document.documentElement.classList.add("print-export-document");
  document.body.classList.add("print-export-document");
  document.documentElement.dataset.accentMode = "element";
}
