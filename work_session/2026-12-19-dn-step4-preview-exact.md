# 2026-12-19 — DN step-4 exact print preview (retry)

Branch: `taxworkservice-ntp/fix-dn-preview-exact` (base `origin/main` `462a496`, after the revert of the prior attempt). Local commit only — no push/merge/deploy/SQL.

## Root causes found

1. **Retired CSS blanket-hid Modern DN price columns.** `src/index.css` still carried three legacy rules from the pre-price-mode era:
   - `.print-delivery-note .print-table th:nth-child(n + 5)` / `td:nth-child(n + 5) { display: none }`
   - `.print-delivery-note .print-totals > div:nth-child(2) { display: none }`
   - `.print-delivery-note .print-totals { display: block }`
   On the Modern template this hid unit price, discount and amount columns **and** the totals block for every delivery note regardless of `hide_amounts_on_print` / `is_blank_form`, so a `full` preview had no price columns. Removed them: React already drives hidden vs blank vs full correctly (`showAmountColumns`, values, totals), so both the real print page and the preview now follow the same mode on both templates.
2. **The prior attempt rebuilt print data in a parallel builder.** `dnPrintPreview.ts` approximated the saved print data instead of using the real assembly path: it rebuilt a stub reference quotation, skipped the from-quote carton save conversion and could drift from save payload fields. Replaced with shared save payload builders + shared print assembly + shared sheet renderer.

## Changes

- `src/lib/dnFormPayload.ts` (new): pure save payload builders shared by both forms and the preview:
  - standalone document payload + line records (atomic RPC vs insert ownership, carton/base qty, section markers, per-line hide);
  - from-quote document payload (kept stored quirks: `vat_amount: 0`, `wht_amount: 0`, `net_payable: total`, `discount_percent: 0`, `converted_from_id`) + line records (quotation source refs, carton conversion via catalog items);
  - shared tax helpers (`calculateDealFormTax`, `calculateQuotationDnTax`).
- `src/lib/printProfile.ts` (new) + `src/lib/imageUrl.ts` (new): shared template resolution, profile image proxying/visibility preparation (non-mutating) and proxied URL helper; `storageApi.ts` re-exports it.
- `src/lib/print.ts`: extracted the pure post-fetch decoration (`assemblePrintablePrintData`) from `getPrintableDocumentDataBase`, used by both the saved print loader and live preview; exported `resolvePrintTemplate`, `PrintableSourceDoc`.
- `src/lib/printSheets.ts` (new): one page-plan builder (`buildPrintSheetPlan`) around `getPrintBatches`, shared overflow measurement (`findOverflowPrintPages`) and A4 fit scaling (`fitPrintScale`), plus the single `isBlankFormDocument` flag.
- `src/components/print/PrintDocumentSheet.tsx` (new): one sheet renderer selecting `PrintDocumentClassicV2` vs `PrintDocument` with identical props. Used by `/documents/:id/print`, `PrintExportDocument`, and the DN preview.
- `src/app/(client)/documents/print.tsx`, `src/components/print/PrintExportDocument.tsx`: use the shared sheet plan/renderer/overflow/scale helpers.
- `src/lib/dnPreviewData.ts` (new): read-only live-data projection that feeds the live form state through the same save payload builders and the real print data assembler. Draft number placeholder `ฉบับร่าง` when no typed override; existing draft rows are merged as an UPDATE would preserve unposted columns (`print_font_scale`, `due_date`, …); current quotation document is passed as reference.
- `src/components/documents/DnPrintPreviewModal.tsx` (new) + `DnPrintPreviewFallback.tsx` (new): lazy-loaded on open (modal chunk + shared print templates stay out of form chunks), renders the shared sheet plan, draft caption, overflow warning, error card; desktop wide 90vh dialog, mobile full-screen; uses existing accessible `Modal` (dialog role, Escape/overlay close, 44px mobile close). Scaled A4 stack fits the frame with no horizontal overflow.
- `src/app/(client)/deals/new.tsx` and `src/components/documents/DeliveryNoteFromQuotationForm.tsx`: added prominent `ดูตัวอย่างใบส่งของ` button on step 4 (summary rows/edit buttons kept), lazy modal, live data rebuild on each open; save paths now call the shared payload builders; hydrated draft row retained only as preview baseline for unposted columns.
- `src/index.css`: removed the three legacy all-mode Modern DN hiding rules.
- `tests/unit/dnPreviewData.test.ts` (new, 20 tests): payload parity (both forms), modes, quirks, carton conversion, baseline merge, page plans/pagination for both templates and modes, rendered full/hidden/blank template checks, CSS regression guard, scale/overflow helpers.

## Verification

- `npx tsc --noEmit -p tsconfig.app.json` — pass; `-p tsconfig.node.json` — pass.
- `npm run lint` — pass (0 errors; 54 pre-existing warnings; design-system, form-routing, year-era checks pass).
- `npm run build` — pass; `DnPrintPreviewModal` + `printSheets` emit as separate lazy chunks (not imported by form chunks).
- `npx vitest run tests/unit` with dummy public Supabase env — 61 files / 673 tests passed (includes 20 new).
- Portable print layout gates (with dummy env): `npm run test:print-layout:estimate` pass; `npm run test:print-layout:fill` pass. Pixel baselines were already stale (`layout v3` vs code `v6`) and skip.
- Temporary local Vite + mocked Supabase REST/auth harness (playwright-core + local Chrome, no `.env.local`, harness removed afterwards): **174/174 checks**:
  - desktop 1440×900 and mobile 390×844 for both templates; standalone + from-quote edit drafts at step 4; button/summary/edit rows kept.
  - preview is read-only: zero REST writes/RPC and zero `/api` PDF/cache calls on open.
  - shared `.print-sheet` `outerHTML` and text are **byte-identical page-for-page** to `/documents/:id/print` for standalone/full, hidden, blank, tomorrow-locked blank, from-quote/full, hidden, blank across Classic V2 + Modern — including 5-page Classic / 11-page Modern multi-page fixtures.
  - full Modern preview/print has `ราคา/หน่วย`, `ส่วนลด`, `จำนวนเงิน` columns with computed `display !== none` and totals visible; hidden/blank behave per mode; per-line hide shows `-`.
  - draft caption + `ฉบับร่าง` placeholder; typed override replaces it; clearing returns to placeholder; note edits reflected on reopen; Escape close keeps step 4 state.
  - project/PO/note/SO headings/job detail line/cartons/quotation reference/inline quote ref/VAT/WHT/net.
  - mobile full-screen dialog 390×844, 44px close, scaled sheets fit, no document/frame horizontal overflow, 0 page errors.
- Static e2e grep: no existing e2e spec matched new copy/selectors or needed updates.

## Residual notes

- Preview uses the cached workspace `clientProfile` from the form (as the rest of the form does); `/documents/:id/print` fetches the row fresh. A settings change made in another tab without reloading the form could make the preview use the old profile until reload.
- Standalone editing an old draft that still has `converted_from_id`/`copied_from_id` but is opened via `/deals/new`: preview has no reference document loaded (forms don't fetch it), while a save preserves that column; from-quote editing passes the quotation directly.
- Preview/PDF parity continues to rely on the existing shared headless-Chrome pipeline; live production `/documents/:id/print` parity still needs the coordinator's live check before any push.
