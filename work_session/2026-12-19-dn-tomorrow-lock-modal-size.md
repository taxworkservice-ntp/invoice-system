# 2026-12-19 — DN tomorrow lock to blank print mode + larger add-item modal (item 57)

Branch: `taxworkservice-ntp/fix-dn-line-modal` (follow-up on `c56b997`).
Local commit only — no push/merge/deploy/SQL.

## Changes

- `src/lib/dnWizard.ts`: added pure `isTomorrowDeliveryDate(issueDate, todayIso)`
  (date-value based, so presets, typed custom dates and hydrated drafts share
  the same rule).
- `src/components/documents/DocumentOptions.tsx`:
  - added `DN_AMOUNT_TOMORROW_LOCK_NOTE`
    (`วันที่ส่งของเป็นพรุ่งนี้ — ล็อกเป็น "เว้นช่องให้เขียนด้วยมือ"`).
  - `DnAmountDisplayPicker` accepts optional `lockedTo` / `lockNote`: when
    locked it shows `lockedTo` selected, disables every radio (fieldset
    `aria-disabled`), dims locked non-selected rows, suppresses the per-customer
    last-used hint and shows the quiet lock note. Existing callers unchanged.
- `src/app/(client)/deals/new.tsx` and
  `src/components/documents/DeliveryNoteFromQuotationForm.tsx`:
  - derive `isTomorrowDelivery` from `issueDate` + business today.
  - effect forces `amountDisplay = "blank"`, clears `pendingAmount`,
    `amountDisplaySubmitAttempted` and any print-mode step error; never calls
    `writeLastDnAmount` (customer hint untouched). Runs after hydration and
    re-forces blank if a hydrated full/hidden value lands afterwards.
  - picker receives `lockedTo="blank"` + lock note when tomorrow; `onChange`
    and the hidden→full confirm handler are guarded while locked; `apply…` also
    refuses to write while locked.
  - changing the date away from tomorrow unlocks the picker and keeps the
    current selection (blank); validation/payload continue to use `blank`
    (`is_blank_form: true`).
- `src/components/documents/LineItemEditorModal.tsx` (`dnMode` only):
  - modal `size="lg"` → `size="xl"` (`max-w-4xl`, 896px), `sheetOnMobile` kept.
  - passes `listMaxHeightClass="max-h-80"` to `CatalogAutocomplete`.
- `src/components/CatalogAutocomplete.tsx`: optional `listMaxHeightClass`
  prop, default `"max-h-48"` (non-DN callers unchanged).
- `src/app/(client)/deals/new.tsx` step 3: moved the `หมายเหตุ` textarea
  (`id="dn-note"`) out of the collapsible block so it is always visible right
  after the print-mode picker; the remaining collapsible block is renamed
  `ข้อมูลเพิ่มเติม (ภาษี)` and holds only VAT/WHT. Review summary unchanged;
  its edit button still jumps to step 3 and opens the tax block (which still
  exists).
- `src/components/documents/DeliveryNoteFromQuotationForm.tsx` step 3: moved
  `หมายเหตุบนใบส่งของ` directly visible after the print-mode picker; removed
  the now-empty `ข้อมูลเพิ่มเติม (หมายเหตุ)` collapsible, its `detailsOpen`
  state and the review edit `setDetailsOpen(true)` call. The advanced
  doc-number collapsible stays as-is.
- `tests/unit/dnWizard.test.ts`: tests for `isTomorrowDeliveryDate` (value
  equality, empty/invalid, month/year boundaries) and the lock note copy.

## Verification

- `npx tsc --noEmit -p tsconfig.app.json` — pass.
- `npx tsc --noEmit -p tsconfig.node.json` — pass.
- `npm run lint` — pass (0 errors, 54 pre-existing warnings; design-system,
  form-routing and year-era checks passed).
- `npm run build` — pass (with dummy public Supabase env in process env).
- Targeted `dnWizard` tests — 1 file / 18 tests passed.
- Full `npx vitest run tests/unit` with dummy `VITE_SUPABASE_URL` /
  `VITE_SUPABASE_ANON_KEY` (no `.env.local` created) — 60 files / 653 tests
  passed.
- Static e2e grep: existing "แสดงราคาตามปกติ" locators are on วันนี้ / past
  custom dates, so no updates needed; no e2e references to the new lock note
  or modal width/dropdown classes. No remaining references to
  `ข้อมูลเพิ่มเติม (ภาษี / หมายเหตุ)` or `ข้อมูลเพิ่มเติม (หมายเหตุ)`.
- Temporary local Vite/Playwright harness (removed afterwards; no `.env.local`
  left):
  - desktop 1440×900: พรุ่งนี้ → step 3 blank checked + all radios disabled +
    lock note shown + last-used hint suppressed; clicking full/hidden is a
    no-op; วันนี้ → unlocked, hint returns, full selectable, current selection
    kept; modal width 896px; catalog dropdown 320px tall (13 items) and ~854px
    wide; no horizontal overflow or console/page errors (40/40 checks across
    desktop 1440×900, desktop 1280×720 and mobile 390×844).
  - desktop 1280×720: modal width 896px; dropdown fits inside modal viewport.
  - mobile 390×844: modal full-width bottom sheet (390×844 viewport), no
    horizontal overflow, lock note visible and radios disabled.
  - step-3 note harness (desktop 1440×900 + mobile 390×844, 26/26 checks):
    standalone note visible/editable without expanding and tax block collapsed
    by default then expands to VAT + WHT; from-quote note visible/editable
    without expanding, old collapsible titles absent, advanced doc-number block
    still expands; no horizontal overflow or page errors.

## Remaining

- Live e2e/DB and UI snapshots were not run (no `.env.local`, no live Supabase).
