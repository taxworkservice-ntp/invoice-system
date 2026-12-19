import { describe, expect, it } from "vitest";
import {
  buildDnBlocks,
  buildDnSectionPlan,
  buildDnSoHeaderPlan,
  countDnSectionRows,
  countSectionItems,
  deriveDnDisplayBlocks,
  DN_SECTION_TAG,
  filterDnRefMarkers,
  filterDnRenderLines,
  findAddSectionMarkerIndex,
  findInsertIndexAboveLine,
  findSectionEndIndex,
  getDnDuplicateSectionMarkers,
  getDnLineSectionMap,
  getDnLineSectionMarkerIds,
  getDnSectionDisplayNumbers,
  getDnSectionHeaders,
  getDnSectionMarkersWithoutChildren,
  getDnSectionSummaries,
  getLegacyDnHeaderForConversion,
  insertDnLineIntoSection,
  insertDnNamedSectionMarker,
  isDnSectionMarker,
  joinDnSectionHeaders,
  moveDnLineToSection,
  moveDnSection,
  planDnRows,
  removeDnSectionMarker,
  resolveSectionSoHeader,
  splitDnSectionHeaders,
  type DnRefMap,
} from "../../src/lib/dnGroups";
import type { DocumentLineItem } from "../../src/types";

function line(overrides: Partial<DocumentLineItem> & { id: string }): DocumentLineItem {
  return {
    document_id: "doc-1",
    user_id: "user-1",
    item_id: null,
    item_name: "งานเคลือบ",
    line_note: null,
    item_sku: null,
    item_type: "service",
    unit: "ชิ้น",
    unit_price: 100,
    quantity: 1,
    base_quantity: null,
    discount_percent: 0,
    discount_amount: 0,
    qty_carton: null,
    carton_unit: null,
    source_document_id: null,
    source_line_item_id: null,
    source_delivered_qty: null,
    source_unit_price: null,
    image_url: null,
    line_total: 100,
    hide_amounts_on_print: false,
    sort_order: 0,
    created_at: "2026-09-14T00:00:00Z",
    ...overrides,
  };
}

function marker(id: string, header: string): DocumentLineItem {
  return line({
    id,
    item_name: header,
    line_note: DN_SECTION_TAG,
    unit_price: 0,
    quantity: 0,
    line_total: 0,
  });
}

describe("section marker predicate", () => {
  it("accepts qty-0 price-0 sourceless tagged lines only", () => {
    expect(isDnSectionMarker(marker("m", "SO1"))).toBe(true);
    // Tag may share the note with other text on its own line.
    expect(isDnSectionMarker({ ...marker("m2", "SO1"), line_note: `note\n${DN_SECTION_TAG}` })).toBe(true);
    expect(isDnSectionMarker(line({ id: "a" }))).toBe(false);
    expect(isDnSectionMarker({ ...marker("m3", "SO1"), quantity: 1 })).toBe(false);
    expect(isDnSectionMarker({ ...marker("m4", "SO1"), unit_price: 5 })).toBe(false);
    expect(
      isDnSectionMarker({ ...marker("m5", "SO1"), source_document_id: "dn-1" }),
    ).toBe(false);
    expect(isDnSectionMarker({ ...marker("m6", "SO1"), line_note: "[USAGE_BILL]" })).toBe(false);
    expect(isDnSectionMarker({ ...marker("m7", "SO1"), line_note: null })).toBe(false);
  });
});

describe("section header extraction", () => {
  it("returns ordered non-empty headers, skipping lines and blank markers", () => {
    const lines = [
      line({ id: "l1" }),
      marker("m1", "  SO1 Part no.2  "),
      line({ id: "l2" }),
      marker("m2", "   "),
      marker("m3", "SO2"),
    ];
    expect(getDnSectionHeaders(lines)).toEqual(["SO1 Part no.2", "SO2"]);
  });
});

describe("multi-section row plan", () => {
  it("numbers each section G / G.j with a continuous top sequence", () => {
    const lines = [
      marker("m1", "SO1"),
      line({ id: "l1" }),
      line({ id: "l2", item_name: "งานปั้ม" }),
      marker("m2", "SO2"),
      line({ id: "l3" }),
    ];
    const plan = buildDnSectionPlan(lines, {});
    expect(plan.map((p) => p.number)).toEqual(["1.1", "1.2", "2.1"]);
    expect(plan[0].header).toMatchObject({ g: 1, number: "", soHeader: "SO1" });
    expect(plan[1].header).toBeNull();
    expect(plan[2].header).toMatchObject({ g: 2, number: "", soHeader: "SO2" });
  });

  it("keeps unmarked runs on today's auto-grouping with shared numbering", () => {
    const lines = [
      line({ id: "l0" }),
      marker("m1", "SO1"),
      line({ id: "l1" }),
    ];
    const plan = buildDnSectionPlan(lines, {});
    expect(plan.map((p) => p.number)).toEqual(["1", "2.1"]);
    expect(plan[1].header).toMatchObject({ g: 2, soHeader: "SO1" });
  });

  it("gives a single-item section its own header row (like any section)", () => {
    const plan = buildDnSectionPlan([marker("m", "SO1"), line({ id: "l1" })], {});
    expect(plan).toHaveLength(1);
    expect(plan[0].number).toBe("1.1");
    expect(plan[0].header).toMatchObject({ g: 1, soHeader: "SO1" });
  });

  it("auto-groups source runs inside unmarked segments only", () => {
    const lines = [
      line({ id: "l1", source_document_id: "dn-1", source_line_item_id: "s1" }),
      line({ id: "l2", source_document_id: "dn-1", source_line_item_id: "s2" }),
      marker("m1", "SO1"),
      // Sourced lines under a marker stay flat — no nested G.j.k.
      line({ id: "l3", source_document_id: "dn-2", source_line_item_id: "s3" }),
      line({ id: "l4", source_document_id: "dn-2", source_line_item_id: "s4" }),
    ];
    const refMap: DnRefMap = {
      l1: { number: "DN-1", issue_date: null, kind: "delivery_note" },
      l2: { number: "DN-1", issue_date: null, kind: "delivery_note" },
      l3: { number: "DN-2", issue_date: null, kind: "delivery_note" },
      l4: { number: "DN-2", issue_date: null, kind: "delivery_note" },
    };
    const plan = buildDnSectionPlan(lines, refMap);
    expect(plan.map((p) => p.number)).toEqual(["1.1", "1.2", "2.1", "2.2"]);
    expect(plan[0].header).toMatchObject({ g: 1, number: "DN-1" });
    expect(plan[2].header).toMatchObject({ g: 2, number: "", soHeader: "SO1" });
  });

  it("ignores blank markers and drops trailing/duplicate markers", () => {
    const lines = [
      marker("m1", "   "),
      line({ id: "l1" }),
      marker("m2", "SO1"),
      marker("m3", "SO2"),
      line({ id: "l2" }),
      marker("m4", "SO-trailing"),
    ];
    const plan = buildDnSectionPlan(lines, {});
    // Blank marker: no section. m2 superseded by m3 (empty run). Trailing
    // marker has no lines — all vanish without a trace.
    expect(plan.map((p) => p.number)).toEqual(["1", "2.1"]);
    expect(plan[1].header).toMatchObject({ g: 2, soHeader: "SO2" });
  });

  it("is byte-identical to the legacy plan when no markers exist", () => {
    const lines = [
      line({ id: "l1", source_document_id: "dn-1", source_line_item_id: "s1" }),
      line({ id: "l2", source_document_id: "dn-1", source_line_item_id: "s2" }),
      line({ id: "l3" }),
    ];
    const refMap: DnRefMap = {
      l1: { number: "DN-1", issue_date: null, kind: "delivery_note" },
      l2: { number: "DN-1", issue_date: null, kind: "delivery_note" },
    };
    expect(buildDnSectionPlan(lines, refMap)).toEqual(planDnRows(buildDnBlocks(lines, refMap)));
  });
});

describe("legacy single-header conversion", () => {
  it("returns trimmed text only when a header exists and no markers do", () => {
    const lines = [line({ id: "l1" })];
    expect(getLegacyDnHeaderForConversion(lines, "  SO1 Part no.2  ")).toBe("SO1 Part no.2");
    expect(getLegacyDnHeaderForConversion(lines, null)).toBeNull();
    expect(getLegacyDnHeaderForConversion(lines, "   ")).toBeNull();
    expect(getLegacyDnHeaderForConversion([marker("m", "SO9"), ...lines], "SO1")).toBeNull();
  });

  it("a converted single marker prints exactly like the legacy whole-doc header", () => {
    const lines = [line({ id: "l1" }), line({ id: "l2", item_name: "งานปั้ม" })];
    const legacy = buildDnSoHeaderPlan(lines, "SO1");
    const converted = buildDnSectionPlan([marker("m", "SO1"), ...lines], {});
    expect(converted.map((p) => p.number)).toEqual(legacy.map((p) => p.number));
    expect(converted.map((p) => p.header)).toEqual(legacy.map((p) => p.header));
  });
});

describe("section header freeze encoding", () => {
  it("joins blank-filtered with newlines and splits back losslessly", () => {
    const joined = joinDnSectionHeaders(["  SO1  ", "", null, undefined, "SO2"]);
    expect(joined).toBe("SO1\nSO2");
    expect(splitDnSectionHeaders(joined)).toEqual(["SO1", "SO2"]);
    expect(splitDnSectionHeaders(null)).toEqual([]);
    expect(splitDnSectionHeaders("  ")).toEqual([]);
    // Legacy " / "-joined values stay one printable line (history untouched).
    expect(splitDnSectionHeaders("SO1 / SO2")).toEqual(["SO1 / SO2"]);
  });
});

describe("invoice section groups (one group per DN section)", () => {
  const sectionLines = [
    line({ id: "l1", source_document_id: "dn-1", source_line_item_id: "s1" }),
    line({ id: "l2", source_document_id: "dn-1", source_line_item_id: "s2" }),
    line({ id: "l3", source_document_id: "dn-1", source_line_item_id: "s3" }),
    line({ id: "l4", source_document_id: "dn-1", source_line_item_id: "s4" }),
  ];
  const sectionRef = (section: number | null, soHeader: string | null): DnRefMap[string] => ({
    number: "DN-2026-09-099",
    issue_date: "2026-09-13",
    kind: "delivery_note",
    soHeader,
    section,
  });

  it("getDnLineSectionMap mirrors the plan's run-splitting", () => {
    const dnLines = [
      line({ id: "u0" }),
      marker("m1", "SO1"),
      line({ id: "l1" }),
      line({ id: "l2" }),
      marker("mBlank", "   "),
      line({ id: "u1" }),
      marker("m2", "SO2"),
      line({ id: "l3" }),
    ];
    const map = getDnLineSectionMap(dnLines);
    expect(map.get("u0")).toBeNull();
    expect(map.get("l1")).toBe(0);
    expect(map.get("l2")).toBe(0);
    // Blank marker ends the run without starting one.
    expect(map.get("u1")).toBeNull();
    expect(map.get("l3")).toBe(1);
    expect(map.has("m1")).toBe(false);
  });

  it("resolveSectionSoHeader picks the section entry, legacy stays whole", () => {
    const frozen = "SO1\nSO2";
    expect(resolveSectionSoHeader(frozen, 0)).toBe("SO1");
    expect(resolveSectionSoHeader(frozen, 1)).toBe("SO2");
    expect(resolveSectionSoHeader(frozen, 9)).toBe(frozen);
    expect(resolveSectionSoHeader(frozen, null)).toBe(frozen);
    expect(resolveSectionSoHeader("SO1", null)).toBe("SO1");
    expect(resolveSectionSoHeader(null, 0)).toBeNull();
    expect(resolveSectionSoHeader("  ", 0)).toBeNull();
  });

  it("splits one DN into one group per section with continuous numbering", () => {
    const refMap: DnRefMap = {
      l1: sectionRef(0, "SO1"),
      l2: sectionRef(0, "SO1"),
      l3: sectionRef(1, "SO2"),
      l4: sectionRef(1, "SO2"),
    };
    const plan = planDnRows(buildDnBlocks(sectionLines, refMap));
    expect(plan.map((p) => p.number)).toEqual(["1.1", "1.2", "2.1", "2.2"]);
    expect(plan[0].header).toMatchObject({ g: 1, number: "DN-2026-09-099", soHeader: "SO1" });
    expect(plan[2].header).toMatchObject({ g: 2, number: "DN-2026-09-099", soHeader: "SO2" });
  });

  it("null sections keep the legacy single group byte-identical", () => {
    const refMap: DnRefMap = {
      l1: sectionRef(null, "SO1 / SO2"),
      l2: sectionRef(null, "SO1 / SO2"),
      l3: sectionRef(null, "SO1 / SO2"),
      l4: sectionRef(null, "SO1 / SO2"),
    };
    const plan = planDnRows(buildDnBlocks(sectionLines, refMap));
    expect(plan.map((p) => p.number)).toEqual(["1.1", "1.2", "1.3", "1.4"]);
    expect(plan[0].header).toMatchObject({ g: 1, soHeader: "SO1 / SO2" });
  });

  it("ungrouped lines form their own group keeping the whole frozen text", () => {
    const refMap: DnRefMap = {
      l1: sectionRef(null, "SO1\nSO2"),
      l2: sectionRef(0, "SO1"),
      l3: sectionRef(0, "SO1"),
      l4: sectionRef(1, "SO2"),
    };
    const plan = planDnRows(buildDnBlocks(sectionLines, refMap));
    expect(plan.map((p) => p.number)).toEqual(["1.1", "2.1", "2.2", "3.1"]);
  });
});

describe("marker stripping", () => {
  it("filterDnRenderLines drops markers but keeps ordinary lines", () => {
    const normal = line({ id: "l1" });
    const zeroQty = line({ id: "l2", quantity: 0, unit_price: 0, line_total: 0 });
    const lines = [normal, marker("m", "SO1"), zeroQty];
    expect(filterDnRenderLines(lines).map((l) => l.id)).toEqual(["l1", "l2"]);
  });

  it("filterDnRefMarkers keeps section markers for the row plan", () => {
    // Wiring invariant: the plan input must retain markers (they become
    // headers) while the rendered table drops them. Planning from
    // filterDnRenderLines output would silently lose every section.
    const lines = [marker("m", "SO1"), line({ id: "l1" })];
    expect(filterDnRefMarkers(lines).map((l) => l.id)).toEqual(["m", "l1"]);
    const plan = buildDnSectionPlan(filterDnRefMarkers(lines), {});
    expect(plan.map((p) => p.number)).toEqual(["1.1"]);
    expect(plan[0].header).toMatchObject({ g: 1, soHeader: "SO1" });
    expect(buildDnSectionPlan(filterDnRenderLines(lines), {}).map((p) => p.number)).toEqual(["1"]);
  });
});

describe("form display numbering", () => {
  const formLine = (id: string, isSectionMarker = false, item_name = id) => ({
    id,
    isSectionMarker,
    item_name,
  });

  it("numbers sections G and children G.j; ungrouped lines keep the top counter", () => {
    const lines = [
      formLine("a"),
      formLine("m1", true, "SO1"),
      formLine("b"),
      formLine("c"),
      formLine("m2", true, "SO2"),
      formLine("d"),
      formLine("e"),
    ];
    const numbers = getDnSectionDisplayNumbers(lines);
    // "e" trails the last section, so it stays a child (3.2) — only a blank
    // marker or the end of list can end a section without a new heading.
    expect([...numbers.values()]).toEqual(["1", "2", "2.1", "2.2", "3", "3.1", "3.2"]);
  });

  it("a blank marker ends the section without consuming a number", () => {
    const lines = [
      formLine("m1", true, "SO1"),
      formLine("a"),
      formLine("m2", true, "   "),
      formLine("b"),
    ];
    const numbers = getDnSectionDisplayNumbers(lines);
    expect(numbers.get("m1")).toBe("1");
    expect(numbers.get("a")).toBe("1.1");
    expect(numbers.has("m2")).toBe(false);
    expect(numbers.get("b")).toBe("2");
  });

  it("degrades to a plain sequence with no markers", () => {
    const numbers = getDnSectionDisplayNumbers([formLine("a"), formLine("b")]);
    expect([...numbers.values()]).toEqual(["1", "2"]);
  });
});

describe("headings without children", () => {
  const formLine = (id: string, isSectionMarker = false, item_name = id) => ({
    id,
    isSectionMarker,
    item_name,
  });

  it("flags a non-blank heading with no item lines before the next heading/end", () => {
    const lines = [
      formLine("m1", true, "SO1"),
      formLine("a"),
      formLine("m2", true, "SO2"),
      formLine("m3", true, "SO3"),
      formLine("b"),
    ];
    const empty = getDnSectionMarkersWithoutChildren(lines);
    expect(empty.has("m1")).toBe(false);
    expect(empty.has("m2")).toBe(true);
    expect(empty.has("m3")).toBe(false);
  });

  it("ignores blank headings (blank text is handled by save validation)", () => {
    const empty = getDnSectionMarkersWithoutChildren([formLine("m", true, "")]);
    expect(empty.size).toBe(0);
  });
});

describe("section insertion helpers", () => {
  const formLine = (id: string, isSectionMarker = false, item_name = id) => ({
    id,
    isSectionMarker,
    item_name,
  });

  it("inserts a marker directly above the target line", () => {
    const lines = [formLine("a"), formLine("b"), formLine("c")];
    expect(findInsertIndexAboveLine(lines, "a")).toBe(0);
    expect(findInsertIndexAboveLine(lines, "b")).toBe(1);
    expect(findInsertIndexAboveLine(lines, "c")).toBe(2);
  });

  it("falls back to the end for unknown ids and empty lists", () => {
    expect(findInsertIndexAboveLine([formLine("a")], "nope")).toBe(1);
    expect(findInsertIndexAboveLine([], "nope")).toBe(0);
  });

  it("ends a new item before the next marker (or the end of the list)", () => {
    const lines = [
      formLine("m1", true, "SO1"),
      formLine("a"),
      formLine("b"),
      formLine("m2", true, "SO2"),
      formLine("c"),
    ];
    expect(findSectionEndIndex(lines, "m1")).toBe(3);
    expect(findSectionEndIndex(lines, "m2")).toBe(5);
    expect(findSectionEndIndex(lines, "nope")).toBe(5);
  });

  it("counts only named items under a marker", () => {
    const lines = [
      formLine("m1", true, "SO1"),
      formLine("a"),
      formLine("blank", false, "   "),
      formLine("m2", true, "SO2"),
    ];
    expect(countSectionItems(lines, "m1")).toBe(1);
    expect(countSectionItems(lines, "m2")).toBe(0);
    expect(countSectionItems(lines, "nope")).toBe(0);
  });

  it("places a new top-level heading above the first item when no headings exist", () => {
    const lines = [formLine("a"), formLine("b")];
    const index = findAddSectionMarkerIndex(lines);
    expect(index).toBe(0);
    const inserted = [
      ...lines.slice(0, index!),
      formLine("m", true, "SO-2026-001"),
      ...lines.slice(index!),
    ];
    expect(countSectionItems(inserted, "m")).toBe(2);
    expect(findSectionEndIndex(inserted, "m")).toBe(3);
  });

  it("appends a new heading when the list is empty or headings already exist", () => {
    expect(findAddSectionMarkerIndex([])).toBe(0);
    const lines = [
      formLine("m1", true, "SO-1"),
      formLine("a"),
      formLine("m2", true, "SO-2"),
      formLine("b"),
    ];
    expect(findAddSectionMarkerIndex(lines)).toBe(lines.length);
  });

  it("refuses to stack a new heading under a trailing blank heading", () => {
    const lines = [
      formLine("m1", true, "SO-1"),
      formLine("a"),
      formLine("blank", true, "   "),
    ];
    expect(findAddSectionMarkerIndex(lines)).toBeNull();
  });
});

describe("inserting a named heading from the add-SO panel", () => {
  const formLine = (id: string, isSectionMarker = false, item_name = id) => ({
    id,
    isSectionMarker,
    item_name,
  });

  it("inserts at the normal add position and replaces a trailing blank heading", () => {
    const marker = formLine("new", true, "SO-2026-002");
    const atTop = insertDnNamedSectionMarker([formLine("a"), formLine("b")], marker, {
      mode: "add",
    });
    expect(atTop.inserted).toBe(true);
    expect(atTop.lines.map((line) => line.id)).toEqual(["new", "a", "b"]);
    expect(countSectionItems(atTop.lines, "new")).toBe(2);

    const replaced = insertDnNamedSectionMarker(
      [formLine("m1", true, "SO-1"), formLine("a"), formLine("blank", true, "  ")],
      marker,
      { mode: "add" },
    );
    expect(replaced.inserted).toBe(true);
    expect(replaced.lines.map((line) => line.id)).toEqual(["m1", "a", "new"]);
    expect(replaced.lines.some((line) => line.id === "blank")).toBe(false);
  });

  it("inserts above a target line and replaces an adjacent blank heading", () => {
    const marker = formLine("new", true, "SO-2");
    const replaced = insertDnNamedSectionMarker(
      [
        formLine("m1", true, "SO-1"),
        formLine("a"),
        formLine("blank", true, ""),
        formLine("b"),
      ],
      marker,
      { mode: "insert-above", lineId: "b" },
    );
    expect(replaced.inserted).toBe(true);
    expect(replaced.lines.map((line) => line.id)).toEqual(["m1", "a", "new", "b"]);
    const blocks = deriveDnDisplayBlocks(replaced.lines);
    expect(blocks.map((block) => block.kind)).toEqual(["section", "section"]);
    expect(blocks[1].kind === "section" && blocks[1].items.map((line) => line.id)).toEqual([
      "b",
    ]);

    const inserted = insertDnNamedSectionMarker(
      [formLine("m1", true, "SO-1"), formLine("a"), formLine("b")],
      marker,
      { mode: "insert-above", lineId: "b" },
    );
    expect(inserted.lines.map((line) => line.id)).toEqual(["m1", "a", "new", "b"]);
  });

  it("reports not inserted for a blank marker and leaves lines untouched", () => {
    const lines = [formLine("a")];
    const result = insertDnNamedSectionMarker(lines, formLine("blank", true, "   "), {
      mode: "add",
    });
    expect(result.inserted).toBe(false);
    expect(result.lines).toBe(lines);
  });
});

describe("display sections for the multi-SO form cards", () => {
  const formLine = (id: string, isSectionMarker = false, item_name = id) => ({
    id,
    isSectionMarker,
    item_name,
  });

  it("groups named headings with following items and keeps blank markers ungrouped", () => {
    const lines = [
      formLine("u0"),
      formLine("blank0", true, "  "),
      formLine("u1"),
      formLine("m1", true, "  SO1  "),
      formLine("a"),
      formLine("b"),
      formLine("blank1", true, ""),
      formLine("c"),
      formLine("m2", true, "SO2"),
      formLine("d"),
    ];
    const blocks = deriveDnDisplayBlocks(lines);
    expect(blocks.map((block) => block.kind)).toEqual([
      "ungrouped",
      "section",
      "ungrouped",
      "section",
    ]);
    const [u0, s1, u1, s2] = blocks;
    expect(u0.kind === "ungrouped" && u0.lines.map((line) => line.id)).toEqual([
      "u0",
      "blank0",
      "u1",
    ]);
    expect(s1.kind === "section" && s1.marker.id).toBe("m1");
    expect(s1.kind === "section" && s1.items.map((line) => line.id)).toEqual(["a", "b"]);
    expect(u1.kind === "ungrouped" && u1.lines.map((line) => line.id)).toEqual([
      "blank1",
      "c",
    ]);
    expect(s2.kind === "section" && s2.marker.id).toBe("m2");
    expect(s2.kind === "section" && s2.items.map((line) => line.id)).toEqual(["d"]);
  });

  it("keeps every line when no named headings exist", () => {
    const lines = [formLine("a"), formLine("b")];
    const blocks = deriveDnDisplayBlocks(lines);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].kind).toBe("ungrouped");
    expect(blocks[0].kind === "ungrouped" && blocks[0].lines.map((l) => l.id)).toEqual([
      "a",
      "b",
    ]);
  });

  it("summarises named headings with named item counts and trimmed names", () => {
    const lines = [
      formLine("m1", true, "  SO1  "),
      formLine("a"),
      formLine("unnamed", false, "   "),
      formLine("b"),
      formLine("m2", true, "SO2"),
      formLine("c"),
    ];
    expect(getDnSectionSummaries(lines)).toEqual([
      { markerId: "m1", name: "SO1", itemCount: 2 },
      { markerId: "m2", name: "SO2", itemCount: 1 },
    ]);
    expect([...getDnLineSectionMarkerIds(lines).entries()]).toEqual([
      ["a", "m1"],
      ["unnamed", "m1"],
      ["b", "m1"],
      ["c", "m2"],
    ]);
  });

  it("flags duplicate trimmed case-insensitive headings without blocking", () => {
    const lines = [
      formLine("m1", true, "SO-1"),
      formLine("a"),
      formLine("m2", true, "  so-1 "),
      formLine("b"),
      formLine("m3", true, "SO-2"),
      formLine("m4", true, "SO-2"),
      formLine("c"),
    ];
    const duplicates = getDnDuplicateSectionMarkers(lines);
    expect(duplicates.get("m1")).toBe("SO-1");
    expect(duplicates.get("m2")).toBe("SO-1");
    expect(duplicates.get("m3")).toBe("SO-2");
    expect(duplicates.get("m4")).toBe("SO-2");
    // Unique headings are never flagged.
    expect(getDnDuplicateSectionMarkers([formLine("m1", true, "SO-1"), formLine("a")]).size).toBe(
      0,
    );
  });
});

describe("move item to SO section", () => {
  const formLine = (id: string, isSectionMarker = false, item_name = id) => ({
    id,
    isSectionMarker,
    item_name,
  });
  const ids = (lines: { id: string }[]) => lines.map((line) => line.id);
  const base = () => [
    formLine("m1", true, "SO1"),
    formLine("a"),
    formLine("b"),
    formLine("m2", true, "SO2"),
    formLine("c"),
  ];

  it("inserts at the end of the target section, before the next marker or end", () => {
    expect(ids(moveDnLineToSection(base(), "b", { kind: "section", markerId: "m2" })!)).toEqual([
      "m1",
      "a",
      "m2",
      "c",
      "b",
    ]);
    expect(ids(moveDnLineToSection(base(), "c", { kind: "section", markerId: "m1" })!)).toEqual([
      "m1",
      "a",
      "b",
      "c",
      "m2",
    ]);
    // Moving the last item of a section to its own end keeps the order.
    expect(ids(moveDnLineToSection(base(), "b", { kind: "section", markerId: "m1" })!)).toEqual(
      ids(base()),
    );
  });

  it("moves a line out to the ungrouped top without duplicating or dropping lines", () => {
    const moved = moveDnLineToSection(base(), "b", { kind: "ungrouped" })!;
    expect(ids(moved)).toEqual(["b", "m1", "a", "m2", "c"]);
    expect(moved).toHaveLength(base().length);
    expect(new Set(ids(moved)).size).toBe(base().length);
    // It is now outside every named section by the shared display derivation.
    expect(getDnLineSectionMarkerIds(moved).get("b")).toBeNull();
  });

  it("moves ungrouped lines into a named section", () => {
    const lines = [formLine("u"), formLine("m1", true, "SO1"), formLine("a")];
    const moved = moveDnLineToSection(lines, "u", { kind: "section", markerId: "m1" })!;
    expect(ids(moved)).toEqual(["m1", "a", "u"]);
    expect(getDnLineSectionMarkerIds(moved).get("u")).toBe("m1");
  });

  it("returns null for invalid source or target so callers keep state", () => {
    expect(moveDnLineToSection(base(), "missing", { kind: "ungrouped" })).toBeNull();
    expect(moveDnLineToSection(base(), "m1", { kind: "ungrouped" })).toBeNull();
    expect(moveDnLineToSection(base(), "a", { kind: "section", markerId: "missing" })).toBeNull();
    const withBlank = [...base(), formLine("blank", true, "   ")];
    expect(
      moveDnLineToSection(withBlank, "a", { kind: "section", markerId: "blank" }),
    ).toBeNull();
    expect(
      moveDnLineToSection(base(), "a", { kind: "section", markerId: "a" }),
    ).toBeNull();
  });

  it("appends ungrouped moves after existing leading ungrouped lines before the first SO", () => {
    const lines = [formLine("u"), formLine("m1", true, "SO1"), formLine("a"), formLine("b")];
    const moved = moveDnLineToSection(lines, "b", { kind: "ungrouped" })!;
    expect(ids(moved)).toEqual(["u", "b", "m1", "a"]);
    expect(getDnLineSectionMarkerIds(moved).get("b")).toBeNull();
    expect(getDnLineSectionMarkerIds(moved).get("u")).toBeNull();
  });
});

describe("delete SO heading keeps its items ungrouped", () => {
  const formLine = (id: string, isSectionMarker = false, item_name = id) => ({
    id,
    isSectionMarker,
    item_name,
  });
  const ids = (lines: { id: string }[]) => lines.map((line) => line.id);

  it("moves a middle section's items to the ungrouped area without touching neighbors", () => {
    const lines = [
      formLine("m1", true, "SO1"),
      formLine("a"),
      formLine("m2", true, "SO2"),
      formLine("b"),
      formLine("m3", true, "SO3"),
      formLine("c"),
    ];
    const removed = removeDnSectionMarker(lines, "m2")!;
    expect(ids(removed)).toEqual(["b", "m1", "a", "m3", "c"]);
    // Same line objects, no payload/identity rewrite.
    expect(removed.find((line) => line.id === "a")).toBe(lines[1]);
    expect(removed.find((line) => line.id === "b")).toBe(lines[3]);
    const sectionOf = getDnLineSectionMarkerIds(removed);
    expect(sectionOf.get("b")).toBeNull();
    expect(sectionOf.get("a")).toBe("m1");
    expect(sectionOf.get("c")).toBe("m3");
    const blocks = deriveDnDisplayBlocks(removed);
    expect(blocks.map((block) => block.kind)).toEqual(["ungrouped", "section", "section"]);
    expect(blocks[0].kind === "ungrouped" && ids(blocks[0].lines)).toEqual(["b"]);
  });

  it("keeps print grouping aligned after deleting a middle heading", () => {
    const markerLine = (id: string, header: string) => ({
      ...marker(id, header),
      isSectionMarker: true,
    });
    const itemLine = (id: string) => ({
      ...line({ id }),
      isSectionMarker: false,
    });
    const lines = [
      markerLine("m1", "SO1"),
      itemLine("a"),
      markerLine("m2", "SO2"),
      itemLine("b"),
      markerLine("m3", "SO3"),
      itemLine("c"),
    ];
    const removed = removeDnSectionMarker(lines, "m2")!;
    const plan = buildDnSectionPlan(removed, {});
    expect(plan.map((entry) => entry.number)).toEqual(["1", "2.1", "3.1"]);
    expect(plan[0].header).toBeNull();
    expect(plan[1].header).toMatchObject({ soHeader: "SO1" });
    expect(plan[2].header).toMatchObject({ soHeader: "SO3" });
  });

  it("removing a blank marker between sections keeps following items ungrouped", () => {
    const lines = [
      formLine("m1", true, "SO1"),
      formLine("a"),
      formLine("blank", true, "  "),
      formLine("b"),
      formLine("m2", true, "SO2"),
      formLine("c"),
    ];
    const removed = removeDnSectionMarker(lines, "blank")!;
    expect(ids(removed)).toEqual(["b", "m1", "a", "m2", "c"]);
    const sectionOf = getDnLineSectionMarkerIds(removed);
    expect(sectionOf.get("b")).toBeNull();
    expect(sectionOf.get("a")).toBe("m1");
    expect(sectionOf.get("c")).toBe("m2");
  });

  it("deleting the first section moves its items before the next SO, and the only section leaves items ungrouped", () => {
    const lines = [
      formLine("m1", true, "SO1"),
      formLine("a"),
      formLine("m2", true, "SO2"),
      formLine("b"),
    ];
    const first = removeDnSectionMarker(lines, "m1")!;
    expect(ids(first)).toEqual(["a", "m2", "b"]);
    expect(getDnLineSectionMarkerIds(first).get("a")).toBeNull();
    expect(getDnLineSectionMarkerIds(first).get("b")).toBe("m2");

    const only = removeDnSectionMarker(
      [formLine("m1", true, "SO1"), formLine("a"), formLine("b")],
      "m1",
    )!;
    expect(ids(only)).toEqual(["a", "b"]);
    expect([...getDnLineSectionMarkerIds(only).values()]).toEqual([null, null]);
  });

  it("handles multiple sections and leading ungrouped lines", () => {
    const lines = [
      formLine("u"),
      formLine("m1", true, "SO1"),
      formLine("a"),
      formLine("m2", true, "SO2"),
      formLine("b"),
      formLine("m3", true, "SO3"),
      formLine("c"),
    ];
    const removed = removeDnSectionMarker(lines, "m3")!;
    expect(ids(removed)).toEqual(["u", "c", "m1", "a", "m2", "b"]);
    const sectionOf = getDnLineSectionMarkerIds(removed);
    expect(sectionOf.get("u")).toBeNull();
    expect(sectionOf.get("c")).toBeNull();
    expect(sectionOf.get("a")).toBe("m1");
    expect(sectionOf.get("b")).toBe("m2");
  });

  it("returns null for invalid ids and non-marker lines", () => {
    const lines = [formLine("m1", true, "SO1"), formLine("a")];
    expect(removeDnSectionMarker(lines, "missing")).toBeNull();
    expect(removeDnSectionMarker(lines, "a")).toBeNull();
  });
});

describe("move whole SO section blocks", () => {
  const formLine = (id: string, isSectionMarker = false, item_name = id) => ({
    id,
    isSectionMarker,
    item_name,
  });
  const ids = (lines: { id: string }[] | null) => (lines ?? []).map((line) => line.id);

  it("swaps non-empty sections with their items as a unit and disables edges", () => {
    const lines = [
      formLine("m1", true, "SO1"),
      formLine("a"),
      formLine("m2", true, "SO2"),
      formLine("b"),
    ];
    expect(ids(moveDnSection(lines, "m2", "up"))).toEqual(["m2", "b", "m1", "a"]);
    expect(ids(moveDnSection(lines, "m1", "down"))).toEqual(["m2", "b", "m1", "a"]);
    expect(moveDnSection(lines, "m1", "up")).toBeNull();
    expect(moveDnSection(lines, "m2", "down")).toBeNull();
    // Items remain attached to their own heading.
    const moved = moveDnSection(lines, "m2", "up")!;
    const sectionOf = getDnLineSectionMarkerIds(moved);
    expect(sectionOf.get("a")).toBe("m1");
    expect(sectionOf.get("b")).toBe("m2");
  });

  it("keeps leading and intervening ungrouped runs in place", () => {
    const lines = [
      formLine("u"),
      formLine("m1", true, "SO1"),
      formLine("a"),
      formLine("blank", true, "   "),
      formLine("x"),
      formLine("m2", true, "SO2"),
      formLine("b"),
    ];
    const moved = moveDnSection(lines, "m2", "up")!;
    expect(ids(moved)).toEqual(["u", "m2", "b", "blank", "x", "m1", "a"]);
    const sectionOf = getDnLineSectionMarkerIds(moved);
    expect(sectionOf.get("u")).toBeNull();
    expect(sectionOf.get("x")).toBeNull();
    expect(sectionOf.get("b")).toBe("m2");
    expect(sectionOf.get("a")).toBe("m1");
  });

  it("swaps across three sections and rejects invalid markers", () => {
    const lines = [
      formLine("m1", true, "SO1"),
      formLine("a"),
      formLine("m2", true, "SO2"),
      formLine("b"),
      formLine("m3", true, "SO3"),
      formLine("c"),
    ];
    expect(ids(moveDnSection(lines, "m2", "up"))).toEqual(["m2", "b", "m1", "a", "m3", "c"]);
    expect(ids(moveDnSection(lines, "m2", "down"))).toEqual(["m1", "a", "m3", "c", "m2", "b"]);
    expect(moveDnSection(lines, "missing", "up")).toBeNull();
    expect(moveDnSection(lines, "a", "up")).toBeNull();
    const withBlank = [formLine("blank", true, "   "), formLine("m1", true, "SO1"), formLine("a")];
    expect(moveDnSection(withBlank, "blank", "down")).toBeNull();
  });
});

describe("insert new item into anchored SO section", () => {
  const formLine = (id: string, isSectionMarker = false, item_name = id) => ({
    id,
    isSectionMarker,
    item_name,
  });
  const ids = (lines: { id: string }[]) => lines.map((line) => line.id);

  it("inserts at the section end before the next heading", () => {
    const lines = [
      formLine("m1", true, "SO1"),
      formLine("a"),
      formLine("m2", true, "SO2"),
      formLine("b"),
    ];
    const inserted = insertDnLineIntoSection(lines, formLine("new"), "m1");
    expect(ids(inserted)).toEqual(["m1", "a", "new", "m2", "b"]);
    expect(ids(insertDnLineIntoSection(lines, formLine("new"), "m2"))).toEqual([
      "m1",
      "a",
      "m2",
      "b",
      "new",
    ]);
  });

  it("falls back to the global end without an anchor or when the anchor is gone", () => {
    const lines = [formLine("m1", true, "SO1"), formLine("a")];
    expect(ids(insertDnLineIntoSection(lines, formLine("new"), null))).toEqual([
      "m1",
      "a",
      "new",
    ]);
    expect(ids(insertDnLineIntoSection(lines, formLine("new"), "missing"))).toEqual([
      "m1",
      "a",
      "new",
    ]);
  });

  it("counts all rows (including unnamed) under a heading", () => {
    const lines = [
      formLine("m1", true, "SO1"),
      formLine("a"),
      formLine("unnamed", false, "  "),
      formLine("m2", true, "SO2"),
      formLine("b"),
    ];
    expect(countDnSectionRows(lines, "m1")).toBe(2);
    expect(countDnSectionRows(lines, "m2")).toBe(1);
    expect(countDnSectionRows(lines, "missing")).toBe(0);
    expect(countDnSectionRows(lines, "a")).toBe(0);
  });
});
