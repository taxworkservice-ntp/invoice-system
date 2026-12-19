import type { PdfCopyType } from "./pdfBatch";

/** What the Download Center renders for each batch of documents. */
export type DownloadCopySelection = "original" | "copy" | "both";

export const DOWNLOAD_COPY_OPTIONS: ReadonlyArray<{
  key: DownloadCopySelection;
  label: string;
}> = [
  { key: "original", label: "ต้นฉบับ" },
  { key: "copy", label: "สำเนา" },
  { key: "both", label: "ต้นฉบับ + สำเนา" },
];

/** The `copyTypes` payload requested from POST /api/documents/:id/pdf. */
export function copyTypesForSelection(selection: DownloadCopySelection): PdfCopyType[] {
  if (selection === "both") return ["original", "copy"];
  if (selection === "copy") return ["copy"];
  return ["original"];
}

/** Human label shown in the confirm dialog and logs. */
export function copySelectionLabel(selection: DownloadCopySelection): string {
  if (selection === "both") return "ต้นฉบับ + สำเนา";
  if (selection === "copy") return "สำเนา";
  return "ต้นฉบับ";
}

/**
 * Merging many documents into one PDF is only offered for a single-copy
 * selection (original OR copy); the combined original+copy render cannot merge.
 */
export function canMergeSelection(selection: DownloadCopySelection): boolean {
  return selection !== "both";
}
