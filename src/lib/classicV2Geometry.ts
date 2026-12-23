import { PRINT_SHEET_HEIGHT_MM, PRINT_SHEET_PADDING_Y_MM } from "../constants";
import type { DocumentType } from "../types";
import { estimateDnReferenceTableHeightMm } from "./printRowHeight";

/**
 * Classic V2 measured fixed-block geometry.
 *
 * The old reserve model grew four fixed blocks by linear coefficients
 * (`FONT_SCALE_SECTION_RESERVE_MM`) that under-estimated the real rendered
 * growth — at 1.4× a 4-line invoice/credit/receipt still passed the single-page
 * budget and rendered taller than A4 (the PDF clipped the signature band).
 *
 * These tables are measured from the real Classic V2 template in Chrome at
 * scales 1.0 / 1.2 / 1.4 / 1.6 / 1.8 (`scripts/print-fixed-block-measure.mjs`),
 * rounded up to 0.1mm. `FIXED_BLOCK_SAFETY_MM` adds rasterisation margin on
 * top. The paginator takes the tighter of this measured budget and the legacy
 * calibrated capacity budget, so default-scale page counts stay stable while
 * large scales can only ever break earlier — never clip.
 *
 * Scales:
 *   1.0 = 7.5pt (ปกติ)   1.2 = 9pt   1.4 = 10.5pt
 *   1.6 = 12pt           1.8 = 13.5pt (the 13pt preset is 1.733×)
 */
export const CLASSIC_V2_CONTENT_BOX_MM =
  PRINT_SHEET_HEIGHT_MM - PRINT_SHEET_PADDING_Y_MM * 2;
export const CLASSIC_V2_FIXED_SAFETY_MM = 2.5;

const SCALE_POINTS = [1, 1.2, 1.4, 1.6, 1.8] as const;

export type ClassicV2FontScales = {
  header: number;
  /** Company block (name/address/meta) scale — falls back to `header`. */
  header_company?: number;
  /** Document title + copy badge scale — falls back to `header`. */
  header_title?: number;
  /** Info band (doc no/date/customer/meta table) scale — falls back to `header`. */
  header_info?: number;
  /** Item description (names/notes) scale — drives row heights. */
  items: number;
  /** Numeric column scale — falls back to `items` when unset. */
  num?: number;
  /** Table head scale — falls back to `items` when unset. */
  thead?: number;
  totals: number;
  /** Grand/net totals rows scale — falls back to `totals`. */
  totals_net?: number;
  /** PAYMENT section in the terms column — falls back to `totals`. */
  payment?: number;
  /** Closing-terms list scale — falls back to `footer`. */
  terms?: number;
  footer: number;
  /** English sub-label slot (`--classic-fs-en`) — falls back to `header`. */
  en?: number;
};

export type NormalizedClassicV2FontScales = Required<ClassicV2FontScales> & {
  /** Max of the header block's scales (header + company/title/info). */
  headerBlock: number;
  /** Max of the totals block's scales (totals + net/payment). */
  totalsBlock: number;
};

export function normalizeClassicV2FontScales(
  fontScale: number | ClassicV2FontScales,
): NormalizedClassicV2FontScales {
  if (typeof fontScale === "number") {
    return {
      header: fontScale,
      header_company: fontScale,
      header_title: fontScale,
      header_info: fontScale,
      items: fontScale,
      num: fontScale,
      thead: fontScale,
      totals: fontScale,
      totals_net: fontScale,
      payment: fontScale,
      footer: fontScale,
      terms: fontScale,
      en: fontScale,
      headerBlock: fontScale,
      totalsBlock: fontScale,
    };
  }
  const header = fontScale.header;
  const headerCompany = fontScale.header_company ?? header;
  const headerTitle = fontScale.header_title ?? header;
  const headerInfo = fontScale.header_info ?? header;
  const totals = fontScale.totals;
  const totalsNet = fontScale.totals_net ?? totals;
  const payment = fontScale.payment ?? totals;
  const footer = fontScale.footer;
  const terms = fontScale.terms ?? footer;
  const en = fontScale.en ?? header;
  return {
    header,
    header_company: headerCompany,
    header_title: headerTitle,
    header_info: headerInfo,
    items: fontScale.items,
    num: fontScale.num ?? fontScale.items,
    thead: fontScale.thead ?? fontScale.items,
    totals,
    totals_net: totalsNet,
    payment,
    footer,
    terms,
    en,
    headerBlock: Math.max(header, headerCompany, headerTitle, headerInfo),
    totalsBlock: Math.max(totals, totalsNet, payment),
  };
}

/** Piecewise-linear sample; below 1× keeps the 1× floor (never grows budgets). */
function sample(table: readonly number[], scale: number): number {
  const s = Math.max(1, scale);
  if (s <= SCALE_POINTS[0]) return table[0];
  for (let i = 0; i < SCALE_POINTS.length - 1; i += 1) {
    const a = SCALE_POINTS[i];
    const b = SCALE_POINTS[i + 1];
    if (s <= b) {
      const t = (s - a) / (b - a);
      return table[i] + (table[i + 1] - table[i]) * t;
    }
  }
  // Above the measured ladder (max preset is 1.8×): extrapolate the last slope
  // conservatively rather than clamping under a larger scale.
  const last = SCALE_POINTS.length - 1;
  const slope = (table[last] - table[last - 1]) / (SCALE_POINTS[last] - SCALE_POINTS[last - 1]);
  return table[last] + slope * (s - SCALE_POINTS[last]);
}

// Header = top company/title block + customer/meta info band (uniform across
// document types in the measured template).
const HEADER_MM = [69.3, 78.4, 100.2, 123.6, 154.7];
// Items wrap fixed part = title + table head + frame/margins (max over doc
// types; the invoice head wraps earliest at 1.8×). Summary tables
// (billing note / receipt) keep their 6-column head on one line longer.
const ITEMS_HEAD_MM = [15.6, 17.3, 19.0, 20.7, 27.3];
const SUMMARY_ITEMS_HEAD_MM = [15.6, 17.3, 19.0, 20.7, 22.4];
// Compact continuation strip (company + Thai title/doc no + BILL TO/customer).
const CONTINUATION_HEADER_MM = [13.1, 13.1, 13.9, 15.2, 16.5];
// Terms-only bottom row (used when a document renders no totals column).
const TERMS_ONLY_BOTTOM_MM = [23.7, 26.8, 29.9, 33.0, 36.2];

export type ClassicV2FixedProfile =
  | "invoice"
  | "quotation"
  | "credit_note"
  | "billing_note"
  | "receipt"
  | "delivery_hidden"
  | "delivery_full";

const BOTTOM_ROW_MM: Record<ClassicV2FixedProfile, readonly number[]> = {
  // totals column (subtotal / discount / VAT / grand / WHT / net) + terms + payment
  invoice: [41.2, 54.2, 70.2, 83.9, 93.0],
  quotation: [36.8, 41.5, 46.2, 50.9, 55.6],
  // credit/debit note carry the original-invoice reference block in the terms column
  credit_note: [73.1, 83.2, 93.3, 103.4, 113.6],
  // billing note (unpaid max: two cheque-date rows in the signature band)
  billing_note: [41.2, 46.7, 52.1, 57.6, 63.1],
  // receipt max over cash / cheque-partial variants
  receipt: [44.9, 50.9, 57.2, 76.1, 90.9],
  delivery_hidden: [23.7, 26.8, 29.9, 33.0, 36.2],
  delivery_full: [23.7, 26.8, 31.6, 40.6, 45.0],
};

const SIGNATURE_BAND_MM: Record<ClassicV2FixedProfile, readonly number[]> = {
  invoice: [30.0, 40.8, 47.8, 51.8, 55.7],
  quotation: [38.7, 41.3, 43.9, 46.5, 49.3],
  credit_note: [38.7, 41.3, 43.9, 58.4, 62.6],
  billing_note: [41.4, 42.1, 43.4, 47.9, 54.4],
  // max over cash / cheque-partial variants
  receipt: [44.1, 50.1, 61.6, 69.0, 76.4],
  delivery_hidden: [38.7, 41.3, 43.9, 46.5, 55.9],
  delivery_full: [38.7, 41.3, 43.9, 46.5, 55.9],
};

export type ClassicV2FixedStackMode =
  | "single"
  | "first"
  | "continuation"
  | "continuationFullHeader"
  | "last"
  | "lastFullHeader";

export interface ClassicV2FixedStackArgs {
  profile: ClassicV2FixedProfile;
  mode: ClassicV2FixedStackMode;
  scales: number | ClassicV2FontScales;
  /** False for delivery notes whose totals column does not render. */
  reserveTotalsBlock?: boolean;
}

/**
 * Measured fixed-block stack (mm) for one Classic V2 page layout, excluding
 * sheet padding and variable table rows (project/note rows are reserved via
 * the paginator's existing firstPageReserveMm / extraReserveMm).
 */
export function getClassicV2FixedStackMm({
  profile,
  mode,
  scales,
  reserveTotalsBlock = true,
}: ClassicV2FixedStackArgs): number {
  const normalized = normalizeClassicV2FontScales(scales);
  const headerScale = Math.max(normalized.headerBlock, normalized.en);
  const itemsScale = Math.max(normalized.thead, normalized.en);
  const bottomScale = Math.max(normalized.totalsBlock, normalized.terms, normalized.en);
  const signatureScale = Math.max(normalized.footer, normalized.en);
  const header = sample(HEADER_MM, headerScale);
  const itemsTable =
    profile === "billing_note" || profile === "receipt"
      ? SUMMARY_ITEMS_HEAD_MM
      : ITEMS_HEAD_MM;
  const items = sample(itemsTable, itemsScale);
  const continuation = sample(CONTINUATION_HEADER_MM, headerScale);
  const bottom = sample(
    reserveTotalsBlock ? BOTTOM_ROW_MM[profile] : TERMS_ONLY_BOTTOM_MM,
    bottomScale,
  );
  const signature = sample(SIGNATURE_BAND_MM[profile], signatureScale);
  switch (mode) {
    case "single":
    case "lastFullHeader":
      return header + items + bottom + signature;
    case "last":
      return continuation + items + bottom + signature;
    case "first":
    case "continuationFullHeader":
      return header + items;
    case "continuation":
      return continuation + items;
  }
}

export function resolveClassicV2FixedProfile(
  docType: DocumentType,
  hideAmountsOnPrint: boolean | undefined,
  blankForm: boolean,
): ClassicV2FixedProfile {
  switch (docType) {
    case "quotation":
      return "quotation";
    case "credit_note":
    case "debit_note":
      return "credit_note";
    case "billing_note":
      return "billing_note";
    case "receipt":
      return "receipt";
    case "delivery_note":
      return blankForm || hideAmountsOnPrint !== false
        ? "delivery_hidden"
        : "delivery_full";
    default:
      return "invoice";
  }
}

/**
 * Whether the full-page header setting can still share the final page with
 * the totals/terms + signature band at this scale. At 1.6×+ (e.g. invoice
 * 1.6×, credit note 1.6×, receipt 1.6×) the full header + footer fixed stack
 * leaves no room for even one row; the paginator and renderer both fall back
 * to the compact continuation header on that last page so nothing clips.
 */
export function classicV2FullHeaderLastFits(args: {
  profile: ClassicV2FixedProfile;
  scales: number | ClassicV2FontScales;
  reserveTotalsBlock?: boolean;
}): boolean {
  const normalized = normalizeClassicV2FontScales(args.scales);
  const fixedLastFull = getClassicV2FixedStackMm({
    profile: args.profile,
    mode: "lastFullHeader",
    scales: normalized,
    reserveTotalsBlock: args.reserveTotalsBlock,
  });
  const minRowMm = 3.1 + 3.4 * normalized.items;
  return (
    fixedLastFull + CLASSIC_V2_FIXED_SAFETY_MM + minRowMm <= CLASSIC_V2_CONTENT_BOX_MM
  );
}

/** Full-page header block height (mm) — used by the DN reference final section. */
export function getClassicV2PageHeaderMm(
  kind: "full" | "continuation",
  scales: number | ClassicV2FontScales,
): number {
  const normalized = normalizeClassicV2FontScales(scales);
  const headerScale = Math.max(normalized.headerBlock, normalized.en);
  return sample(kind === "full" ? HEADER_MM : CONTINUATION_HEADER_MM, headerScale);
}

/**
 * Whether the DN reference table can share the document's last page with at
 * least one content row. When false the plan moves the table to a final
 * dedicated section (`dn_reference` batches) instead of overflowing A4.
 */
export function classicV2DnReferenceFitsLastPage(args: {
  profile: ClassicV2FixedProfile;
  scales: number | ClassicV2FontScales;
  reserveTotalsBlock?: boolean;
  continuationFullHeader?: boolean;
  /** Note row + PO meta row + other footer reserves (mm). */
  baseExtraReserveMm: number;
  /** Estimated DN reference table height (mm). */
  dnRefHeightMm: number;
  /** Space savings applied to the last page budget (mm). */
  bonusLastMm?: number;
}): boolean {
  const normalized = normalizeClassicV2FontScales(args.scales);
  const fullHeaderLast =
    args.continuationFullHeader === true &&
    classicV2FullHeaderLastFits({
      profile: args.profile,
      scales: normalized,
      reserveTotalsBlock: args.reserveTotalsBlock,
    });
  const lastFixed = getClassicV2FixedStackMm({
    profile: args.profile,
    mode: fullHeaderLast ? "lastFullHeader" : "last",
    scales: normalized,
    reserveTotalsBlock: args.reserveTotalsBlock,
  });
  const minRowMm = 3.1 + 3.4 * normalized.items;
  const available =
    CLASSIC_V2_CONTENT_BOX_MM -
    lastFixed -
    CLASSIC_V2_FIXED_SAFETY_MM -
    args.baseExtraReserveMm -
    minRowMm +
    (args.bonusLastMm ?? 0);
  return args.dnRefHeightMm <= available + 0.01;
}

/** Estimate DN reference table height from the linked delivery notes. */
export function estimateClassicV2DnReferenceTableHeight(
  deliveryNoteNumbers: string[],
  scales: number | ClassicV2FontScales,
): number {
  const normalized = normalizeClassicV2FontScales(scales);
  const maxChars = deliveryNoteNumbers.reduce(
    (max, value) => Math.max(max, String(value || "").length),
    0,
  );
  return estimateDnReferenceTableHeightMm(deliveryNoteNumbers.length, {
    numScale: normalized.num,
    theadScale: normalized.thead,
    enScale: normalized.en,
    maxDeliveryNumberChars: maxChars || 24,
  });
}
