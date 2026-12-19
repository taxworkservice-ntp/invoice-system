import type { DocumentLineItem } from "../types";
import { formatPrintDate, type YearEra } from "./dates";

/**
 * Classic V2 detail-mode DN grouping (BOQ-style hierarchical numbering).
 *
 * Groups are derived from the item lines' source refs at render time — the
 * qty-0 DN marker rows never render. A line starts (or continues) a group
 * when it has a source line item AND a `lineDeliveryNoteMap` entry; the
 * group breaks when the source document changes between consecutive
 * renderable lines. This matches the historical band predicate exactly, so
 * pagination and render can never disagree about group boundaries.
 *
 * Numbering: groups and standalone lines share one top-level sequence
 * (1, 2, 3…); group children are numbered hierarchically (1.1, 1.2…).
 * Invoices without groups (or ref-saved one-row-per-DN invoices, whose rows
 * have no `source_line_item_id`) degrade to plain flat 1..n numbering.
 *
 * Dependency-free (no Supabase chain) so it can be unit-checked via tsx.
 */

export type DnRefKind = "delivery_note" | "quotation";

export interface DnRefInfo {
  number: string;
  issue_date: string | null;
  kind?: DnRefKind;
  /** Frozen SO header snapshot (invoice link) — second line under the group header. */
  soHeader?: string | null;
  /** Frozen DN section index (0-based among marker-led runs, null = ungrouped).
   * Invoice lines billed from multi-section DNs carry one group per section. */
  section?: number | null;
}

export type DnRefMap = Record<string, DnRefInfo>;

export interface DnGroupBlock {
  type: "group";
  /** Source document id shared by the group's lines. */
  key: string;
  /** Top-level number of the group (1-based). */
  g: number;
  number: string;
  issueDate: string | null;
  kind: DnRefKind | undefined;
  soHeader: string | null;
  items: DocumentLineItem[];
}

export interface DnSingleBlock {
  type: "single";
  /** Top-level number of the line (1-based). */
  s: number;
  item: DocumentLineItem;
}

export type DnBlock = DnGroupBlock | DnSingleBlock;

export interface DnHeaderPayload {
  g: number;
  number: string;
  issueDate: string | null;
  kind: DnRefKind | undefined;
  soHeader: string | null;
}

/** Row plan entry aligned 1:1 with the flattened renderable lines. */
export interface DnRowPlanEntry {
  item: DocumentLineItem;
  /** "G" for singles, "G.j" for group children. */
  number: string;
  /** Present on the first child of each group (header renders above it). */
  header: DnHeaderPayload | null;
}

/**
 * Normalize a free-text SO header: blank/whitespace-only collapses to null
 * so every render and pagination predicate agrees on "no header" (empty =
 * today's flat layout, byte-identical).
 */
export function normalizeSoHeader(value: string | null | undefined): string | null {
  const trimmed = String(value || "").trim();
  return trimmed ? trimmed : null;
}

/**
 * Free-text SO group header for a delivery note (Classic V2 opt-in).
 * Non-DN doc types and blank text collapse to null — every render and
 * pagination predicate shares this, so empty always means today's flat
 * layout with byte-identical output.
 */
export function getDnSoHeaderText(
  docType: string,
  value: string | null | undefined,
): string | null {
  if (docType !== "delivery_note") return null;
  const trimmed = String(value || "").trim();
  return trimmed ? trimmed : null;
}

/**
 * Single-group row plan for a DN carrying an SO header: one "1." header
 * holding only the SO text, every line numbered 1.1…. Takes precedence over
 * source grouping on the DN itself — an explicitly typed header wins over
 * the incidental quotation back-reference. No sum footer (DN amounts are
 * usually hidden) and no spacers (one group has no boundaries).
 */
export function buildDnSoHeaderPlan(
  renderableLines: DocumentLineItem[],
  soHeader: string,
): DnRowPlanEntry[] {
  const header: DnHeaderPayload = {
    g: 1,
    number: "",
    issueDate: null,
    kind: undefined,
    soHeader,
  };
  return renderableLines.map((item, j) => ({
    item,
    number: `1.${j + 1}`,
    header: j === 0 ? header : null,
  }));
}

/** Qty-0 DN reference rows (invoice detail mode) — stripped before render. */
export function isDnRefMarker(item: Pick<DocumentLineItem, "quantity" | "source_document_id" | "source_line_item_id">): boolean {
  return (
    item.quantity === 0 &&
    !!item.source_document_id &&
    !item.source_line_item_id
  );
}

/** Marker rows (qty-0 DN headers) and section-header lines never render —
 * strip them first. NOTE: the row PLAN needs section markers (they become
 * headers), so plan inputs must only strip ref markers — see
 * filterDnRefMarkers. */
export function filterDnRenderLines(
  lines: DocumentLineItem[],
): DocumentLineItem[] {
  return lines.filter(
    (item) => !isDnRefMarker(item) && !isDnSectionMarker(item),
  );
}

/** Ref markers stripped, section markers KEPT — the row-plan input. */
export function filterDnRefMarkers(
  lines: DocumentLineItem[],
): DocumentLineItem[] {
  return lines.filter((item) => !isDnRefMarker(item));
}

function groupable(
  item: DocumentLineItem,
  refMap: DnRefMap,
): boolean {
  return (
    !!item.source_document_id &&
    !!item.source_line_item_id &&
    !!refMap[item.id]
  );
}

export function buildDnBlocks(
  renderableLines: DocumentLineItem[],
  refMap: DnRefMap,
  startTop = 0,
): DnBlock[] {
  const blocks: DnBlock[] = [];
  let top = startTop;
  let open: { key: string; items: DocumentLineItem[] } | null = null;
  let prevKey: string | null = null;

  // Group key: source document alone for section-less lines (legacy path,
  // byte-identical comparisons), source + frozen section for invoice lines
  // billed from multi-section DNs — one group per section.
  const groupKeyOf = (item: DocumentLineItem): string => {
    const section = refMap[item.id]?.section;
    return section == null
      ? (item.source_document_id as string)
      : `${item.source_document_id}::${section}`;
  };

  const flush = () => {
    if (!open) return;
    const first = open.items[0];
    const ref = refMap[first.id];
    top += 1;
    const g = top;
    blocks.push({
      type: "group",
      key: open.key,
      g,
      number: ref.number,
      issueDate: ref.issue_date,
      kind: ref.kind,
      soHeader: ref.soHeader?.trim() ? ref.soHeader.trim() : null,
      items: open.items,
    });
    open = null;
  };

  for (const item of renderableLines) {
    if (groupable(item, refMap) && groupKeyOf(item) !== prevKey) {
      flush();
      open = { key: groupKeyOf(item), items: [] };
    } else if (!groupable(item, refMap)) {
      flush();
    }
    if (open && groupable(item, refMap)) {
      open.items.push(item);
    } else {
      top += 1;
      blocks.push({ type: "single", s: top, item });
    }
    prevKey = groupable(item, refMap) ? groupKeyOf(item) : (item.source_document_id ?? null);
  }
  flush();
  return blocks;
}

/** Canonical band label shape (kept so RefItemName date styling holds). */

/**
 * Printable line note — single shared implementation (every template's
 * local copy was folded in here). Internal control lines never print: the
 * [USAGE_BILL] utility-bill flag and the [DN_SECTION] section-marker tag.
 */
export function getPrintableLineNote(note: string | null | undefined): string {
  return String(note || "")
    .split(/\r?\n/)
    .filter((line) => {
      const text = line.trim();
      return text !== "[USAGE_BILL]" && text !== DN_SECTION_TAG;
    })
    .join("\n")
    .trim();
}

export function dnHeaderLabel(
  payload: {
    number: string;
    issueDate: string | null;
  },
  era: YearEra = "be",
): string {
  return payload.issueDate
    ? `${payload.number} วันที่: ${formatPrintDate(payload.issueDate, era)}`
    : payload.number;
}

export function dnHeaderPrefix(
  kind: DnRefKind | undefined,
): string {
  return kind === "quotation" ? "อ้างอิงใบเสนอราคา" : "อ้างอิงใบส่งของ";
}

/** Flatten blocks into per-line row plans (global numbers, header payloads). */
export function planDnRows(blocks: DnBlock[]): DnRowPlanEntry[] {
  const plan: DnRowPlanEntry[] = [];
  for (const block of blocks) {
    if (block.type === "single") {
      plan.push({
        item: block.item,
        number: `${block.s}`,
        header: null,
      });
    } else {
      const header: DnHeaderPayload = {
        g: block.g,
        number: block.number,
        issueDate: block.issueDate,
        kind: block.kind,
        soHeader: block.soHeader,
      };
      block.items.forEach((item, j) => {
        plan.push({
          item,
          number: `${block.g}.${j + 1}`,
          header: j === 0 ? header : null,
        });
      });
    }
  }
  return plan;
}

/* ============ DN section markers (multiple SO groups, opt-in) ============ */
/**
 * Section-header lines let one delivery note carry MORE THAN ONE reference
 * group (e.g. two customer SOs on the same trip). A marker is a plain line
 * item — qty 0, price 0, no source refs — whose line_note carries
 * DN_SECTION_TAG and whose item_name is the printed header text. Markers
 * never render as rows (see filterDnRenderLines); they split the lines
 * below them into a named "G / G.j" section.
 *
 * Markers are DN-only by construction (only the DN forms can create them),
 * so no schema change was needed: detection is purely conventional.
 */
export const DN_SECTION_TAG = "[DN_SECTION]";

type SectionMarkerLike = Pick<
  DocumentLineItem,
  "quantity" | "unit_price" | "source_document_id" | "source_line_item_id" | "line_note"
>;

export function isDnSectionMarker(item: SectionMarkerLike): boolean {
  if (item.quantity !== 0) return false;
  if ((Number(item.unit_price) || 0) !== 0) return false;
  if (item.source_document_id || item.source_line_item_id) return false;
  return String(item.line_note || "")
    .split(/\r?\n/)
    .some((noteLine) => noteLine.trim() === DN_SECTION_TAG);
}

/** Printed header text of a marker (null when blank — blank markers are ignored). */
export function getDnSectionHeaderText(
  item: Pick<DocumentLineItem, "item_name">,
): string | null {
  const text = String(item.item_name || "").trim();
  return text ? text : null;
}

/** Ordered section header texts in a line list — the invoice-freeze source. */
export function getDnSectionHeaders(
  lines: (SectionMarkerLike & Pick<DocumentLineItem, "item_name">)[],
): string[] {
  const headers: string[] = [];
  for (const item of lines) {
    if (!isDnSectionMarker(item)) continue;
    const text = getDnSectionHeaderText(item);
    if (text) headers.push(text);
  }
  return headers;
}

/**
 * Freeze encoding for multi-section headers: blank-filtered, newline-joined
 * into the single-text `invoice_delivery_notes.so_header` column. One header
 * per visual line — never `" / "`-joined soup. Inverse of
 * splitDnSectionHeaders.
 */
export function joinDnSectionHeaders(headers: (string | null | undefined)[]): string {
  return headers
    .map((h) => String(h || "").trim())
    .filter((h) => h !== "")
    .join("\n");
}

/** Split a frozen section-header value back into printable lines. */
export function splitDnSectionHeaders(value: string | null | undefined): string[] {
  return String(value || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/**
 * Which SO text an invoice line's group header shows. Section lines take
 * their own entry from the frozen newline-joined link header (falling back
 * to the whole value when the index is out of range); ungrouped lines keep
 * the whole value verbatim — the legacy path, so issued invoices never
 * change.
 */
export function resolveSectionSoHeader(
  linkSoHeader: string | null | undefined,
  section: number | null | undefined,
): string | null {
  const text = String(linkSoHeader || "").trim();
  if (!text) return null;
  if (section == null) return text;
  const parts = splitDnSectionHeaders(text);
  return parts[section] ?? text;
}

/**
 * Section membership of a DN's lines in document order (billing-time
 * snapshot): 0-based index among marker-led runs, null outside any section.
 * Mirrors buildDnSectionPlan's run-splitting exactly (blank markers end the
 * run without starting one), so the invoice groups what the DN shows.
 */
export function getDnLineSectionMap(
  lines: (SectionMarkerLike & Pick<DocumentLineItem, "item_name"> & { id: string })[],
): Map<string, number | null> {
  const map = new Map<string, number | null>();
  let section = -1;
  let inSection = false;
  for (const line of lines) {
    if (isDnSectionMarker(line)) {
      if (getDnSectionHeaderText(line)) {
        section += 1;
        inSection = true;
      } else {
        inSection = false;
      }
      continue;
    }
    map.set(line.id, inSection ? section : null);
  }
  return map;
}

/**
 * Form-facing display numbers for section-marker DN lines, mirroring
 * buildDnSectionPlan's printed hierarchy (groups `G`, children `G.j`).
 * Non-blank markers start a section; a blank marker ends one; lines inside a
 * section are numbered `G.j`, lines outside keep the shared top-level counter.
 * With no markers this degrades to plain `1, 2, 3`, so forms can always use
 * it while grouping is on. Keep in sync with buildDnSectionPlan.
 */
export function getDnSectionDisplayNumbers<
  T extends { id: string; isSectionMarker: boolean; item_name: string },
>(lines: T[]): Map<string, string> {
  const numbers = new Map<string, string>();
  let top = 0;
  let section = 0;
  let child = 0;
  let inSection = false;
  for (const line of lines) {
    if (line.isSectionMarker) {
      if (line.item_name.trim()) {
        top += 1;
        section = top;
        child = 0;
        inSection = true;
        numbers.set(line.id, String(section));
      } else {
        inSection = false;
      }
      continue;
    }
    if (inSection) {
      child += 1;
      numbers.set(line.id, `${section}.${child}`);
    } else {
      top += 1;
      numbers.set(line.id, String(top));
    }
  }
  return numbers;
}

/**
 * Ids of non-blank section markers that have no item lines under them before
 * the next marker (or the end of the list). Such headings are dropped from the
 * printout (buildDnSectionPlan only emits non-empty runs), so forms surface a
 * warning instead of letting the heading silently vanish.
 */
export function getDnSectionMarkersWithoutChildren<
  T extends { id: string; isSectionMarker: boolean; item_name: string },
>(lines: T[]): Set<string> {
  const empty = new Set<string>();
  let currentMarkerId: string | null = null;
  let hasChild = false;
  const flush = () => {
    if (currentMarkerId && !hasChild) empty.add(currentMarkerId);
  };
  for (const line of lines) {
    if (line.isSectionMarker) {
      flush();
      currentMarkerId = line.item_name.trim() ? line.id : null;
      hasChild = false;
    } else if (currentMarkerId) {
      hasChild = true;
    }
  }
  flush();
  return empty;
}

/**
 * Form insertion helpers for section markers (insert-anywhere UX).
 * Pure index math — shared by the DN forms so both compute identical
 * insertion points. Print output is unaffected: only the order of lines in
 * the array changes, which the row plan already derives from.
 */

/** Index at which a new marker goes to sit directly above `lineId`. */
export function findInsertIndexAboveLine<T extends { id: string }>(
  lines: T[],
  lineId: string,
): number {
  const index = lines.findIndex((line) => line.id === lineId);
  return index < 0 ? lines.length : index;
}

/**
 * Placement for the top-level "add heading" action.
 *
 * - Existing item lines with no headings yet: insert above the first item so
 *   those items immediately fall under the new heading instead of sitting
 *   orphaned above an empty trailing heading.
 * - Empty list or headings already present: append at the end (new section).
 * - Trailing blank heading: `null` — don't stack empty headings.
 */
export function findAddSectionMarkerIndex<
  T extends { isSectionMarker: boolean; item_name: string },
>(lines: T[]): number | null {
  const last = lines[lines.length - 1];
  if (last && last.isSectionMarker && !last.item_name.trim()) return null;
  if (lines.length === 0) return 0;
  if (lines.some((line) => line.isSectionMarker)) return lines.length;
  return 0;
}

export type DnNamedMarkerPlacement =
  | { mode: "add" }
  | { mode: "insert-above"; lineId: string };

export interface DnNamedMarkerInsertion<T> {
  lines: T[];
  inserted: boolean;
}

/**
 * Insert a named SO heading created by the add-SO panel.
 *
 * Unlike the old blank-marker shortcut, a non-empty heading from the modal is
 * never silently dropped: a blank heading adjacent to the insertion point is
 * replaced by the named one (preserving its position and the following items'
 * section). The `inserted` flag lets callers enable grouping/focus only when
 * the line list actually changed.
 */
export function insertDnNamedSectionMarker<
  T extends { id: string; isSectionMarker: boolean; item_name: string },
>(
  lines: T[],
  marker: T,
  placement: DnNamedMarkerPlacement,
): DnNamedMarkerInsertion<T> {
  if (!marker.isSectionMarker || !marker.item_name.trim()) {
    return { lines, inserted: false };
  }
  if (placement.mode === "add") {
    const last = lines[lines.length - 1];
    if (last && last.isSectionMarker && !last.item_name.trim()) {
      return { lines: [...lines.slice(0, -1), marker], inserted: true };
    }
    const index = findAddSectionMarkerIndex(lines) ?? lines.length;
    return {
      lines: [...lines.slice(0, index), marker, ...lines.slice(index)],
      inserted: true,
    };
  }
  const index = findInsertIndexAboveLine(lines, placement.lineId);
  const targetFound = index < lines.length && lines[index]?.id === placement.lineId;
  const previous = lines[index - 1];
  if (targetFound && previous && previous.isSectionMarker && !previous.item_name.trim()) {
    return {
      lines: [...lines.slice(0, index - 1), marker, ...lines.slice(index)],
      inserted: true,
    };
  }
  return {
    lines: [...lines.slice(0, index), marker, ...lines.slice(index)],
    inserted: true,
  };
}

/**
 * Index at which a new item goes to land at the end of the section led by
 * `markerId` (just before the next marker, or the end of the list).
 * Falls back to the end when the marker is unknown.
 */
export function findSectionEndIndex<
  T extends { id: string; isSectionMarker: boolean },
>(lines: T[], markerId: string): number {
  const markerIndex = lines.findIndex((line) => line.id === markerId);
  if (markerIndex < 0) return lines.length;
  let end = markerIndex + 1;
  while (end < lines.length && !lines[end].isSectionMarker) end += 1;
  return end;
}

/**
 * Form B deliverable item line: a named, non-marker line with positive send
 * quantity. Section badges, step summaries, review/footer counts and the
 * no-items validation must all agree on this definition.
 */
export function isDnDeliverableItemLine(line: {
  isSectionMarker: boolean;
  item_name: string;
  quantity: number;
}): boolean {
  return !line.isSectionMarker && line.item_name.trim() !== "" && Number(line.quantity) > 0;
}

/**
 * Count of named item lines under the section led by `markerId` (stops at
 * the next marker). Powers the section band's "N รายการ" label — unnamed
 * placeholder rows are not items yet.
 */
export function countSectionItems<
  T extends { id: string; isSectionMarker: boolean; item_name: string },
>(lines: T[], markerId: string): number {
  const markerIndex = lines.findIndex((line) => line.id === markerId);
  if (markerIndex < 0) return 0;
  let count = 0;
  for (let i = markerIndex + 1; i < lines.length && !lines[i].isSectionMarker; i += 1) {
    if (lines[i].item_name.trim()) count += 1;
  }
  return count;
}

/**
 * Display blocks derived from the flat marker/item line order (forms only —
 * the saved payload and print plan stay marker-based). A named SO marker
 * starts a section containing the following item lines until the next marker;
 * blank markers end a run without starting a section (their following lines
 * are ungrouped), matching getDnLineSectionMap and buildDnSectionPlan.
 */
export type DnSectionLineLike = {
  id: string;
  isSectionMarker: boolean;
  item_name: string;
};

export interface DnDisplaySection<T extends DnSectionLineLike> {
  kind: "section";
  key: string;
  marker: T;
  items: T[];
}

export interface DnDisplayUngrouped<T extends DnSectionLineLike> {
  kind: "ungrouped";
  key: string;
  lines: T[];
}

export type DnDisplayBlock<T extends DnSectionLineLike> =
  | DnDisplaySection<T>
  | DnDisplayUngrouped<T>;

export function deriveDnDisplayBlocks<T extends DnSectionLineLike>(
  lines: T[],
): DnDisplayBlock<T>[] {
  const blocks: DnDisplayBlock<T>[] = [];
  let currentSection: DnDisplaySection<T> | null = null;
  let currentUngrouped: DnDisplayUngrouped<T> | null = null;

  const openUngrouped = (firstLine: T): DnDisplayUngrouped<T> => {
    const block: DnDisplayUngrouped<T> = {
      kind: "ungrouped",
      key: `ungrouped:${firstLine.id}`,
      lines: [],
    };
    blocks.push(block);
    currentUngrouped = block;
    return block;
  };

  for (const line of lines) {
    if (line.isSectionMarker) {
      if (getDnSectionHeaderText(line)) {
        currentSection = null;
        currentUngrouped = null;
        const section: DnDisplaySection<T> = {
          kind: "section",
          key: `section:${line.id}`,
          marker: line,
          items: [],
        };
        blocks.push(section);
        currentSection = section;
      } else {
        // Blank markers are ignored as headings (ungrouped) and end the
        // current section run — same rule as print/display numbering.
        currentSection = null;
        const ungrouped = currentUngrouped ?? openUngrouped(line);
        ungrouped.lines.push(line);
      }
      continue;
    }

    if (currentSection) {
      currentSection.items.push(line);
    } else {
      const ungrouped = currentUngrouped ?? openUngrouped(line);
      ungrouped.lines.push(line);
    }
  }

  return blocks;
}

/** Ordered named SO headings with their named item-line counts (forms). */
export interface DnSectionSummary {
  markerId: string;
  name: string;
  itemCount: number;
}

export function getDnSectionSummaries<T extends DnSectionLineLike>(
  lines: T[],
): DnSectionSummary[] {
  return deriveDnDisplayBlocks(lines)
    .filter((block): block is DnDisplaySection<T> => block.kind === "section")
    .map((block) => ({
      markerId: block.marker.id,
      name: block.marker.item_name.trim(),
      itemCount: block.items.filter((item) => item.item_name.trim() !== "").length,
    }));
}

/** Marker id of the named section holding each item line (null = ungrouped). */
export function getDnLineSectionMarkerIds<T extends DnSectionLineLike>(
  lines: T[],
): Map<string, string | null> {
  const sectionByLine = new Map<string, string | null>();
  for (const block of deriveDnDisplayBlocks(lines)) {
    if (block.kind === "section") {
      for (const item of block.items) sectionByLine.set(item.id, block.marker.id);
    } else {
      for (const item of block.lines) {
        if (!item.isSectionMarker) sectionByLine.set(item.id, null);
      }
    }
  }
  return sectionByLine;
}

/**
 * Named headings whose trimmed, case-insensitive text collides with another
 * heading — marker id → canonical first-written name. Non-blocking warning.
 */
export function getDnDuplicateSectionMarkers<T extends DnSectionLineLike>(
  lines: T[],
): Map<string, string> {
  const groups = new Map<string, { name: string; ids: string[] }>();
  for (const line of lines) {
    if (!line.isSectionMarker) continue;
    const name = getDnSectionHeaderText(line);
    if (!name) continue;
    const key = name.toLowerCase();
    const existing = groups.get(key);
    if (existing) existing.ids.push(line.id);
    else groups.set(key, { name, ids: [line.id] });
  }
  const duplicates = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.ids.length < 2) continue;
    for (const id of group.ids) duplicates.set(id, group.name);
  }
  return duplicates;
}

export type DnSectionMoveTarget =
  | { kind: "ungrouped" }
  | { kind: "section"; markerId: string };

/**
 * Move one item line to the end of a named SO section, or into the ungrouped
 * area (appended after any leading ungrouped lines before the first named
 * section). Removes and reinserts the same line — never duplicates or deletes.
 * Returns null when the source/target is invalid so callers keep state.
 */
export function moveDnLineToSection<T extends DnSectionLineLike>(
  lines: T[],
  lineId: string,
  target: DnSectionMoveTarget,
): T[] | null {
  const fromIndex = lines.findIndex((line) => line.id === lineId);
  if (fromIndex < 0) return null;
  const moving = lines[fromIndex];
  if (moving.isSectionMarker) return null;
  if (target.kind === "section") {
    const marker = lines.find((line) => line.id === target.markerId);
    if (!marker || !marker.isSectionMarker || !getDnSectionHeaderText(marker)) return null;
  }
  const without = [...lines.slice(0, fromIndex), ...lines.slice(fromIndex + 1)];
  let insertAt: number;
  if (target.kind === "ungrouped") {
    const firstNamed = without.findIndex(
      (line) => line.isSectionMarker && getDnSectionHeaderText(line) != null,
    );
    insertAt = firstNamed < 0 ? without.length : firstNamed;
  } else {
    insertAt = findSectionEndIndex(without, target.markerId);
  }
  without.splice(insertAt, 0, moving);
  return without;
}

/**
 * Remove one section marker (named or blank) and relocate its following
 * non-marker run into the ungrouped area before the first remaining named
 * section. In the flat marker model this keeps those items ungrouped instead
 * of letting them fall under the previous SO. Deleting the first/only heading
 * keeps its items in place (now ungrouped). Returns null for invalid input.
 */
export function removeDnSectionMarker<T extends DnSectionLineLike>(
  lines: T[],
  markerId: string,
): T[] | null {
  const markerIndex = lines.findIndex((line) => line.id === markerId);
  if (markerIndex < 0 || !lines[markerIndex].isSectionMarker) return null;
  let runEnd = markerIndex + 1;
  while (runEnd < lines.length && !lines[runEnd].isSectionMarker) runEnd += 1;
  const run = lines.slice(markerIndex + 1, runEnd);
  const remaining = [...lines.slice(0, markerIndex), ...lines.slice(runEnd)];
  if (run.length === 0) return remaining;
  const firstNamedRemaining = remaining.findIndex(
    (line) => line.isSectionMarker && getDnSectionHeaderText(line) != null,
  );
  const insertAt =
    firstNamedRemaining >= 0
      ? firstNamedRemaining
      : Math.min(markerIndex, remaining.length);
  return [...remaining.slice(0, insertAt), ...run, ...remaining.slice(insertAt)];
}

/**
 * Reorder whole named SO sections (marker + its following item lines until the
 * next marker) as units. Named sections swap their positions in the run
 * sequence; leading/intervening ungrouped runs (blank markers, loose lines)
 * stay in place so no item is reassigned to another SO. Returns null at the
 * ends or for invalid markers.
 */
export function moveDnSection<T extends DnSectionLineLike>(
  lines: T[],
  markerId: string,
  direction: "up" | "down",
): T[] | null {
  const markerIndex = lines.findIndex((line) => line.id === markerId);
  if (
    markerIndex < 0 ||
    !lines[markerIndex].isSectionMarker ||
    !getDnSectionHeaderText(lines[markerIndex])
  ) {
    return null;
  }
  const leading: T[] = [];
  let cursor = 0;
  while (cursor < lines.length && !lines[cursor].isSectionMarker) {
    leading.push(lines[cursor]);
    cursor += 1;
  }
  const runs: T[][] = [];
  while (cursor < lines.length) {
    const start = cursor;
    cursor += 1;
    while (cursor < lines.length && !lines[cursor].isSectionMarker) cursor += 1;
    runs.push(lines.slice(start, cursor));
  }
  const runIndex = runs.findIndex((run) => run[0].id === markerId);
  if (runIndex < 0) return null;
  const namedRunIndices = runs
    .map((run, index) => (getDnSectionHeaderText(run[0]) ? index : -1))
    .filter((index) => index >= 0);
  const position = namedRunIndices.indexOf(runIndex);
  if (position < 0) return null;
  const targetPosition = direction === "up" ? position - 1 : position + 1;
  if (targetPosition < 0 || targetPosition >= namedRunIndices.length) return null;
  const targetRunIndex = namedRunIndices[targetPosition];
  const reordered = runs.slice();
  [reordered[runIndex], reordered[targetRunIndex]] = [
    reordered[targetRunIndex],
    reordered[runIndex],
  ];
  return [...leading, ...reordered.flat()];
}

/**
 * Insert a new item line at the end of the section led by `markerId`, or at
 * the global end when the anchor is absent/gone (global add / fallback).
 */
export function insertDnLineIntoSection<T extends DnSectionLineLike>(
  lines: T[],
  line: T,
  markerId: string | null,
): T[] {
  if (!markerId) return [...lines, line];
  const markerExists = lines.some(
    (candidate) => candidate.id === markerId && candidate.isSectionMarker,
  );
  if (!markerExists) return [...lines, line];
  const index = findSectionEndIndex(lines, markerId);
  return [...lines.slice(0, index), line, ...lines.slice(index)];
}

/** Count every non-marker row under a marker (named or unnamed) until the next marker. */
export function countDnSectionRows<T extends DnSectionLineLike>(
  lines: T[],
  markerId: string,
): number {
  const markerIndex = lines.findIndex((line) => line.id === markerId);
  if (markerIndex < 0 || !lines[markerIndex].isSectionMarker) return 0;
  let count = 0;
  for (let cursor = markerIndex + 1; cursor < lines.length; cursor += 1) {
    if (lines[cursor].isSectionMarker) break;
    count += 1;
  }
  return count;
}

/**
 * Legacy single-header conversion (form unification): the old whole-doc
 * `dn_so_header` field and marker lines are the same concept, so forms
 * offer only markers. When an old draft carries header text but no markers,
 * the form prepends one marker with this text and saves `dn_so_header:
 * null` — the printed single group is output-identical either way (see
 * equivalence test). Returns null when there is nothing to convert.
 */
export function getLegacyDnHeaderForConversion(
  lines: SectionMarkerLike[],
  dnSoHeader: string | null | undefined,
): string | null {
  const text = String(dnSoHeader || "").trim();
  if (!text) return null;
  if (lines.some((item) => isDnSectionMarker(item))) return null;
  return text;
}

  /**
   * Multi-section row plan for a DN carrying section markers. Marker-led
   * runs become flat "G / G.j" sections headed by the marker text (no sum
   * footer — DN amounts are usually hidden, same as buildDnSoHeaderPlan);
   * unmarked runs behave exactly like today (auto source groups or flat
   * singles, sharing one continuous top-level sequence with the sections).
   * Every non-blank section gets its header row first, even for one item.
   * With no markers this is byte-identical to planDnRows(buildDnBlocks()).
   */
export function buildDnSectionPlan(
  renderableLines: DocumentLineItem[],
  refMap: DnRefMap,
): DnRowPlanEntry[] {
  if (!renderableLines.some((item) => isDnSectionMarker(item))) {
    return planDnRows(buildDnBlocks(renderableLines, refMap));
  }
  const plan: DnRowPlanEntry[] = [];
  let top = 0;
  let segment: DocumentLineItem[] = [];
  let sectionHeader: string | null = null;
  const flush = () => {
    if (segment.length === 0) {
      sectionHeader = null;
      return;
    }
    if (sectionHeader != null) {
      top += 1;
      const g = top;
      const header: DnHeaderPayload = {
        g,
        number: "",
        issueDate: null,
        kind: undefined,
        soHeader: sectionHeader,
      };
      segment.forEach((item, j) => {
        plan.push({
          item,
          number: `${g}.${j + 1}`,
          header: j === 0 ? header : null,
        });
      });
    } else {
      const blocks = buildDnBlocks(segment, refMap, top);
      plan.push(...planDnRows(blocks));
      for (const block of blocks) {
        top = Math.max(top, block.type === "group" ? block.g : block.s);
      }
    }
    segment = [];
    sectionHeader = null;
  };
  for (const item of renderableLines) {
    if (isDnSectionMarker(item)) {
      flush();
      sectionHeader = getDnSectionHeaderText(item);
      continue;
    }
    segment.push(item);
  }
  flush();
  return plan;
}
