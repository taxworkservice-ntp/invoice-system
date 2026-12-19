# 2026-12-20 — DN step-4 preview review fixes

Follow-up to `4cbd445` (independent review `REVIEW-DN-PREVIEW-EXACT.md`). Branch `taxworkservice-ntp/fix-dn-preview-exact`, local commit only.

## Fixes

- **B1 — print layout version bumped `6 → 7`** (`src/constants/index.ts`), with history comment: the CSS removal changed Modern delivery-note PDF output (price columns/totals now follow full/hidden/blank modes), so cached PDFs from layout v6 must not be served after deploy.
- **S1 — standalone copied/converted draft reference block**:
  - `src/lib/printReference.ts` (new): shared `getPrintReferenceId` (`converted_from_id || copied_from_id`, never billing_note/receipt), `acceptPrintReference` (same-deal guard), and read-only `loadPrintReferenceDocument` (`documents` select by id, best-effort null).
  - `src/lib/print.ts` saved print loader now uses the same reference-id + same-deal guard helpers (behavior-preserving).
  - `src/lib/dnPreviewData.ts`: standalone preview accepts optional resolved `referenceDoc` and passes it through `acceptPrintReference(document, referenceDoc)` into `assemblePrintablePrintData`; from-quote preview also applies the same guard to its live quotation.
  - `src/app/(client)/deals/new.tsx`: when the preview opens on an edited draft with `copied_from_id`/`converted_from_id`, a read-only GET resolves the reference document lazily (fallback spinner while loading) and merges it into the preview; no writes/RPC/number consumption. Line `sourceDocs` remain intentionally empty because the standalone save payload drops line `source_document_id`s (matching the post-save saved print).
  - N2 (nice-to-have): from-quote payload tax now uses form-equivalent fallbacks `vat_registered ?? false`, `vat_rate ?? 7`, `wht_rate ?? 0`.
- `tests/unit/dnPreviewData.test.ts`: +6 tests (reference id priority/doc-type exclusions, same-deal guard, copied/converted standalone preview reference, cross-deal rejection SSR in both templates, `PRINT_LAYOUT_VERSION === 7`, null-rate fallback).

## Verification

- `npx tsc --noEmit -p tsconfig.app.json` / `-p tsconfig.node.json` — pass.
- `npm run lint` — pass (0 errors, 54 pre-existing warnings; design/form-routing/year-era pass).
- `npm run build` — pass.
- `npx vitest run tests/unit` (dummy public Supabase env) — 61 files / 679 tests passed.
- `npm run test:print-layout:estimate` / `:fill` (dummy env) — both pass.
- Temporary local Vite + Playwright (port 5178, mocked Supabase REST/auth, local Chrome, removed after): 11/11 checks:
  - copied DN draft same-deal: opening step-4 preview issues only a read-only GET for `dn-orig` (no writes/RPC/API cache/PDF), Classic V2 preview shows `เอกสารอ้างอิง` + `DN-ORIG-001`, and `.print-sheet` outerHTML is byte-identical to `/documents/print-copy/print`;
  - cross-deal copied draft: preview still fetches the id read-only, both preview and saved print omit `DN-OTHER-999` / reference row, and their `.print-sheet` outerHTML is identical.
- Static: `PRINT_LAYOUT_VERSION = 7` confirmed; no other tests/snapshots hardcoded the old `6`.

## Remaining

- Local commit only; no push/merge/deploy/SQL/live e2e.
- Coordinator live check of `/documents/:id/print` + cache behavior after deploy remains.
- Existing residuals from `2026-12-19-dn-step4-preview-exact.md` stand (preview uses form-cached workspace profile; pixel baselines already stale at layout v3).
