import type { CopyType } from "../components/print/PrintDocument";
import { PRINT_SHEET_HEIGHT_PX } from "../constants";
import { getPrintBatches, type PrintBatch } from "./printBatches";
import type { PrintDocumentData } from "./print";

/** The draft/blank-form flag every template and paginator must agree on. */
export function isBlankFormDocument(data: PrintDocumentData): boolean {
  return data.document.is_blank_form === true;
}

export interface PrintSheetEntry {
  /** Same stable key the print page used for React reconciliation. */
  key: string;
  copyType: CopyType;
  /** Zero-based batch index (pageIndex is one-based). */
  batchIndex: number;
  pageIndex: number;
  totalPages: number;
  batch: PrintBatch;
  blankForm: boolean;
}

/**
 * One page plan for every renderer: the `/documents/:id/print` preview, the
 * server/export DOM and the live DN step-4 preview all call this. It owns
 * `getPrintBatches`, copy order/interleaving and the `blankForm` agreement so
 * the three paths cannot paginate or label pages differently.
 */
export function buildPrintSheetPlan(
  data: PrintDocumentData,
  options: {
    copyTypes?: CopyType[];
    interleave?: boolean;
    blankForm?: boolean;
  } = {},
): PrintSheetEntry[] {
  const copyTypes = options.copyTypes?.length ? options.copyTypes : (["original"] as CopyType[]);
  const interleave = options.interleave ?? true;
  const blankForm = options.blankForm ?? isBlankFormDocument(data);
  const batches = getPrintBatches(data, blankForm);
  const ordered = interleave
    ? batches.flatMap((_, index) => copyTypes.map((copyType) => ({ copyType, index })))
    : copyTypes.flatMap((copyType) => batches.map((_, index) => ({ copyType, index })));

  return ordered.map(({ copyType, index }) => ({
    key: `${copyType}-p${index}`,
    copyType,
    batchIndex: index,
    pageIndex: index + 1,
    totalPages: batches.length,
    batch: batches[index],
    blankForm,
  }));
}

/**
 * Pages whose rendered sheet exceeds A4 by more than the 2px measurement
 * tolerance. Copies are counted per copy (a copy's sheets carry `print-copy`),
 * matching the print page contract: both copies overflow identically, so a
 * page number is reported once.
 */
export function findOverflowPrintPages(container: ParentNode): number[] {
  const limitPx = PRINT_SHEET_HEIGHT_PX + 2;
  const over: number[] = [];
  const pageOf = new Map<Element, number>();
  const counters = { original: 0, copy: 0 };

  container.querySelectorAll<HTMLElement>(".print-sheet").forEach((sheet) => {
    const isCopy = sheet.classList.contains("print-copy");
    counters[isCopy ? "copy" : "original"] += 1;
    pageOf.set(sheet, counters[isCopy ? "copy" : "original"]);
  });

  container.querySelectorAll<HTMLElement>(".print-sheet").forEach((sheet) => {
    if (sheet.offsetHeight > limitPx) {
      const page = pageOf.get(sheet) ?? 0;
      if (page > 0 && !over.includes(page)) over.push(page);
    }
  });

  over.sort((a, b) => a - b);
  return over;
}

/** Scale a fixed A4 stack down to fit the available width, never up. */
export function fitPrintScale(
  availableWidth: number,
  contentWidth: number,
  contentHeight?: number | null,
): { scale: number; width: number; height: number | null } {
  if (!Number.isFinite(contentWidth) || contentWidth <= 0) {
    return { scale: 1, width: contentWidth, height: contentHeight ?? null };
  }
  const safeAvailable = Math.max(0, availableWidth);
  const scale = Math.min(1, safeAvailable / contentWidth);
  return {
    scale,
    width: contentWidth * scale,
    height: contentHeight == null ? null : contentHeight * scale,
  };
}
