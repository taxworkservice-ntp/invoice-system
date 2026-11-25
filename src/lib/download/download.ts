/**
 * Shared helpers for every file download in the app (Download Center,
 * Documents bulk export, reports). Keeping blob/CSV/filename logic here means
 * one implementation instead of the copies that used to live in each page.
 *
 * Document PDF/ZIP names live in `./filename` — that helper is shared with the
 * server so the download and the `Content-Disposition` header never drift.
 */

import { localTodayString } from "../devDate";

/** Trigger a browser download for an in-memory blob. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

function csvCell(value: unknown): string {
  const text = value == null ? "" : String(value);
  // Quote when the value contains a delimiter, quote or newline; double
  // embedded quotes so the file survives Excel/Sheets parsing.
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Build an RFC-4180-safe CSV string (no BOM). */
export function buildCsv(headers: readonly string[], rows: readonly unknown[][]): string {
  const lines = [headers.map(csvCell).join(",")];
  for (const row of rows) lines.push(row.map(csvCell).join(","));
  return lines.join("\r\n");
}

/** CSV blob with a UTF-8 BOM so Thai text opens correctly in Excel. */
export function buildCsvBlob(headers: readonly string[], rows: readonly unknown[][]): Blob {
  return new Blob(["\uFEFF" + buildCsv(headers, rows)], { type: "text/csv;charset=utf-8;" });
}

/** Filesystem/zip-safe filename segment. Keeps Thai characters. */
export function sanitizeFilenamePart(name: string): string {
  return (name || "")
    .replace(/\s+/g, "-")
    .replace(/[^a-zA-Z0-9\u0E00-\u0E7F\-_]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 50);
}

/**
 * `prefix_YYYY-MM-DD.ext`, the naming used across exports. The date is always
 * Bangkok's, matching the document dates — a UTC `toISOString()` slice would
 * label an early-morning export with yesterday's date.
 */
export function datedFilename(prefix: string, extension: string, date: Date = new Date()): string {
  return `${prefix}_${localTodayString(date)}.${extension.replace(/^\./, "")}`;
}
