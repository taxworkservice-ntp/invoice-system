import { describe, expect, it } from "vitest";
import {
  applyQuantityChange,
  baseQuantityForQuantity,
  baseQuantityState,
  deriveBasePerUnit,
} from "../../src/lib/baseQuantity";

describe("base quantity ratio", () => {
  it("derives the original base-per-unit ratio and falls back to 1:1", () => {
    expect(deriveBasePerUnit(36, 3)).toBe(12);
    expect(deriveBasePerUnit(100, 10)).toBe(10);
    expect(deriveBasePerUnit(null, 3)).toBe(1);
    expect(deriveBasePerUnit(0, 3)).toBe(1);
    expect(deriveBasePerUnit(24, 0)).toBe(1);
  });

  it("scales from the fixed ratio and rounds to 3 decimals", () => {
    expect(baseQuantityForQuantity(12, 1.5)).toBe(18);
    expect(baseQuantityForQuantity(12, 1)).toBe(12);
    expect(baseQuantityForQuantity(10 / 3, 1)).toBe(3.333);
    expect(baseQuantityForQuantity(12, 0)).toBe(0);
    expect(baseQuantityForQuantity(12, -2)).toBe(0);
  });

  it("keeps the carton ratio when quantity is cleared to zero then retyped", () => {
    // 3 cartons = 36 base pieces -> 12 base per carton.
    const original = baseQuantityState({ quantity: 3, baseQuantity: 36 });
    expect(original).toEqual({ quantity: 3, baseQuantity: 36, basePerUnit: 12 });

    // NumericInput emits 0 while the field is empty ("") mid-edit.
    const cleared = applyQuantityChange(original, 0);
    expect(cleared).toEqual({ quantity: 0, baseQuantity: 0, basePerUnit: 12 });

    const retyped = applyQuantityChange(cleared, 1.5);
    expect(retyped).toEqual({ quantity: 1.5, baseQuantity: 18, basePerUnit: 12 });

    // Replacing selected text with "0.5" also passes through 0 first.
    const replacing = applyQuantityChange(applyQuantityChange(original, 0), 0.5);
    expect(replacing.baseQuantity).toBe(6);
  });

  it("does not accumulate rounding drift across repeated edits", () => {
    // 3 units = 10 base -> ratio 10/3; editing to 1 and back to 3 restores 10.
    const original = baseQuantityState({ quantity: 3, baseQuantity: 10 });
    const one = applyQuantityChange(original, 1);
    expect(one.baseQuantity).toBe(3.333);
    const two = applyQuantityChange(one, 2);
    expect(two.baseQuantity).toBe(6.667);
    const back = applyQuantityChange(two, 3);
    expect(back.baseQuantity).toBe(10);
  });

  it("uses 1:1 for old rows with missing base_quantity and for non-carton lines", () => {
    const missing = baseQuantityState({ quantity: 3, baseQuantity: null });
    expect(missing).toEqual({ quantity: 3, baseQuantity: 3, basePerUnit: 1 });
    expect(applyQuantityChange(missing, 1.5).baseQuantity).toBe(1.5);

    const zeroQty = baseQuantityState({ quantity: 0, baseQuantity: null });
    expect(zeroQty.basePerUnit).toBe(1);
    expect(applyQuantityChange(zeroQty, 4).baseQuantity).toBe(4);
  });
});
