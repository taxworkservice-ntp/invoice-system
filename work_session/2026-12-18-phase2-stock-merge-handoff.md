# 2026-12-18 — Phase 2 stock fix merged with main (4A/5A/5B)

## Scope

Branch `taxworkservice-ntp/fix-stock`, local only (no push / merge to main /
deploy). Merged local `main` `2a359af` (Phase 5A billing-note atomic links,
Phase 4A quotation cascade coverage + follow-up, Phase 5B transactional deal
unlink) as merge commit `1b5a1a9`, followed by a reconciliation commit.

## SQL reconciliation (critical)

`sql/20261217_fix_source_invoice_stock.sql` and main's
`sql/20261218_fix_quotation_cascade_coverage.sql` both replace
`public.create_invoice_from_sources`. Leaving them from different bases would
drop one side's fix. Reconciled:

- Forward `create_invoice_from_sources` is now based on the **Phase 4A latest
  body** (`sql/20261218_fix_quotation_cascade_coverage.sql`): Phase 1 coverage
  + fixed quotation cascade coverage (direct + delivered coverage, reference
  rows, zero-line/zero-quantity handling). The only difference from that file
  is the Phase 2 `document_line_items` INSERT derivation (`item_id`,
  `item_type`, `base_quantity`, `qty_carton`, `carton_unit`); all other lines
  are verbatim 4A.
- `.deduct_stock_for_document`, `return_stock_for_credit_note`,
  `save_adjustment_note` forward bodies remain exactly as committed in
  `1875b88`/`2117655` (B2 guards, S3 auth, S4 credit-note return eligibility,
  S6 carton condition, base per-unit client).
- `create_invoice_from_sources` does **not** redefine
  `revert_invoice_sources`; main's 4A fixed `revert_invoice_sources` stays
  untouched.
- `sql/20261217_fix_source_invoice_stock_ROLLBACK.sql` restores the exact
  Phase 4A `create_invoice_from_sources` body (not the older Phase 1 body) plus
  the original `deduct_stock_for_document`, original
  `return_stock_for_credit_note`, latest prior `save_adjustment_note` and
  grants. It does not touch `revert_invoice_sources`.
- `sql/20261218_fix_quotation_cascade_coverage.sql` and its rollback are
  untouched.

### Forward apply order

1. `sql/20261216_fix_invoice_source_coverage.sql` — Phase 1.
2. `sql/20261218_fix_quotation_cascade_coverage.sql` — Phase 4A latest
   create/revert bodies (fixed quotation cascade coverage).
3. `sql/20261217_fix_source_invoice_stock.sql` — Phase 2 (must be applied after
   step 2 so it starts from the 4A create body and defines the stock RPCs).
4. Phase 5A / 5B and other migrations are independent of step 3:
   `sql/20261217_billing_note_atomic_links.sql`,
   `sql/20261218_fix_deal_unlink_transactional.sql`.
5. Read-only audits after their forwards:
   `sql/20261216_audit_false_converted_sources.sql`,
   `sql/20261217_audit_sent_but_covered_sources.sql`,
   `sql/20261217_audit_source_invoice_stock.sql`,
   `sql/20261218_audit_unlink_invoice_issues.sql`.

### Rollback order

1. Run `sql/20261217_fix_source_invoice_stock_ROLLBACK.sql` **first** — restores
   4A cascade-fixed `create_invoice_from_sources` + original deduct/return/save
   (leaving 4A active).
2. Only after phase 2 rollback, if also rolling back 4A, run
   `sql/20261218_fix_quotation_cascade_coverage_ROLLBACK.sql` (restores Phase 1
   create/revert).
3. Never run the 4A cascade rollback before the Phase 2 rollback: it would put
   the older Phase 1 create body in place, losing cascade coverage; re-applying
   Phase 2 afterwards would start from the wrong base.
4. Phase 5A / 5B rollbacks are independent. Function rollback does not undo
   stock movements or line values already written; review the audit first.

## Tests / fixture reconciliation

- Main's 5B `setupLinkedInvoice` fixture no longer passes the removed
  `itemIdBySourceLine` option; Phase 2 server derivation resolves item ids.
- Existing 4A cascade coverage tests (full vs partial quote coverage, multi-DN
  cascade revert, unlink reference-mode restore) are preserved with the 4A
  base body.
- Added integration test in `unlink_invoice_delivery_notes`: create a
  source invoice from a DN under the `invoice` trigger (stock 100→95), unlink
  via the merged 5B RPC (stock restored 100, DN sent, quotation sent, old link
  released), then re-bill the same DN through `create_invoice_from_sources`
  with the real builder payload and assert stock 100→95 (not 90), one active
  link on the new invoice, DN and quotation converted, and the old link stays
  released.
- Existing Phase 2 tests (detail/partial/carton/qty/item_type, reference-mode
  deduction, B2 trigger-switch guards, S3/S4 credit notes, S5 client skip)
  retained alongside main's 5A/4A/5B tests.

## Verification

- `npx tsc --noEmit` — clean.
- `npx tsc --noEmit` (ad-hoc including integration specs) — clean.
- `npm run lint` — 0 errors (pre-existing warnings only; design/form-routing/
  year-era checks pass).
- `npm run build` — passed (pre-existing missing `VITE_SUPABASE_URL` template
  warnings; no `.env.local` in worktree).
- `npx vitest run tests/unit` — 42/44 files, 450 tests passed (incl. 5A/4A/5B
  unit tests and Phase 2 baseQuantity tests); only failures are pre-existing
  `dnSoHeader.test.ts` / `documentLine.test.ts` importing supabase with
  `VITE_SUPABASE_URL` unset.
- Integration DB tests and e2e were **not** run locally: no DB credentials
  (`.env.local` / `supabase_key.md` absent); never run against production.
- Verified programmatically: forward `create_invoice_from_sources` differs from
  4A only in the line-insert region; outside insert prefix/suffix are exact;
  rollback `create_invoice_from_sources` equals 4A exactly; rollback
  deduct/return/save equal their prior definitions exactly; forward deduct/
  return/save unchanged from `1875b88`.

## Remaining notes / risks

- Integration tests require applying the reconciled forward SQL files to the
  test Supabase project before running `tests/integration/*`.
- Existing documented limitations remain: reference-mode credit notes do not
  return stock (S2), document-level credit-note eligibility is not per-item
  for mixed invoices, partial-delivery quotation guard can under-deduct the
  undelivered remainder, historical stock repair is owner-approved only, and
  client `deductStockOnDocumentSent` does not expand reference-mode rows.
- This branch does not modify `src/app/(client)/deals/[id].tsx`; 5B's RPC
  `unlink_invoice_delivery_notes` restores stock and sources for unlinked
  invoices.
