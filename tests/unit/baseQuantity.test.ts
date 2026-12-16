import { describe, expect, it } from "vitest";
import { scaleBaseQuantity } from "../../src/lib/baseQuantity";

describe("scaleBaseQuantity", () => {
  it("preserves the original base/quantity ratio when quantity shrinks", () => {
    // 3 cartons = 36 base pieces -> billing 1.5 cartons returns 18 pieces.
    expect(scaleBaseQuantity(3, 36, 1.5)).toBe(18);
    expect(scaleBaseQuantity(3, 36, 1)).toBe(12);
  });

  it("scales up when quantity increases", () => {
    expect(scaleBaseQuantity(2, 10, 5)).toBe(25);
  });

  it("falls back to 1:1 when there is no previous ratio", () => {
    expect(scaleBaseQuantity(0, 0, 4)).toBe(4);
    expect(scaleBaseQuantity(4, 0, 2)).toBe(2);
  });

  it("rounds to 3 decimals and clamps zero/non-positive quantity", () => {
    expect(scaleBaseQuantity(3, 10, 1)).toBe(3.333);
    expect(scaleBaseQuantity(3, 36, 0)).toBe(0);
    expect(scaleBaseQuantity(3, 36, -2)).toBe(0);
  });
});
