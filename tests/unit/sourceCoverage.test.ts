import { describe, expect, it } from "vitest";
import { computeSourceCoverage } from "../../src/lib/sourceCoverage";

describe("computeSourceCoverage", () => {
  const sourceLines = [
    { id: "line-1", quantity: 10 },
    { id: "line-2", quantity: 4 },
    { id: "line-zero", quantity: 0 },
  ];

  it("sums active detail invoice lines and keeps remaining quantity", () => {
    const result = computeSourceCoverage(
      "dn-1",
      sourceLines,
      [
        {
          document_id: "inv-1",
          source_document_id: "dn-1",
          source_line_item_id: "line-1",
          quantity: 4,
        },
        {
          document_id: "inv-2",
          source_document_id: "dn-1",
          source_line_item_id: "line-1",
          quantity: 2,
        },
        {
          document_id: "inv-2",
          source_document_id: "dn-1",
          source_line_item_id: "line-2",
          quantity: 4,
        },
      ],
      new Set(["inv-1", "inv-2"]),
    );

    expect(result.referenceCovered).toBe(false);
    expect(result.byLineId.get("line-1")).toMatchObject({ billedQty: 6, remaining: 4 });
    expect(result.byLineId.get("line-2")).toMatchObject({ billedQty: 4, remaining: 0 });
    expect(result.byLineId.get("line-zero")).toMatchObject({ billedQty: 0, remaining: 0 });
    expect(result.hasBillable).toBe(true);
  });

  it("ignores zero-qty detail group markers and inactive invoices", () => {
    const result = computeSourceCoverage(
      "dn-1",
      sourceLines,
      [
        // Detail mode group marker: null source_line_item_id, qty 0.
        {
          document_id: "inv-1",
          source_document_id: "dn-1",
          source_line_item_id: null,
          quantity: 0,
        },
        // Lines from a voided / draft invoice must not count as coverage.
        {
          document_id: "inv-voided",
          source_document_id: "dn-1",
          source_line_item_id: "line-1",
          quantity: 10,
        },
        {
          document_id: "inv-1",
          source_document_id: "dn-1",
          source_line_item_id: "line-1",
          quantity: 10,
        },
      ],
      new Set(["inv-1"]),
    );

    expect(result.referenceCovered).toBe(false);
    expect(result.byLineId.get("line-1")).toMatchObject({ billedQty: 10, remaining: 0 });
    expect(result.byLineId.get("line-2")).toMatchObject({ billedQty: 0, remaining: 4 });
    // Marker did not hide the unbilled second line.
    expect(result.hasBillable).toBe(true);
  });

  it("treats a positive reference-mode row as full coverage (remaining 0)", () => {
    const result = computeSourceCoverage(
      "qt-1",
      sourceLines,
      [
        {
          document_id: "inv-ref",
          source_document_id: "qt-1",
          source_line_item_id: null,
          quantity: 1,
        },
      ],
      ["inv-ref"],
    );

    expect(result.referenceCovered).toBe(true);
    expect(result.byLineId.get("line-1")).toMatchObject({ billedQty: 10, remaining: 0 });
    expect(result.byLineId.get("line-2")).toMatchObject({ billedQty: 4, remaining: 0 });
    expect(result.hasBillable).toBe(false);
  });

  it("ignores reference rows from inactive invoices and other sources", () => {
    const result = computeSourceCoverage(
      "qt-1",
      sourceLines,
      [
        {
          document_id: "inv-voided",
          source_document_id: "qt-1",
          source_line_item_id: null,
          quantity: 1,
        },
        {
          document_id: "inv-other",
          source_document_id: "qt-2",
          source_line_item_id: null,
          quantity: 1,
        },
        {
          document_id: "inv-other",
          source_document_id: "qt-2",
          source_line_item_id: "line-1",
          quantity: 10,
        },
      ],
      new Set(["inv-other"]),
    );

    expect(result.referenceCovered).toBe(false);
    expect(result.byLineId.get("line-1")).toMatchObject({ billedQty: 0, remaining: 10 });
    expect(result.hasBillable).toBe(true);
  });

  it("treats a zero-line / all-zero-quantity source as having no billable remaining qty", () => {
    const empty = computeSourceCoverage("empty-src", [], [], new Set(["inv-1"]));
    expect(empty.referenceCovered).toBe(false);
    expect(empty.hasBillable).toBe(false);
    expect(empty.byLineId.size).toBe(0);

    const zeroQty = computeSourceCoverage(
      "zero-src",
      [{ id: "line-zero", quantity: 0 }],
      [
        {
          document_id: "inv-1",
          source_document_id: "zero-src",
          source_line_item_id: null,
          quantity: 0,
        },
      ],
      new Set(["inv-1"]),
    );
    expect(zeroQty.referenceCovered).toBe(false);
    expect(zeroQty.hasBillable).toBe(false);
    expect(zeroQty.byLineId.get("line-zero")).toMatchObject({ billedQty: 0, remaining: 0 });
  });

  it("clamps remaining at zero when detail billing exceeds the source quantity", () => {
    const result = computeSourceCoverage(
      "dn-1",
      [{ id: "line-1", quantity: 5 }],
      [
        {
          document_id: "inv-1",
          source_document_id: "dn-1",
          source_line_item_id: "line-1",
          quantity: 7,
        },
      ],
      new Set(["inv-1"]),
    );
    expect(result.byLineId.get("line-1")).toMatchObject({ billedQty: 7, remaining: 0 });
    expect(result.hasBillable).toBe(false);
  });
});
