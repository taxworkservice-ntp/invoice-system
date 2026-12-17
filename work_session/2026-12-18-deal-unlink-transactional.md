# 2026-12-18 — Phase 5B transactional deal unlink paths

## Scope

Baseline: local `main` `b88b31d` (tags `checkpoint/deal-fix-phase5a-billingnote-2026-12-18`
and `checkpoint/deal-fix-phase4a-workflow-2026-12-18`). Branch
`taxworkservice-ntp/fix-unlink`. Local commit only; no push/merge/deploy.

Replaced the two non-atomic, side-effect-bypassing deal-page unlink handlers with
transactional Supabase SQL RPCs. No schema changes, no changes to
`BillingNoteForm.tsx`, `documentVoid.ts`, `documentRevert.ts`, or any prior
migration/function.

## What changed

- **`sql/20261218_fix_deal_unlink_transactional.sql`** (new, manual apply)
  - `unlink_invoice_delivery_notes(p_invoice_id, p_user_id, p_delivery_note_ids default null, p_reason default null) returns jsonb`
    - workspace membership + `canVoidDocuments`; invoice row lock; workspace/doc_type/status checks.
    - Allows only `sent` / `overdue` invoices with active DN links; rejects paid, partially_paid,
      generated, in_billing, draft, voided; rejects non-voided receipts (via `receipt_invoices`
      or `documents.converted_from_id`) and active billing-note links.
    - Locks active `invoice_delivery_notes` rows, source documents sorted (matching
      `revert_invoice_sources`), and target DNs; validates `p_delivery_note_ids` (when supplied)
      exactly equals the active linked DN set — no duplicates/unknown/unrelated ids.
    - Never creates deals, never changes DN `deal_id`; links released via `released_at` by
      `revert_invoice_sources` (not deleted).
    - Voids invoice with `voided_at` and non-empty `voided_reason` (default
      `แยกใบส่งของออกจากใบแจ้งหนี้`).
    - Restores stock with a SQL port of `restoreStockOnVoid` (`src/lib/stock.ts`): active invoice
      `auto_out` movements not already reversed by `return_in.parent_movement_id`; sorted item
      locks; round3/round2 math; `nextAverageCost`; inserts `return_in` with `parent_movement_id`,
      `document_id = invoice`, TS reason `Restore stock from voided document <doc_number>`.
      Invoices under `stock_deduct_trigger='delivery_note'` have no invoice `auto_out`, so the
      DN's own deduction is untouched.
    - Calls `revert_invoice_sources` after voiding (same order as
      `voidDocumentWithSideEffects`), restoring DN/quotation coverage (including reference mode).
  - `unlink_billing_note_invoices(p_billing_note_id, p_user_id, p_reason default null) returns jsonb`
    - workspace membership + `canVoidDocuments`; billing note row lock; workspace/doc_type/status checks.
    - Allows only `draft` / `sent` / `overdue` notes; rejects paid, partially_paid, generated,
      voided, etc.; rejects active receipts referencing the note/linked invoices
      (`receipt_invoices.source_billing_note_id`, linked `invoice_id`, or receipt documents via
      `converted_from_id`).
    - Rejects linked invoices in paid/partially_paid/generated/draft/converted/issued states or
      held by another active billing note; locks active links and invoices in sorted order.
    - Releases active `billing_note_invoices` rows via `released_at = now()` (never hard-deletes);
      restores linked invoices `in_billing -> sent` only when no other active billing-note link /
      receipt remains; never creates deals or changes `deal_id`.
    - Voids billing note with `voided_at` and non-empty `voided_reason` (default
      `แยกใบแจ้งหนี้ออกจากใบวางบิล`).
  - Grants: revoke from public, grant execute to `authenticated` only; includes
    `notify pgrst, 'reload schema'`.
- **`sql/20261218_fix_deal_unlink_transactional_ROLLBACK.sql`** (new)
  - Drops the two new functions (exact signatures); no prior function/schema changes to restore.
- **`sql/20261218_audit_unlink_invoice_issues.sql`** (new, read-only SELECTs)
  - Historical anomalies: voided invoices with active DN links / active receipts / unreversed
    invoice `auto_out`; voided billing notes with active links / active receipts; active invoices
    with DN links in unsafe statuses; active billing notes with unsafe linked invoices.
  - Documents limitations (hard-deleted historical links / re-parented DNs are not always
    reconstructible; RLS scoping; no repair).
- **`src/lib/dealUnlink.ts`** (new pure helpers, unit-tested)
  - `canUnlinkInvoiceDeliveryNotes`, `canUnlinkBillingNoteInvoices`,
    `hasActiveBillingLinks`, `getUnlinkErrorMessage`.
- **`src/app/(client)/deals/[id].tsx`**
  - `handleConfirmUnlinkDeliveryNotes` / `handleUnlinkAllInvoices` now call the RPCs; all direct
    deal inserts, DN re-parenting/status writes, link deletes/updates, and direct voids removed.
  - Success toasts updated (billing-note copy no longer says new deals were split); navigation
    stays `/home`; errors surface RPC messages.
  - Active unlink-safety query gates buttons for unsafe statuses/receipts/active billing links;
    confirmation copy mentions stock/source restore.
- **`src/components/deal/DealManagementCard.tsx`**
  - Unlink buttons render from explicit `canUnlinkInvoices` / `canUnlinkDeliveryNotes` guards;
    billing unlink shows loading while running.
- **`src/types/index.ts`**
  - `BillingNoteInvoice` gains optional `released_at`.
- **Tests**
  - `tests/unit/dealUnlink.test.ts` — 27 unit tests for UI gating/helpers.
  - `tests/integration/transactionalWorkflows.spec.ts` — new integration tests for both RPCs:
    DN unlink happy path + stock movement math + source revert + no new deals/re-parenting +
    retry rejection; default reason; delivery_note-trigger no-auto_out; reference-mode DN unlink;
    existing `return_in` skip; blocked paid/partially_paid/in_billing/generated/draft; active
    receipts (confirmed + draft); active billing-note link; DN id mismatch/duplicates/empty;
    cross-workspace active link; membership/permission denial; billing note unlink happy path
    (`in_billing -> sent`, `released_at` set not deleted, deal preserved, void reason, re-bill
    duplicate guard); default reason; blocked note/linked-invoice statuses with atomic rollback;
    active receipts (confirmed + draft); permission denial.

## Manual apply / rollback order

1. Apply forward manually in Supabase SQL editor:
   `sql/20261218_fix_deal_unlink_transactional.sql` (safe to re-run).
2. Optionally run read-only audit: `sql/20261218_audit_unlink_invoice_issues.sql`.
3. Deploy the updated client (calls both new RPCs).
4. Rollback: run `sql/20261218_fix_deal_unlink_transactional_ROLLBACK.sql` and roll back the
   client together. Function rollback does not undo data already written by the RPCs.

## Verification

- `npx tsc --noEmit -p tsconfig.app.json` and `-p tsconfig.node.json` — clean.
- `npx tsc --noEmit` (ad-hoc including the integration spec) — only the pre-existing
  `import.meta.env` typing errors in `src/lib/supabase.ts` under that ad-hoc config; no errors in
  the new spec.
- `npm run lint` — 0 errors (pre-existing warnings only; design/form-routing/year-era checks pass).
- `npm run build` — passed (pre-existing missing `VITE_SUPABASE_URL` template warnings).
- `npx vitest run tests/unit` — 41/43 files pass (441 tests) incl. `dealUnlink.test.ts`; the two
  pre-existing failures (`dnSoHeader.test.ts`, `documentLine.test.ts`) fail at import because
  `VITE_SUPABASE_URL` is unset (no `.env.local`).
- Integration DB tests and e2e were **not** run locally: no Supabase/service credentials in this
  worktree (`supabase_key.md` / `.env.local` absent); not run against production.
- No e2e selectors referenced the unlink buttons/labels (grep of `e2e/`), so no e2e edits needed.

## Decisions / risks

- Billing-note unlink allows `draft` / `sent` / `overdue` notes; paid / partially_paid /
  generated / voided are rejected; UI gating mirrors this.
- Both RPCs check `canVoidDocuments`, but existing document permission triggers still enforce
  send permissions on status flips. Owner/default manager pass; a narrow custom role with only
  `canVoidDocuments` will fail with a trigger error and roll back atomically.
- UI unlink-safety queries are best-effort (show/hide); RPC guards are authoritative.
- Integration tests require forward SQL applied to the test Supabase project before running.

## Coordination with Phase 2 stock fix in `fix-stock` (2026-12-18)

When Phase 5B is applied together with Phase 2 (`20261217_fix_source_invoice_stock.sql`,
based on Phase 4A `20261218_fix_quotation_cascade_coverage.sql`), forward order is:
`20261216` coverage -> `20261218` quotation cascade coverage -> `20261217`
source-invoice stock -> 5A/5B (independent; this file `20261218_fix_deal_unlink_transactional.sql`).
Rollback order: Phase 2 stock rollback first (restores 4A create body), then 4A cascade
rollback only if rolling back 4A, never the reverse; this file's rollback is independent.
See `work_session/2026-12-18-phase2-stock-merge-handoff.md`.
