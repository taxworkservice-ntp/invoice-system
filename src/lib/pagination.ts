import type { DocumentLineItem } from "../types";
import { getBaseRowMm } from "./printRowHeight";
import {
  CLASSIC_V2_CONTENT_BOX_MM,
  CLASSIC_V2_FIXED_SAFETY_MM,
  classicV2FullHeaderLastFits,
  getClassicV2FixedStackMm,
  normalizeClassicV2FontScales,
  type ClassicV2FixedProfile,
  type ClassicV2FontScales,
} from "./classicV2Geometry";

export type { ClassicV2FontScales } from "./classicV2Geometry";

// Floating-point tolerance (mm) so that a page whose row heights sum to exactly
// its height budget (e.g. uniform single-line rows filling the tuned capacity)
// is not wrongly pushed to another page by binary rounding.
const HEIGHT_EPSILON = 0.01;

export type PageMode = "single" | "first" | "continuation" | "last";

export interface PageBatch {
  items: DocumentLineItem[];
  mode: PageMode;
  startIndex: number; // 1-based item number for the first item in this batch
}

type PaginationKind = "line_items" | "summary_rows";

type CapacityRow = { first: number; firstMulti?: number; continuation: number; continuationFullHeader?: number; last: number };

const LINE_ITEM_CAPACITY: Record<"modern" | "classic" | "classic_v2", CapacityRow> = {
  modern: { first: 20, continuation: 26, last: 14 },
  classic: { first: 18, continuation: 22, last: 12 },
  // classic_v2: multi-page FIRST pages carry only header + info band (totals
  // and signatures live on the last page), so they pack ~28 rows vs 19 on a
  // single-page document; continuation/last caps measured against the fixed
  // blocks at ปกติ with the font-scale reserves on top. continuationFullHeader
  // = the full header + info band repeats on continuation pages (workspace
  // setting) → fewer rows per continuation page.
  classic_v2: { first: 19, firstMulti: 28, continuation: 34, continuationFullHeader: 28, last: 24 },
};

// Summary tables share the page with the document header and final totals.
// Keep their capacity lower so payment details never get pushed off-page.
const SUMMARY_ROW_CAPACITY: Record<"modern" | "classic" | "classic_v2", CapacityRow> = {
  modern: { first: 12, continuation: 18, last: 8 },
  classic: { first: 12, continuation: 16, last: 8 },
  classic_v2: { first: 12, firstMulti: 26, continuation: 32, continuationFullHeader: 26, last: 22 },
};

// Classic V1 fallback reserve coefficients (also kept as the legacy cap for
// Classic V2 at 1× so the calibrated default capacities stay unchanged).
// Classic V2 itself now budgets from the measured fixed-block tables in
// `classicV2Geometry.ts`; these coefficients only bound the legacy formula.
const FONT_SCALE_SECTION_RESERVE_MM = { headerBlock: 51, thead: 5, totalsBlock: 48, footer: 21 } as const;

const FONT_SCALE_PAGE_SECTIONS = {
  line_items: {
    first: ["headerBlock", "thead", "totalsBlock", "footer"],
    first_multi: ["headerBlock", "thead"],
    continuation: ["thead"],
    continuation_full_header: ["headerBlock", "thead"],
    last: ["thead", "totalsBlock", "footer"],
  },
  // Full document layout on every summary page.
  summary_rows: {
    first: ["headerBlock", "thead", "totalsBlock", "footer"],
    first_multi: ["headerBlock", "thead"],
    continuation: ["headerBlock", "thead", "totalsBlock", "footer"],
    continuation_full_header: ["headerBlock", "thead"],
    last: ["headerBlock", "thead", "totalsBlock", "footer"],
  },
} as const;

// Modern fixed-block growth (mm per unit of the block's font scale). The Modern
// layout shares the 14-slot model, so headerBlock/totalsBlock are the block
// maxima from normalizeFontScales. Coefficients are calibrated conservatively
// against the Modern print CSS (header = accent + title panel + company/customer
// band; totals block; terms/signature footer) and the compact continuation
// header strip (contHeader). Over-reserving only breaks a page earlier; it can
// never clip, which is the safe direction at unmeasured scales.
const MODERN_FONT_SCALE_SECTION_RESERVE_MM = {
  headerBlock: 55,
  thead: 5,
  totalsBlock: 45,
  footer: 20,
  contHeader: 12,
} as const;

const MODERN_FONT_SCALE_PAGE_SECTIONS = {
  line_items: {
    first: ["headerBlock", "thead", "totalsBlock", "footer"],
    first_multi: ["headerBlock", "thead"],
    continuation: ["contHeader", "thead"],
    continuation_full_header: ["headerBlock", "thead"],
    last: ["contHeader", "thead", "totalsBlock", "footer"],
  },
  summary_rows: {
    first: ["headerBlock", "thead", "totalsBlock", "footer"],
    first_multi: ["headerBlock", "thead"],
    continuation: ["contHeader", "thead", "totalsBlock", "footer"],
    continuation_full_header: ["headerBlock", "thead"],
    last: ["contHeader", "thead", "totalsBlock", "footer"],
  },
} as const;

export interface RowBudgetOptions {
  multiFirst?: boolean;
  continuationFullHeader?: boolean;
  spaceBonusMm?: { first?: number; continuation?: number; last?: number };
  stripReserveMm?: number;
  /**
   * classic V2: whether the fixed totals block actually renders on this
   * document. Delivery notes hide their amount/totals column
   * (`hide_amounts_on_print`) and blank forms render none either, so reserving
   * the scaled totals block would shrink the row budget for a block that isn't
   * there. Defaults to true (all non-DN layouts).
   */
  reserveTotalsBlock?: boolean;
  /**
   * classic V2: a full-width row that renders on the FIRST page only — the
   * project heading above the items. Charged to both first-page layouts
   * (unlike `extraReserveMm`, which the multi-page first page skips).
   */
  firstPageReserveMm?: number;
  /** classic V2 measured fixed-block profile (document type/mode). */
  fixedProfile?: ClassicV2FixedProfile;
  /**
   * classic V2: footer reserve used ONLY for the full-page-header last-page
   * fit decision (note + PO meta + long-terms extra, excluding the DN
   * reference table which is checked separately). Defaults to extraReserveMm.
   */
  fullHeaderReserveMm?: number;
}

interface ComputedBudgets {
  first: number;
  continuation: number;
  last: number;
  rawFirst: number;
  rawContinuation: number;
  rawLast: number;
  minRowMm: number;
}

function computeRowBudgets(
  template: "modern" | "classic" | "classic_v2",
  fontScale: number | ClassicV2FontScales = 1,
  kind: PaginationKind = "line_items",
  extraReserveMm = 0,
  opts: RowBudgetOptions = {},
): ComputedBudgets {
  const baseMm = getBaseRowMm(template);
  const cap = kind === "summary_rows"
    ? SUMMARY_ROW_CAPACITY[template === "modern" ? "modern" : template === "classic_v2" ? "classic_v2" : "classic"]
    : LINE_ITEM_CAPACITY[template === "modern" ? "modern" : template === "classic_v2" ? "classic_v2" : "classic"];
  const scales = normalizeClassicV2FontScales(fontScale);
  const reserve = (mode: "first" | "first_multi" | "continuation" | "continuation_full_header" | "last") => {
    const isModern = template === "modern";
    const table: Record<string, number> = isModern
      ? MODERN_FONT_SCALE_SECTION_RESERVE_MM
      : FONT_SCALE_SECTION_RESERVE_MM;
    const sections: readonly string[] = (isModern
      ? MODERN_FONT_SCALE_PAGE_SECTIONS
      : FONT_SCALE_PAGE_SECTIONS)[kind][mode];
    const active =
      opts.reserveTotalsBlock === false
        ? sections.filter((section) => section !== "totalsBlock")
        : sections;
    return active.reduce((sum, section) => {
      // Never grow budgets below scale 1: if a user's fixed content doesn't
      // actually shrink, under-filled pages are harmless but overflow is not.
      const scale =
        section === "footer"
          ? Math.max(scales.footer, scales.terms)
          : section === "contHeader"
            ? scales.headerBlock
            : scales[section as "headerBlock" | "thead" | "totalsBlock"];
      return sum + table[section] * Math.max(0, scale - 1);
    }, 0);
  };
  const minRowMm = getBaseRowMm(template, scales.items);
  const firstReserve = opts.multiFirst ? reserve("first_multi") : reserve("first");
  const firstExtra = opts.multiFirst ? 0 : extraReserveMm;
  const firstCap = opts.multiFirst ? (cap.firstMulti ?? cap.first) : cap.first;
  const stripFirst = opts.multiFirst ? (opts.stripReserveMm ?? 0) : 0;
  const stripContinuation = opts.stripReserveMm ?? 0;
  const contMode = opts.continuationFullHeader ? "continuation_full_header" : "continuation";
  const contCap = opts.continuationFullHeader ? (cap.continuationFullHeader ?? cap.continuation) : cap.continuation;
  const firstPageReserve = opts.firstPageReserveMm ?? 0;
  const bonus = opts.spaceBonusMm ?? {};

  const legacyFirst =
    firstCap * baseMm - firstReserve - firstExtra - stripFirst - firstPageReserve + (bonus.first ?? 0);
  const legacyContinuation =
    contCap * baseMm - reserve(contMode) - stripContinuation + (bonus.continuation ?? 0);
  const legacyLast =
    cap.last * baseMm - reserve("last") - extraReserveMm + (bonus.last ?? 0);

  let rawFirst = legacyFirst;
  let rawContinuation = legacyContinuation;
  let rawLast = legacyLast;

  if (template === "classic_v2") {
    const profile = opts.fixedProfile ?? "invoice";
    const reserveTotalsBlock = opts.reserveTotalsBlock ?? true;
    const singleMode = opts.multiFirst ? "first" : "single";
    const includeContinuationMarker = kind === "line_items";
    const measuredFirst =
      CLASSIC_V2_CONTENT_BOX_MM -
      getClassicV2FixedStackMm({
        profile,
        mode: singleMode,
        scales,
        reserveTotalsBlock,
        includeContinuationMarker,
      }) -
      CLASSIC_V2_FIXED_SAFETY_MM -
      firstExtra -
      stripFirst -
      firstPageReserve +
      (bonus.first ?? 0);
    const measuredContinuation =
      CLASSIC_V2_CONTENT_BOX_MM -
      getClassicV2FixedStackMm({
        profile,
        mode: opts.continuationFullHeader ? "continuationFullHeader" : "continuation",
        scales,
        reserveTotalsBlock,
        includeContinuationMarker,
      }) -
      CLASSIC_V2_FIXED_SAFETY_MM -
      stripContinuation +
      (bonus.continuation ?? 0);
    const lastMode =
      opts.continuationFullHeader &&
      classicV2FullHeaderLastFits({
        profile,
        scales,
        reserveTotalsBlock,
        extraReserveMm: opts.fullHeaderReserveMm ?? extraReserveMm,
      })
        ? "lastFullHeader"
        : "last";
    const measuredLast =
      CLASSIC_V2_CONTENT_BOX_MM -
      getClassicV2FixedStackMm({ profile, mode: lastMode, scales, reserveTotalsBlock }) -
      CLASSIC_V2_FIXED_SAFETY_MM -
      extraReserveMm +
      (bonus.last ?? 0);
    rawFirst = Math.min(legacyFirst, measuredFirst);
    rawContinuation = Math.min(legacyContinuation, measuredContinuation);
    rawLast = Math.min(legacyLast, measuredLast);
    // Above 1× the legacy coefficients over-shrink some layouts (summary
    // continuation/last pages) while under-shrinking others (single pages).
    // The measured fixed-stack tables are the calibrated model there, so use
    // them directly; at/below 1× keep the legacy calibrated capacity as the
    // upper bound so default-scale page counts stay unchanged.
    const anyGrowth = Object.values(scales).some((value) => value > 1.0001);
    if (anyGrowth || kind === "summary_rows") {
      rawFirst = measuredFirst;
      rawContinuation = measuredContinuation;
      rawLast = measuredLast;
    }
  }

  return {
    first: Math.max(minRowMm, rawFirst),
    continuation: Math.max(minRowMm, rawContinuation),
    last: Math.max(minRowMm, rawLast),
    rawFirst,
    rawContinuation,
    rawLast,
    minRowMm,
  };
}

/**
 * Estimated row-area budget (mm) per page mode. `fontScale` is the classic V2
 * font scale — either one uniform multiplier (1 = default, budgets unscaled)
 * or per-section multipliers ({@link ClassicV2FontScales}). `opts.multiFirst`
 * switches the FIRST-page budget to the multi-page layout (no totals/footer on
 * that page — they live on the last page), which packs more rows.
 */
export function getRowBudgets(
  template: "modern" | "classic" | "classic_v2",
  fontScale: number | ClassicV2FontScales = 1,
  kind: PaginationKind = "line_items",
  extraReserveMm = 0,
  opts: RowBudgetOptions = {},
): { first: number; continuation: number; last: number } {
  const computed = computeRowBudgets(template, fontScale, kind, extraReserveMm, opts);
  return {
    first: computed.first,
    continuation: computed.continuation,
    last: computed.last,
  };
}

export interface GenericPageBatch<T> {
  items: T[];
  mode: PageMode;
  startIndex: number;
}

export interface PaginateOptions<T> {
  /**
   * Estimated rendered height in mm for each row. When provided, pages are
   * broken by height as well as count so that tall rows (multi-line notes,
   * wrapped names, classic DN headers) never overflow the fixed sheet and the
   * last page always has room for the totals/signature footer. When omitted, the tuned
   * count-based capacities are used unchanged.
   */
  estimateHeight?: (row: T, index: number) => number;
  /**
   * Classic V2 font scale for the row-area budgets — one uniform multiplier
   * (1 = default) or per-section multipliers. Shrinks the per-page row
   * budgets to make room for the scaled fixed page blocks.
   */
  fontScale?: number | ClassicV2FontScales;
  /**
   * Classic V2 space savings (mm) returned by the compact-layout settings
   * (ซ่อนป้ายภาษาอังกฤษ / ลายเซ็นกระชับ): fixed blocks render smaller, so the
   * per-page row budgets grow by the measured delta. Per page mode.
   * `firstMulti` overrides `first` for the multi-page first page (header +
   * info band only — no totals/signature band there).
   */
  spaceBonusMm?: { first?: number; firstMulti?: number; continuation?: number; last?: number };
  /**
   * Fixed extra reserve (mm) subtracted from the FIRST and LAST page budgets
   * only — footer-area content such as a document note or the DN reference
   * table does not render on continuation pages.
   */
  extraReserveMm?: number;
  /**
   * Classic V2: a full-width row that renders on the FIRST page only — the
   * project heading above the items. Charged to both the single-page layout and
   * the multi-page first page (unlike `extraReserveMm`, which is footer-area
   * content and therefore skipped by the multi-page first page).
   */
  firstPageReserveMm?: number;
  /**
   * Classic V2 signature-initials strip reserve (mm) for the multi-page
   * first page and continuation pages. Height-path only — every production
   * classic V2 pagination call provides estimateHeight; the legacy
   * count-based fallback has no strip concept.
   */
  stripReserveMm?: number;
  /**
   * Classic V2: repeat the full header + customer info on continuation pages
   * (workspace setting) — continuation budgets/caps shrink accordingly.
   */
  continuationFullHeader?: boolean;
  /**
   * Classic V2: set false when the fixed totals block does not render on the
   * document (delivery notes with hidden amounts, blank forms). Its scaled
   * reserve is then returned to the row budget instead of being charged for a
   * block that isn't there. Defaults to true.
   */
  reserveTotalsBlock?: boolean;
  /** Classic V2 measured fixed-block profile (document type/mode). */
  fixedProfile?: ClassicV2FixedProfile;
  /** Classic V2 footer reserve for the full-header last-page fit decision. */
  fullHeaderReserveMm?: number;
}

/**
 * Split rows into page batches.
 * Distributions are even across continuation pages — no sparse almost-empty pages.
 *
 * When an `estimateHeight` is provided the rows are paginated height-aware:
 * every page (first, continuation, last) is capped by an estimated rendered
 * height budget so content never clips off the fixed 297mm sheet, and the last
 * page is guaranteed room for the totals/signature footer.
 */
export function paginateRows<T>(
  rows: T[],
  template: "modern" | "classic" | "classic_v2",
  kind: PaginationKind = "line_items",
  options: PaginateOptions<T> = {},
): GenericPageBatch<T>[] {
  const templateKind = template === "modern" ? "modern" : template === "classic_v2" ? "classic_v2" : "classic";
  const capacity = kind === "summary_rows"
    ? SUMMARY_ROW_CAPACITY[templateKind]
    : LINE_ITEM_CAPACITY[templateKind];
  const fullHeader = options.continuationFullHeader === true && template === "classic_v2";
  const fp = capacity.first;
  const cp = fullHeader ? (capacity.continuationFullHeader ?? capacity.continuation) : capacity.continuation;
  const lp = capacity.last;

  if (options.estimateHeight) {
    return paginateRowsByHeight(
      rows,
      template,
      fp,
      cp,
      lp,
      options.estimateHeight,
      options.fontScale ?? 1,
      kind,
      options.extraReserveMm ?? 0,
      fullHeader,
      options.spaceBonusMm,
      options.stripReserveMm ?? 0,
      options.reserveTotalsBlock ?? true,
      options.firstPageReserveMm ?? 0,
      options.fixedProfile,
      options.fullHeaderReserveMm,
    );
  }

  return paginateRowsByCount(rows, fp, cp, lp, template === "classic_v2");
}

function paginateRowsByCount<T>(
  rows: T[],
  fp: number,
  cp: number,
  lp: number,
  packLastMinOne = false,
): GenericPageBatch<T>[] {
  if (rows.length <= fp) {
    return [{ items: rows, mode: "single", startIndex: 1 }];
  }

  const batches: GenericPageBatch<T>[] = [];

  // First page
  batches.push({ items: rows.slice(0, fp), mode: "first", startIndex: 1 });

  const remaining = rows.slice(fp);
  // Classic V2: keep only the remainder (floor 1) on the finalized page.
  const lastCount =
    packLastMinOne && remaining.length > lp ? 1 : Math.min(lp, remaining.length);
  const contTotal = remaining.length - lastCount;

  let head = 0; // cursor into `remaining`

  if (contTotal > 0) {
    const contPages = Math.ceil(contTotal / cp);
    const perPage = Math.ceil(contTotal / contPages);

    for (let i = 0; i < contPages; i++) {
      const pageItems = remaining.slice(head, Math.min(head + perPage, head + contTotal));
      batches.push({
        items: pageItems,
        mode: "continuation",
        startIndex: fp + head + 1,
      });
      head += pageItems.length;
    }
  }

  if (lastCount > 0) {
    batches.push({
      items: remaining.slice(head),
      mode: "last",
      startIndex: fp + head + 1,
    });
  }

  return batches;
}

function paginateRowsByHeight<T>(
  rows: T[],
  template: "modern" | "classic" | "classic_v2",
  fp: number,
  cp: number,
  lp: number,
  estimateHeight: (row: T, index: number) => number,
  fontScale: number | ClassicV2FontScales = 1,
  kind: PaginationKind = "line_items",
  extraReserveMm = 0,
  continuationFullHeader = false,
  spaceBonusMm?: { first?: number; firstMulti?: number; continuation?: number; last?: number },
  stripReserveMm = 0,
  reserveTotalsBlock = true,
  firstPageReserveMm = 0,
  fixedProfile?: ClassicV2FixedProfile,
  fullHeaderReserveMm?: number,
): GenericPageBatch<T>[] {
  const detailed = computeRowBudgets(template, fontScale, kind, extraReserveMm, {
    continuationFullHeader,
    spaceBonusMm,
    stripReserveMm,
    reserveTotalsBlock,
    firstPageReserveMm,
    fixedProfile,
    fullHeaderReserveMm,
  });
  const budgets = {
    first: detailed.first,
    continuation: detailed.continuation,
    last: detailed.last,
  };
  const heights = rows.map((row, i) => estimateHeight(row, i));
  const totalHeight = heights.reduce((sum, h) => sum + h, 0);

  const fitFromStart = (from: number, budget: number, maxCount: number): number => {
    if (from >= heights.length) return 0;
    let acc = 0;
    let n = 0;
    while (n < maxCount && from + n < heights.length) {
      const h = heights[from + n];
      if (n > 0 && acc + h > budget + HEIGHT_EPSILON) break;
      acc += h;
      n++;
    }
    return Math.max(1, n);
  };

  const fitFromEnd = (end: number, budget: number, maxCount: number): number => {
    if (end <= 0) return 0;
    let acc = 0;
    let n = 0;
    while (n < maxCount && end - n > 0) {
      const h = heights[end - 1 - n];
      if (n > 0 && acc + h > budget + HEIGHT_EPSILON) break;
      acc += h;
      n++;
    }
    return Math.max(1, n);
  };

  // Everything fits the single-page layout (totals + signatures included)?
  // Uses the un-floored measured budget so an extreme scale can never choose a
  // single page whose fixed stack + content exceeds A4.
  if (rows.length <= fp && totalHeight <= detailed.rawFirst + HEIGHT_EPSILON) {
    return [{ items: rows, mode: "single", startIndex: 1 }];
  }

  // No rows to split, but the single layout does not fit: header-only first
  // page + footer-only last page (each fixed stack fits thanks to the
  // full-header fallback).
  if (rows.length === 0) {
    return [
      { items: [], mode: "first", startIndex: 1 },
      { items: [], mode: "last", startIndex: 1 },
    ];
  }

  // A single row that cannot share a page with the full header + footer still
  // gets its own header page and a footer-only final page — never an empty
  // first page and never a clipped single sheet.
  if (rows.length === 1) {
    return [
      { items: rows, mode: "first", startIndex: 1 },
      { items: [], mode: "last", startIndex: 2 },
    ];
  }

  // Multi-page: the FIRST page carries only header + info band (totals and
  // signatures are on the last page), so it packs to the larger multi-first
  // budget — but always leaves at least one row for the finalized page.
  const multiDetailed = computeRowBudgets(template, fontScale, kind, extraReserveMm, {
    multiFirst: true,
    spaceBonusMm: { first: spaceBonusMm?.firstMulti ?? spaceBonusMm?.first },
    stripReserveMm,
    reserveTotalsBlock,
    firstPageReserveMm,
    fixedProfile,
    fullHeaderReserveMm,
  });
  const multiFirstCap = (kind === "summary_rows"
    ? SUMMARY_ROW_CAPACITY[template === "modern" ? "modern" : template === "classic_v2" ? "classic_v2" : "classic"]
    : LINE_ITEM_CAPACITY[template === "modern" ? "modern" : template === "classic_v2" ? "classic_v2" : "classic"]
  ).firstMulti ?? fp;
  const batches: GenericPageBatch<T>[] = [];

  let firstCount = fitFromStart(0, multiDetailed.first, multiFirstCap);
  firstCount = Math.min(firstCount, rows.length - 1);
  batches.push({
    items: rows.slice(0, firstCount),
    mode: "first",
    startIndex: 1,
  });

  const rest = rows.length - firstCount;

  // If every remaining row fits the finalized page, put them all there
  // (fewest pages — e.g. 40 items → first(24) + last(16)). Otherwise fill
  // continuation pages sequentially in order — each as full as its budget
  // and cap allow, always leaving ≥1 row — and the finalized page takes the
  // tail together with the totals/signature block (QuickBooks/Xero-style
  // sequential fill; no thin orphan pages mid-document).
  const effectiveLastBudget =
    template === "classic_v2" ? detailed.rawLast : budgets.last;
  const allOnLast = fitFromEnd(rows.length, effectiveLastBudget, Math.min(lp, rest));
  let midEnd: number;
  if (allOnLast === rest) {
    midEnd = firstCount;
  } else {
    let idx = firstCount;
    let remaining = rest;
    while (remaining > 1) {
      const take = fitFromStart(idx, budgets.continuation, Math.min(cp, remaining - 1));
      if (take <= 0) break;
      batches.push({
        items: rows.slice(idx, idx + take),
        mode: "continuation",
        startIndex: idx + 1,
      });
      idx += take;
      remaining -= take;
    }
    midEnd = idx;
  }

  batches.push({
    items: rows.slice(midEnd),
    mode: "last",
    startIndex: midEnd + 1,
  });

  // Sparse-tail merge: never ship a thin trailing continuation page when its
  // rows fit on the last page — fold it in (within the last-page budget and
  // count cap) and drop the page. Repeat: merging can expose another sparse
  // tail. Only ever reduces the page count.
  if (heights.length === rows.length) {
    for (;;) {
      if (batches.length < 2) break;
      const last = batches[batches.length - 1];
      const prev = batches[batches.length - 2];
      if (prev.mode !== "continuation" || last.mode !== "last") break;
      const lastH = last.items.reduce((s, _it, i) => s + heights[last.startIndex - 1 + i], 0);
      const prevH = prev.items.reduce((s, _it, i) => s + heights[prev.startIndex - 1 + i], 0);
      const mergedCount = last.items.length + prev.items.length;
      if (mergedCount > lp || lastH + prevH > effectiveLastBudget + HEIGHT_EPSILON) break;
      last.items = [...prev.items, ...last.items];
      last.startIndex = prev.startIndex;
      batches.splice(batches.length - 2, 1);
    }
  }

  // Final-page validation/reflow (Classic V2): never let the finalized page
  // exceed its un-floored raw budget. The row-fit helpers always place at
  // least one row and the tail is chosen before the actual tail heights are
  // checked, so a tall wrapped row + note/PO/DN-ref reserve (or a full-header
  // last page with too little room) can overflow. Move the prefix of the tail
  // rows to continuation page(s) until the remaining tail fits; if no row
  // fits, the final sheet becomes a footer-only page.
  if (template === "classic_v2" && heights.length === rows.length && batches.length > 0) {
    const lastIndex = batches.length - 1;
    const lastBatch = batches[lastIndex];
    if (lastBatch.mode === "last") {
      const lastBudget = detailed.rawLast;
      const batchHeight = (batch: GenericPageBatch<T>) =>
        batch.items.reduce((sum, _it, i) => sum + heights[batch.startIndex - 1 + i], 0);
      if (batchHeight(lastBatch) > lastBudget + HEIGHT_EPSILON) {
        const originalStart = lastBatch.startIndex;
        const movedItems: T[] = [];
        while (
          lastBatch.items.length > 0 &&
          batchHeight(lastBatch) > lastBudget + HEIGHT_EPSILON
        ) {
          movedItems.push(lastBatch.items.shift() as T);
          lastBatch.startIndex += 1;
        }
        const movedStart = originalStart;
        const continuationBudget = Math.min(
          budgets.continuation,
          detailed.rawContinuation,
        );
        const newPages: GenericPageBatch<T>[] = [];
        let cursor = 0;
        while (cursor < movedItems.length) {
          let acc = 0;
          let count = 0;
          while (cursor + count < movedItems.length && count < cp) {
            const h = heights[movedStart - 1 + cursor + count];
            if (count > 0 && acc + h > continuationBudget + HEIGHT_EPSILON) break;
            acc += h;
            count += 1;
          }
          if (count === 0) count = 1;
          newPages.push({
            items: movedItems.slice(cursor, cursor + count),
            mode: "continuation",
            startIndex: movedStart + cursor,
          });
          cursor += count;
        }
        const prev = batches[lastIndex - 1];
        if (prev && prev.mode === "continuation" && newPages.length === 1) {
          const combined = [...prev.items, ...newPages[0].items];
          const combinedH = batchHeight({ ...prev, items: combined });
          if (combined.length <= cp && combinedH <= continuationBudget + HEIGHT_EPSILON) {
            prev.items = combined;
            newPages.length = 0;
          }
        }
        batches.splice(lastIndex, 0, ...newPages);
      }
    }
  }

  return batches;
}

export function paginateLineItems(
  lineItems: DocumentLineItem[],
  template: "modern" | "classic" | "classic_v2",
  opts: {
    estimateHeight?: (item: DocumentLineItem) => number;
    fontScale?: number | ClassicV2FontScales;
    extraReserveMm?: number;
    continuationFullHeader?: boolean;
    stripReserveMm?: number;
    fixedProfile?: ClassicV2FixedProfile;
  } = {},
): PageBatch[] {
  return paginateRows(lineItems, template, "line_items", {
    estimateHeight: opts.estimateHeight,
    fontScale: opts.fontScale,
    extraReserveMm: opts.extraReserveMm,
    continuationFullHeader: opts.continuationFullHeader,
    stripReserveMm: opts.stripReserveMm,
    fixedProfile: opts.fixedProfile,
  }) as PageBatch[];
}

export function getTotalPages(batches: PageBatch[]): number {
  return batches.length;
}
