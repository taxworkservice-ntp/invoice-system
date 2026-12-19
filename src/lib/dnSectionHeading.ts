/**
 * Validation for the add-SO-heading panel (both delivery-note forms).
 * A heading is required — whitespace-only input never opens a section.
 */
export function normalizeDnSectionHeading(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function isValidDnSectionHeading(value: string): boolean {
  return normalizeDnSectionHeading(value) !== null;
}
