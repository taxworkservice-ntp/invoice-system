/**
 * Minimal modal stack for top-most-only Escape handling.
 *
 * Modals push a token while open; nested modals (price history, catalog create)
 * sit above the parent editor so Escape closes only the top-most dialog and
 * never triggers the parent's cancel/discard path.
 */
const modalStack: symbol[] = [];

export function pushModal(token: symbol): void {
  if (modalStack.includes(token)) return;
  modalStack.push(token);
}

export function removeModal(token: symbol): void {
  const index = modalStack.lastIndexOf(token);
  if (index >= 0) modalStack.splice(index, 1);
}

export function isTopModal(token: symbol): boolean {
  return modalStack.length > 0 && modalStack[modalStack.length - 1] === token;
}

export function modalStackDepth(): number {
  return modalStack.length;
}
