export type PrintExportCopyType = "original" | "copy";

export interface PrintExportTarget {
  documentId: string;
  copyTypes: PrintExportCopyType[];
  interleave: boolean;
}

/**
 * Parse the copy variants from an export query string. Shared by the boot-time
 * export route detector and the print preview page so both read the exact same
 * payload the renderer sends: single `copyTypes=copy|original` values, both
 * two-item permutations, and the legacy `copyType=copy` fallback.
 */
export function parseCopyTypesParam(params: URLSearchParams): PrintExportCopyType[] {
  const raw = params.get("copyTypes");
  if (raw) {
    const parsed = raw
      .split(",")
      .map((part) => part.trim())
      .filter((part): part is PrintExportCopyType => part === "original" || part === "copy");
    if (parsed.length > 0) return parsed.slice(0, 2);
  }
  return [params.get("copyType") === "copy" ? "copy" : "original"];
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

  return {
    documentId,
    copyTypes: parseCopyTypesParam(params),
    interleave: params.get("interleave") !== "0",
  };
}

/** Apply the export document classes before the first paint. */
export function applyPrintExportDocumentClasses(): void {
  document.documentElement.classList.add("print-export-document");
  document.body.classList.add("print-export-document");
  document.documentElement.dataset.accentMode = "element";
}
