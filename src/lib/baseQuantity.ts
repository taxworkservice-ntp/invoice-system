const EPS = 1e-9;

function round3(value: number): number {
  return Math.round((value + Number.EPSILON) * 1000) / 1000;
}

export interface BaseQuantityState {
  quantity: number;
  baseQuantity: number;
  /** Original base units per billed unit; preserved across quantity edits. */
  basePerUnit: number;
}

/**
 * Derive the fixed base-units-per-unit ratio from a loaded line. Falls back
 * to 1:1 for non-carton lines, missing base_quantity, or invalid/zero
 * original quantity so editing never loses the original conversion.
 */
export function deriveBasePerUnit(
  baseQuantity: number | null | undefined,
  quantity: number | null | undefined,
): number {
  const base = Number(baseQuantity);
  const qty = Number(quantity);
  if (Number.isFinite(base) && base > 0 && Number.isFinite(qty) && qty > 0) {
    return base / qty;
  }
  return 1;
}

export function baseQuantityForQuantity(
  basePerUnit: number,
  quantity: number | null | undefined,
): number {
  const qty = Number(quantity) || 0;
  if (qty <= 0) return 0;
  const ratio = Number(basePerUnit);
  const safeRatio = Number.isFinite(ratio) && ratio > EPS ? ratio : 1;
  return round3(safeRatio * qty);
}

/**
 * Build the editable credit-note line's base quantity state from a loaded
 * line (base_quantity falls back to quantity for old/non-carton rows).
 */
export function baseQuantityState(input: {
  quantity?: number | null;
  baseQuantity?: number | null;
}): BaseQuantityState {
  const quantity = Number(input.quantity) || 0;
  const baseQuantity = Number(input.baseQuantity ?? input.quantity) || 0;
  return {
    quantity,
    baseQuantity,
    basePerUnit: deriveBasePerUnit(baseQuantity, quantity),
  };
}

/**
 * Apply a quantity edit while keeping the original base-unit ratio.
 * Clearing the field to 0 resets only the current base quantity; typing the
 * next value recomputes from basePerUnit, never from the zeroed state.
 */
export function applyQuantityChange(
  state: BaseQuantityState,
  nextQuantity: number | null | undefined,
): BaseQuantityState {
  const quantity = Number(nextQuantity) || 0;
  return {
    quantity,
    baseQuantity: baseQuantityForQuantity(state.basePerUnit, quantity),
    basePerUnit: state.basePerUnit,
  };
}
