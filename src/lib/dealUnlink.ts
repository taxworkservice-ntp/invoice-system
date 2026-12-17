/**
 * Pure eligibility helpers for the deal-page unlink actions. These mirror the
 * server guards in `unlink_invoice_delivery_notes` /
 * `unlink_billing_note_invoices`
 * (sql/20261218_fix_deal_unlink_transactional.sql) so the UI never offers an
 * unlink the RPC will reject (paid/partially_paid states, receipts, active
 * billing links, etc.). The RPC remains the authoritative enforcement.
 */

export const INVOICE_UNLINK_SAFE_STATUSES: ReadonlyArray<string> = ["sent", "overdue"];
export const BILLING_NOTE_UNLINK_SAFE_STATUSES: ReadonlyArray<string> = [
  "draft",
  "sent",
  "overdue",
];
export const BILLING_NOTE_UNLINK_LINKED_INVOICE_SAFE_STATUSES: ReadonlyArray<string> = [
  "sent",
  "in_billing",
  "overdue",
  "voided",
];

const SAFE_INVOICE_STATUSES = new Set(INVOICE_UNLINK_SAFE_STATUSES);
const SAFE_BILLING_NOTE_STATUSES = new Set(BILLING_NOTE_UNLINK_SAFE_STATUSES);
const SAFE_LINKED_INVOICE_STATUSES = new Set(
  BILLING_NOTE_UNLINK_LINKED_INVOICE_SAFE_STATUSES,
);

export interface InvoiceDeliveryNoteUnlinkEligibility {
  docType: string;
  status: string;
  hasActiveDnLinks: boolean;
  hasActiveReceipt?: boolean;
  hasActiveBillingNoteLink?: boolean;
}

/**
 * Show "แยกใบส่งของออกจากใบแจ้งหนี้" only for an active (sent/overdue)
 * source invoice with at least one active DN link, no non-voided receipt,
 * and no active billing-note link.
 */
export function canUnlinkInvoiceDeliveryNotes(
  input: InvoiceDeliveryNoteUnlinkEligibility,
): boolean {
  if (input.docType !== "invoice") return false;
  if (!SAFE_INVOICE_STATUSES.has(input.status)) return false;
  if (!input.hasActiveDnLinks) return false;
  if (input.hasActiveReceipt) return false;
  if (input.hasActiveBillingNoteLink) return false;
  return true;
}

export interface BillingNoteInvoiceUnlinkEligibility {
  docType: string;
  status: string;
  hasActiveLinks: boolean;
  linkedInvoiceStatuses: ReadonlyArray<string>;
  hasActiveReceipt?: boolean;
}

/**
 * Show "แยกใบแจ้งหนี้ออกจากใบวางบิล" only for a draft/sent/overdue billing
 * note with active links whose linked invoices are in safe statuses, and
 * without an active receipt on the note/invoices.
 */
export function canUnlinkBillingNoteInvoices(
  input: BillingNoteInvoiceUnlinkEligibility,
): boolean {
  if (input.docType !== "billing_note") return false;
  if (!SAFE_BILLING_NOTE_STATUSES.has(input.status)) return false;
  if (!input.hasActiveLinks) return false;
  if (input.hasActiveReceipt) return false;
  if (input.linkedInvoiceStatuses.length === 0) return false;
  return input.linkedInvoiceStatuses.every((status) => SAFE_LINKED_INVOICE_STATUSES.has(status));
}

/** A billing-note link is active while `released_at` is null (absent = active). */
export function hasActiveBillingLinks(
  links: ReadonlyArray<{ released_at?: string | null }> | null | undefined,
): boolean {
  return (links || []).some((link) => link.released_at == null);
}

/** Extract a user-facing message from Supabase/PostgREST errors or Error objects. */
export function getUnlinkErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === "object" && "message" in err) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  if (err instanceof Error && typeof err.message === "string" && err.message.trim()) {
    return err.message.trim();
  }
  return fallback;
}
