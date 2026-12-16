const EPS = 1e-9;

function round3(value: number): number {
  return Math.round((value + Number.EPSILON) * 1000) / 1000;
}

/**
 * Prorate a line's base-unit quantity when its billed quantity is edited
 * (credit notes copy invoice lines that may carry carton/base conversions).
 * Keeps the original baseQuantity / quantity ratio when valid; falls back to
 * a 1:1 ratio so unit-based lines keep working.
 */
export function scaleBaseQuantity(
  previousQuantity: number,
  previousBaseQuantity: number,
  nextQuantity: number,
): number {
  const next = Number(nextQuantity) || 0;
  if (next <= 0) return 0;
  const prevQty = Number(previousQuantity) || 0;
  const prevBase = Number(previousBaseQuantity) || 0;
  if (prevQty > EPS && prevBase > 0) {
    return round3((prevBase * next) / prevQty);
  }
  return round3(next);
}
