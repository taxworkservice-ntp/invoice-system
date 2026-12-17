import type { DocumentStatus } from "../types";

export const BILLING_NOTE_DRAFT_ONLY_MESSAGE = "แก้ไขได้เฉพาะใบวางบิลฉบับร่างเท่านั้น";

export interface BillingNoteEditState {
  isDraft: boolean;
  /** Non-draft notes (sent / partially_paid / paid / voided) are read-only. */
  readOnly: boolean;
  canSave: boolean;
  /** Thai error shown when a stale tab attempts to save a non-draft note. */
  saveBlockedMessage: string | null;
}

/**
 * Single source of truth for the form's draft-only edit gating: every
 * non-draft status is read-only and save-blocked (the update RPC also rejects
 * non-draft notes server-side). `undefined`/null means a brand-new note.
 */
export function getBillingNoteEditState(status?: DocumentStatus | null): BillingNoteEditState {
  const isDraft = !status || status === "draft";
  return {
    isDraft,
    readOnly: !isDraft,
    canSave: isDraft,
    saveBlockedMessage: isDraft ? null : BILLING_NOTE_DRAFT_ONLY_MESSAGE,
  };
}

/**
 * Pure decision helpers for BillingNoteForm, mirroring the server rules in
 * `create_billing_note_with_links` / `update_billing_note_with_links`
 * (sql/20261217_billing_note_atomic_links.sql).
 *
 * The form never writes links/statuses/deals directly anymore — the RPC does
 * the atomic write — but these helpers keep the client's deal request and
 * local optimistic state in step with those rules so both sides can be tested
 * without a live database.
 */

export type BillingNoteDealSource = "explicit" | "shared" | "new";

export interface BillingNoteDealResolution {
  dealId: string | null;
  source: BillingNoteDealSource;
}

/**
 * Deal resolution: explicit dealId → the selected invoices' single shared
 * deal → a new deal for the billing run (`dealId: null` tells the RPC to
 * create one). Invoices are never re-parented; this only decides where the
 * billing note itself lives. Deal-less invoices may adopt that deal.
 */
export function resolveBillingNoteDealId(params: {
  explicitDealId?: string | null;
  invoiceDealIds: ReadonlyArray<string | null | undefined>;
}): BillingNoteDealResolution {
  const explicit = params.explicitDealId?.trim();
  if (explicit) return { dealId: explicit, source: "explicit" };

  const uniqueDealIds = [
    ...new Set(
      params.invoiceDealIds
        .map((dealId) => dealId?.trim())
        .filter((dealId): dealId is string => Boolean(dealId)),
    ),
  ];
  if (uniqueDealIds.length === 1) {
    return { dealId: uniqueDealIds[0], source: "shared" };
  }
  return { dealId: null, source: "new" };
}

export interface BillingNoteSelectionDiff {
  addedIds: string[];
  keptIds: string[];
  removedIds: string[];
}

/**
 * Compares the invoice ids already saved on the draft (or empty for a new
 * note) with the ids currently selected in the form.
 */
export function diffBillingNoteSelection(
  savedInvoiceIds: Iterable<string>,
  selectedInvoiceIds: Iterable<string>,
): BillingNoteSelectionDiff {
  const saved = new Set(savedInvoiceIds);
  const selected = new Set(selectedInvoiceIds);
  return {
    addedIds: [...selected].filter((id) => !saved.has(id)),
    keptIds: [...selected].filter((id) => saved.has(id)),
    removedIds: [...saved].filter((id) => !selected.has(id)),
  };
}

export interface BillingNoteInvoicePlanInput {
  id: string;
  status: DocumentStatus;
  deal_id: string | null;
}

export interface BillingNoteInvoiceChange {
  id: string;
  /** Status after save, or null when the invoice status must not change. */
  nextStatus: DocumentStatus | null;
  /** Deal after save, or null when the invoice keeps its current deal. */
  nextDealId: string | null;
}

/**
 * Mirrors the server transition rules for a billing-note save:
 * - added/kept selected invoices flip `sent` → `in_billing`; other statuses
 *   (paid, partially_paid, already in_billing) are never overwritten;
 * - deal-less selected invoices may adopt the billing note's deal, while any
 *   invoice that already has a deal keeps it — invoices are never re-parented;
 * - removed invoices restore to `sent` ONLY from `in_billing` and never
 *   change deal (paid / partially_paid / another note's invoices stay put).
 */
export function planBillingNoteInvoiceChanges(params: {
  invoices: ReadonlyArray<BillingNoteInvoicePlanInput>;
  selection: BillingNoteSelectionDiff;
  targetDealId?: string | null;
}): BillingNoteInvoiceChange[] {
  const added = new Set(params.selection.addedIds);
  const kept = new Set(params.selection.keptIds);
  const removed = new Set(params.selection.removedIds);
  const targetDealId = params.targetDealId?.trim() || null;

  return params.invoices.map((invoice) => {
    const selected = added.has(invoice.id) || kept.has(invoice.id);
    if (selected) {
      const nextStatus: DocumentStatus | null = invoice.status === "sent" ? "in_billing" : null;
      const nextDealId = !invoice.deal_id && targetDealId ? targetDealId : null;
      return { id: invoice.id, nextStatus, nextDealId };
    }
    if (removed.has(invoice.id)) {
      const nextStatus: DocumentStatus | null = invoice.status === "in_billing" ? "sent" : null;
      return { id: invoice.id, nextStatus, nextDealId: null };
    }
    return { id: invoice.id, nextStatus: null, nextDealId: null };
  });
}
