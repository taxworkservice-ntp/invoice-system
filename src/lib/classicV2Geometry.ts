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
 * These tables are measured from the real Classic V2 template in Chrome at the
 * named presets AND every 0.5pt custom step the settings UI allows from 8pt to
 * 13.5pt (1.0 / 8 / 8.5 / 1.2 / 9.5 / 10 / 1.4 / 11 / 11.5 / 1.6 / 12.5 / 13 /
 * 13.5pt — `scripts/print-fixed-block-measure.mjs`), rounded up to 0.1mm plus a
 * 0.1mm cushion. `FIXED_BLOCK_SAFETY_MM` adds rasterisation margin on top. The
 * paginator takes the tighter of this measured budget and the legacy
 * calibrated capacity budget, so default-scale page counts stay stable while
 * large scales can only ever break earlier — never clip.
 *
 * Scales:
 *   1.0 = 7.5pt (ปกติ)   1.2 = 9pt   1.4 = 10.5pt
 *   1.6 = 12pt           1.8 = 13.5pt
 *   custom points: 8pt = 1.0667×, 8.5pt = 1.1333×, 9.5pt = 1.2667×,
 *                  10pt = 1.3333×, 11pt = 1.4667×, 11.5pt = 1.5333×,
 *                  12.5pt = 1.6667×, 13pt = 1.7333×
 */
export const CLASSIC_V2_CONTENT_BOX_MM =
  PRINT_SHEET_HEIGHT_MM - PRINT_SHEET_PADDING_Y_MM * 2;
export const CLASSIC_V2_FIXED_SAFETY_MM = 2.5;

const SCALE_POINTS = [
  1,
  8 / 7.5,
  8.5 / 7.5,
  1.2,
  9.5 / 7.5,
  10 / 7.5,
  1.4,
  11 / 7.5,
  11.5 / 7.5,
  1.6,
  12.5 / 7.5,
  13 / 7.5,
  1.8,
] as const;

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

/**
 * Conservative upper-bracket sample.
 *
 * The measured tables contain wrap steps (e.g. the header block jumps between
 * 1.2× and 1.4×, and the table head wraps at 1.8×). Linear interpolation across
 * a wrap step under-estimates the real block at custom point sizes such as
 * 8.5pt / 9.5pt / 11pt / 11.5pt / 12.5pt. Rounding any scale UP to the next
 * measured point can only over-reserve, never clip. Below 1× keeps the 1× floor
 * (budgets never grow for smaller content).
 */
function sample(table: readonly number[], scale: number): number {
  const s = Math.max(1, scale);
  if (s <= SCALE_POINTS[0]) return table[0];
  for (let i = 0; i < SCALE_POINTS.length - 1; i += 1) {
    if (s <= SCALE_POINTS[i + 1]) return table[i + 1];
  }
  // Above the measured ladder (max preset is 1.8×): extrapolate the last slope
  // conservatively rather than clamping under a larger scale.
  const last = SCALE_POINTS.length - 1;
  const slope = (table[last] - table[last - 1]) / (SCALE_POINTS[last] - SCALE_POINTS[last - 1]);
  return table[last] + slope * (s - SCALE_POINTS[last]);
}

// Header = top company/title block + customer/meta info band (uniform across
// document types in the measured template).
const HEADER_MM = [69.4, 72.4, 75.4, 78.4, 88.1, 92.0, 100.2, 104.3, 115.6, 123.6, 131.6, 139.7, 154.8];
// Items wrap fixed part = title + table head + frame/margins (max over doc
// types; the invoice head wraps earliest at 12.5pt+). Summary tables
// (billing note / receipt) keep their 6-column head on one line longer.
const ITEMS_HEAD_MM = [15.6, 16.2, 16.8, 17.3, 17.9, 18.5, 19.0, 19.6, 20.2, 20.7, 25.9, 26.6, 27.4];
const SUMMARY_ITEMS_HEAD_MM = [15.6, 16.2, 16.8, 17.3, 17.9, 18.5, 19.0, 19.6, 20.2, 20.7, 21.3, 21.9, 22.4];
// Compact continuation strip (company + Thai title/doc no + BILL TO/customer).
const CONTINUATION_HEADER_MM = [13.1, 13.1, 13.1, 13.1, 13.1, 13.6, 14.0, 14.4, 14.8, 15.3, 15.7, 16.1, 16.5];
// Terms-only bottom row (used when a document renders no totals column).
const TERMS_ONLY_BOTTOM_MM = [23.7, 24.8, 25.8, 26.8, 27.9, 28.9, 30.0, 31.0, 32.0, 33.1, 34.1, 35.2, 36.2];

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
  invoice: [41.3, 43.1, 48.5, 54.2, 56.7, 59.1, 70.3, 77.9, 80.9, 83.9, 87.0, 90.0, 93.1],
  quotation: [36.8, 38.4, 39.9, 41.5, 43.1, 44.6, 46.2, 47.8, 49.4, 50.9, 52.5, 54.1, 55.6],
  // credit/debit note carry the original-invoice reference block in the terms column
  credit_note: [73.2, 76.5, 79.9, 83.2, 86.6, 90.0, 93.4, 96.8, 100.1, 103.5, 106.9, 110.3, 113.6],
  // billing note (unpaid max: two cheque-date rows in the signature band)
  billing_note: [41.3, 43.1, 44.9, 46.7, 48.5, 50.3, 52.2, 54.0, 55.8, 57.7, 59.5, 61.3, 63.1],
  // receipt max over cash / cheque-partial / cheque-paid variants
  receipt: [45.0, 47.0, 49.0, 51.0, 53.1, 55.1, 57.3, 59.3, 61.4, 76.2, 78.8, 81.4, 90.9],
  delivery_hidden: [23.7, 24.8, 25.8, 26.8, 27.9, 28.9, 30.0, 31.0, 32.0, 33.1, 34.1, 35.2, 36.2],
  delivery_full: [23.7, 24.8, 25.8, 26.8, 27.9, 28.9, 31.6, 37.7, 39.1, 40.6, 42.1, 43.5, 45.0],
};

const SIGNATURE_BAND_MM: Record<ClassicV2FixedProfile, readonly number[]> = {
  invoice: [30.0, 34.6, 35.5, 40.9, 42.0, 43.2, 47.9, 49.2, 50.5, 51.8, 53.1, 54.5, 55.8],
  quotation: [38.7, 39.6, 40.4, 41.3, 42.2, 43.1, 43.9, 44.8, 45.7, 46.6, 47.4, 48.3, 49.3],
  credit_note: [38.7, 39.6, 40.4, 41.3, 42.2, 43.1, 43.9, 50.3, 51.4, 58.4, 59.8, 61.1, 62.6],
  billing_note: [41.5, 41.7, 41.9, 42.1, 42.3, 42.7, 43.4, 44.1, 46.9, 48.0, 49.1, 50.2, 54.5],
  // max over cash / cheque-partial / cheque-paid variants
  receipt: [44.1, 46.1, 48.1, 50.1, 52.3, 59.2, 61.6, 64.1, 66.6, 69.1, 71.6, 74.0, 76.5],
  delivery_hidden: [38.7, 39.6, 40.4, 41.3, 42.2, 43.1, 43.9, 44.8, 45.7, 46.6, 47.4, 48.3, 56.0],
  delivery_full: [38.7, 39.6, 40.4, 41.3, 42.2, 43.1, 43.9, 44.8, 45.7, 46.6, 47.4, 48.3, 56.0],
};

// Classic V2 `รายการต่อไป… (CONTINUED)` marker: renders after the items table
// on non-final line-item pages (first + continuation). CSS: margin-top 1.5
// (~1.59mm) + padding-bottom 1 (~1.06mm) + 0.5px border + 8.5px × 1.4 line
// height × items scale (~3.15mm per scale unit). It was missing from the fixed
// stack and caused the 13.5pt delivery-note first page to overflow by ~8.5mm.
const CONTINUED_MARKER_FIXED_MM = 2.9;
const CONTINUED_MARKER_LINE_MM = 3.15;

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
  /** Include the CONTINUED marker on non-final line-item pages (default true). */
  includeContinuationMarker?: boolean;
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
  includeContinuationMarker = true,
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
  const continuedMarker = includeContinuationMarker
    ? CONTINUED_MARKER_FIXED_MM +
      CONTINUED_MARKER_LINE_MM * Math.max(1, normalized.items)
    : 0;
  switch (mode) {
    case "single":
    case "lastFullHeader":
      return header + items + bottom + signature;
    case "last":
      return continuation + items + bottom + signature;
    case "first":
    case "continuationFullHeader":
      return header + items + continuedMarker;
    case "continuation":
      return continuation + items + continuedMarker;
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
  /**
   * Footer-area reserve that renders on the last page (document note, PO meta
   * row, long-terms extra). Excludes the DN reference table height (checked
   * separately by classicV2DnReferenceFitsLastPage).
   */
  extraReserveMm?: number;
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
    fixedLastFull +
      CLASSIC_V2_FIXED_SAFETY_MM +
      (args.extraReserveMm ?? 0) +
      minRowMm <=
    CLASSIC_V2_CONTENT_BOX_MM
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
      extraReserveMm: args.baseExtraReserveMm,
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

/**
 * Fixed-footer overflow (mm > 0) when the last page's fixed stack (header or
 * continuation strip + items head + bottom row + signature band) plus the
 * footer reserve (document note, PO meta, long-terms extra) cannot fit the A4
 * content box even with zero line-item rows. This is the owner-approved cap/
 * report condition: such a document cannot be paginated further, so preview/
 * export must report it and block the PDF instead of silently clipping.
 */
export function classicV2FixedFooterOverflowMm(args: {
  profile: ClassicV2FixedProfile;
  scales: number | ClassicV2FontScales;
  reserveTotalsBlock?: boolean;
  continuationFullHeader?: boolean;
  extraReserveMm: number;
  bonusLastMm?: number;
}): number {
  const normalized = normalizeClassicV2FontScales(args.scales);
  const fullHeaderLast =
    args.continuationFullHeader === true &&
    classicV2FullHeaderLastFits({
      profile: args.profile,
      scales: normalized,
      reserveTotalsBlock: args.reserveTotalsBlock,
      extraReserveMm: args.extraReserveMm,
    });
  const lastFixed = getClassicV2FixedStackMm({
    profile: args.profile,
    mode: fullHeaderLast ? "lastFullHeader" : "last",
    scales: normalized,
    reserveTotalsBlock: args.reserveTotalsBlock,
    includeContinuationMarker: false,
  });
  const used =
    lastFixed +
    CLASSIC_V2_FIXED_SAFETY_MM +
    args.extraReserveMm -
    (args.bonusLastMm ?? 0);
  return Math.max(0, used - CLASSIC_V2_CONTENT_BOX_MM);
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
