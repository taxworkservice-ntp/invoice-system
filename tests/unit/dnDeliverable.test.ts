import { describe, expect, it } from "vitest";
import { isDnDeliverableItemLine } from "../../src/lib/dnGroups";

describe("isDnDeliverableItemLine", () => {
  it("counts named non-marker lines with a positive quantity", () => {
    expect(
      isDnDeliverableItemLine({ isSectionMarker: false, item_name: "สินค้า A", quantity: 1 }),
    ).toBe(true);
    expect(
      isDnDeliverableItemLine({ isSectionMarker: false, item_name: "สินค้า A", quantity: 0.5 }),
    ).toBe(true);
  });

  it("excludes qty-0 named lines, unnamed lines and section markers", () => {
    expect(
      isDnDeliverableItemLine({ isSectionMarker: false, item_name: "สินค้า A", quantity: 0 }),
    ).toBe(false);
    expect(
      isDnDeliverableItemLine({ isSectionMarker: false, item_name: "", quantity: 3 }),
    ).toBe(false);
    expect(
      isDnDeliverableItemLine({ isSectionMarker: false, item_name: "   ", quantity: 3 }),
    ).toBe(false);
    expect(
      isDnDeliverableItemLine({ isSectionMarker: true, item_name: "SO-1", quantity: 1 }),
    ).toBe(false);
  });
});
