import type { Document } from "../types";
import { supabase } from "./supabase";

/**
 * The document whose number prints in a document's reference block:
 * `converted_from_id` wins over `copied_from_id`, and billing notes/receipts
 * never take this path (their reference rows are resolved from deal links).
 * Shared by the saved print loader and the standalone DN live preview so the
 * two resolve the same reference.
 */
export function getPrintReferenceId(
  document: Pick<Document, "doc_type" | "converted_from_id" | "copied_from_id">,
): string | null {
  if (document.doc_type === "billing_note" || document.doc_type === "receipt") {
    return null;
  }
  return document.converted_from_id || document.copied_from_id || null;
}

/**
 * Same-deal guard for a resolved reference document: a reference with no deal
 * is allowed, and so is a document with no deal; otherwise the deals must
 * match. Deal-clone copies must never print a reference to the old deal's
 * document.
 */
export function acceptPrintReference<T extends Pick<Document, "deal_id">>(
  document: Pick<Document, "deal_id">,
  reference: T | null | undefined,
): T | undefined {
  if (!reference) return undefined;
  if (!reference.deal_id || !document.deal_id || reference.deal_id === document.deal_id) {
    return reference;
  }
  return undefined;
}

/**
 * Read-only fetch of a reference document by its resolved id (same query the
 * saved print loader runs). `null` mirrors the loader's best-effort behaviour:
 * a failed/missing lookup leaves the print without a reference row.
 */
export async function loadPrintReferenceDocument(
  referenceId: string,
): Promise<Document | null> {
  try {
    const { data } = await supabase
      .from("documents")
      .select("*")
      .eq("id", referenceId)
      .single();
    return (data as Document | null) ?? null;
  } catch {
    return null;
  }
}
