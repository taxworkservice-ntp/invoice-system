import type { ClientProfile, DocumentType } from "../types";
import { getProxiedImageUrl } from "./imageUrl";
import type { HtmlPrintTemplate } from "./print";

/**
 * Resolve the HTML print template from the workspace profile. Shared by the
 * saved-document print loader, the PDF path and the live DN preview so all
 * three choose the same Classic V2 / Modern renderer.
 */
export function resolveHtmlPrintTemplate(
  profile: Pick<ClientProfile, "pdf_template"> | null | undefined,
): HtmlPrintTemplate {
  return profile?.pdf_template === "classic_v2" ? "classic_v2" : "modern";
}

/**
 * Apply the print-time client profile preparation exactly once, on a copy:
 * proxy stored image keys and honour the per-document-type signature/stamp and
 * global logo visibility flags. The caller's cached workspace profile is never
 * mutated. Shared by the real print loader and the live DN preview.
 */
export function prepareClientProfileForPrint(
  profile: ClientProfile,
  docType: DocumentType,
): ClientProfile {
  const next: ClientProfile = { ...profile };

  if (next.logo_url) {
    next.logo_url = getProxiedImageUrl(next.logo_url);
  }

  if (next.signature_url) {
    next.signature_url = getProxiedImageUrl(next.signature_url);
  }

  if (next.stamp_url) {
    next.stamp_url = getProxiedImageUrl(next.stamp_url);
  }

  const sigDocs = next.show_signature_on_docs as Record<string, boolean> | null | undefined;
  if (sigDocs && sigDocs[docType] === false) {
    next.signature_url = null;
  }
  const stpDocs = next.show_stamp_on_docs as Record<string, boolean> | null | undefined;
  if (stpDocs && stpDocs[docType] === false) {
    next.stamp_url = null;
  }

  if (next.show_logo === false) {
    next.logo_url = null;
  }

  return next;
}
