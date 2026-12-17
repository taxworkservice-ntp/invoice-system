# 2026-12-17 — BillingNoteForm deal integrity / atomic links, mixed-deal copy

## Scope

Phase 5A fix on `main` (`5fd0981`): `BillingNoteForm` no longer writes billing
note links/statuses/invoice deals directly and no longer re-parents invoices.
`InvoiceFromQuotationForm` mixed-deal banner copy now matches its existing
split-per-deal block. No workflow/deal-page files were changed; no schema
changes.

## What changed

- **`src/components/documents/BillingNoteForm.tsx`**
  - Create/update now call transactional RPCs:
    - new note → `create_billing_note_with_links` (with
      `auto_doc_number: false` so a plain draft save keeps the "no number yet"
      state; preview/override still assigns a number);
    - existing draft → `update_billing_note_with_links` (fields + add/remove
      links + invoice statuses atomically).
  - Deal resolution follows the server rule: explicit `dealId` (entry deal or
    existing note's deal) → all selected invoices' single shared deal → new
    deal for the billing run. Invoices are never re-parented; only deal-less
    invoices adopt the note's deal.
  - Removed the client-side deal insert and the direct
    `billing_note_invoices` delete/insert + per-invoice `deal_id` update /
    `sent` reset requests. A non-draft (`paid`/finalized) note is read-only in
    `persistBillingNote` too.
  - Form fields/UX kept: customer, dates/credit, WHT, note, PO/task flow-down,
    doc-number override, draft save vs preview/navigation, toasts/errors.
  - Known limitation unchanged: `partially_paid` invoices remain excluded as
    new additions to a billing note (no remaining-balance billing).
- **`src/lib/billingNote.ts`** (new pure helpers, unit-tested):
  `resolveBillingNoteDealId`, `diffBillingNoteSelection`,
  `planBillingNoteInvoiceChanges` (mirror server deal/status/selection rules
  and update local invoice options after the RPC commits).
- **`src/components/documents/InvoiceFromQuotationForm.tsx`**
  Copy-only: mixed-deal banner now says quotations from different deals cannot
  be combined and must be billed separately per deal; the VAT combine note
  clarifies "same deal". Logic still blocks mixed deals.
- **`sql/20261217_billing_note_atomic_links.sql`** (new, manual apply)
  - Re-normalizes canonical `create_billing_note_with_links` over
    `sql/20260903_po_task_propagation.sql` with the backward-compatible
    `auto_doc_number` flag (absent/true = old generate behavior).
  - Adds `update_billing_note_with_links(p_user_id, p_document, p_invoice_ids)`
    returning `(deal_id, document_id)`: draft-only, validates customer/status/
    active links under deterministic sorted invoice locks; updates note fields
    (doc number, dates, VAT/WHT, totals, note, PO/task); hard-deletes/replaces
    draft links (same semantics as `deleteDraftDocument`); restores removed
    invoices `in_billing -> sent` only (never paid/partially_paid, never
    re-parents); flips added/selected `sent -> in_billing`; adopts deal-less
    selected invoices only. Rejects non-draft notes.
- **`sql/20261217_billing_note_atomic_links_ROLLBACK.sql`** (new)
  Restores exact `20260903` create function body and drops the new update RPC.
- **Tests**
  - `tests/unit/billingNote.test.ts` — deal resolution, selection diff,
    status/deal transition plan (12 tests).
  - `tests/integration/transactionalWorkflows.spec.ts` — added create
    `auto_doc_number:false`/shared-deal/fields test and update RPC tests
    (field/link edits, restore-sent, deal-less adoption, paid not downgraded,
    paid note rejected, active-link failure rollback). Not run live here.
  - `e2e/billing-note.spec.ts`, `e2e/deal-flow-journey.spec.ts` — draft-save
    wait targets the new RPC endpoint instead of direct `/rest/v1/documents`
    POST. Not run live here.

## Manual apply / rollback order

1. **Apply forward** in Supabase SQL editor:
   `sql/20261217_billing_note_atomic_links.sql` (safe to re-run; manual apply,
   not auto-applied).
2. Deploy/use the updated client (the form calls the new update RPC).
3. **Rollback**: run `sql/20261217_billing_note_atomic_links_ROLLBACK.sql`
   (restores prior create body; drops update RPC) and roll back the client
   together. Function rollback does not undo already-written data; forward
   made no schema changes.

## Verification

- `npx tsc --noEmit` — clean.
- `npm run lint` — 0 errors (pre-existing warnings only); design/form-routing/
  year-era checks passed.
- `npm run build` — passed (Vite emitted the existing missing
  `VITE_SUPABASE_URL` template warnings because `.env.local` is absent in this
  worktree).
- `npx vitest run tests/unit` — 39/41 files, 364 tests passed incl. new
  `billingNote.test.ts`; the only failures were pre-existing
  `tests/unit/dnSoHeader.test.ts` and `tests/unit/documentLine.test.ts`, both
  failing at import because `VITE_SUPABASE_URL` is unset (no `.env.local`).
- Not run (per task): live-env integration/e2e.

## Follow-up review fixes (S1 / N1)

- **S1 — non-draft gating:** added `getBillingNoteEditState` +
  `BILLING_NOTE_DRAFT_ONLY_MESSAGE` in `src/lib/billingNote.ts`; the form now
  treats every non-draft status (`sent` / `partially_paid` / `paid` / `voided`)
  as read-only (all inputs, checkboxes, WHT and both doc-number editors
  disabled) and a save attempt on a non-draft note shows/toasts
  "แก้ไขได้เฉพาะใบวางบิลฉบับร่างเท่านั้น" plus form `errors.general`. A
  non-paid non-draft note also shows that notice banner; draft/paid UX is
  unchanged. `EditableDocNumber` / `EditableDocNumberInline` gained an
  optional `disabled` prop used by this form.
- **N1 — rollback test accuracy:** renamed the active-link integration test to
  say it rejects before writing anything, and added a genuine post-write
  rollback test (deal-less invoice creates a deal, then a duplicate
  `doc_number` fails the note UPDATE; asserts no orphan deal, unchanged note
  fields/doc_number/links/status).
- Unit tests for `getBillingNoteEditState` added (18 tests in
  `tests/unit/billingNote.test.ts`).
- Verification after follow-up: `npx tsc --noEmit` clean; `npm run lint`
  0 errors (pre-existing warnings only); `npm run build` passed;
  `npx vitest run tests/unit/billingNote.test.ts` 18 passed. Integration/e2e
  still not run locally.

## Follow-ups / risks

- **Old re-parenting data audit:** no reliable before/after snapshot exists.
  The old form's `deal_id` write was not logged
  (`log_document_deal_activity` only logs status changes / creation), and an
  invoice legitimately sharing its billing note's deal is indistinguishable
  from a re-parented one. Source-doc deal mismatches also occur legitimately
  for cross-deal DN invoices. No auto-repair SQL was added; any cleanup would
  need manual reconstruction (e.g. operator confirmation) and should not be
  automated from current data alone.
- Integration tests for the new RPC need the forward SQL applied to the test
  Supabase project before running `tests/integration/transactionalWorkflows`.
- `InvoiceFromQuotationForm` still hard-blocks cross-deal quotation selection
  (intentional in this phase); only the copy was aligned.

## Coordination with Phase 2 stock fix in `fix-stock` (2026-12-18)

This file is independent of Phase 2 and may be applied at step 4 of the full order:
`20261216` coverage -> `20261218` quotation cascade coverage -> `20261217` source-invoice
stock -> `20261217` billing-note links (this file) / `20261218` deal unlink (5B). Rollback
is independent; Phase 2 stock rollback must precede any 4A cascade rollback. See
`work_session/2026-12-18-phase2-stock-merge-handoff.md`.
