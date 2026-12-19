/**
 * Visibility rules for delivery-note optional reference fields.
 * PROJECT / PO NO. only print in the Classic V2 template, so new Modern DNs
 * hide their inputs; old drafts carrying values keep showing them in review.
 */
export function isClassicV2Template(
  profile: { pdf_template?: string | null } | null | undefined,
): boolean {
  return profile?.pdf_template === "classic_v2";
}

export function shouldShowDnReferenceField(
  isClassicV2: boolean,
  value: string | null | undefined,
): boolean {
  return isClassicV2 || Boolean(value?.trim());
}
