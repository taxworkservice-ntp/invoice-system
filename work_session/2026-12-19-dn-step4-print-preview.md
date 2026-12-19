# 2026-12-19 — DN step 4 on-demand real print preview (item 58)

Branch: `taxworkservice-ntp/fix-dn-line-modal` (follow-up on `88a8e28`).
Local commit only — no push/merge/deploy/SQL.

## Changes

- `src/lib/dnPrintPreview.ts` (new, pure — no Supabase/RPC/doc-number calls):
  - `buildDnPrintPreviewData(input)` maps a DN form's live state to the
    `PrintDocumentData` the saved document prints with, using the same helpers
    as the save path (`calculateLineAmounts`, `calculateTax`). Mirrors both save
    payloads:
    - standalone `deals/new` payload (VAT/WHT/net from `calculateTax`,
      document discount %, section markers as qty-0 `[DN_SECTION]` lines);
    - from-quotation payload (`vat_amount: 0`, `wht_amount: 0`,
      `net_payable: total`, `discount_percent: 0`, `converted_from_id`,
      per-line quotation source refs).
  - Maps `task_name`, `customer_po_number`, `note` (trimmed/null rules),
    `show_full_totals`, and `amountDisplay` → `hide_amounts_on_print` /
    `is_blank_form` / blank-field flags (`full` / `hidden` / `blank`).
  - Builds the quotation reference document and `lineDeliveryNoteMap`
    (`kind: "quotation"`, normalized frozen SO header) so Classic V2's
    reference/group and Modern's header/inline reference match saved print.
  - Draft document number: typed override (trimmed) else
    `DN_DRAFT_DOC_NUMBER` (`ฉบับร่าง`); exports
    `DN_PRINT_PREVIEW_CAPTION`.
  - `mapQuotationDnPreviewLines()` attaches quotation source fields to form
    lines like the save payload.
  - `prepareClientProfileForPrint()` shared with `print.ts`
    (`getPrintableDocumentDataBase`) so image proxying and per-type
    signature/stamp/logo visibility cannot drift; it returns a copy and never
    mutates the cached profile.
- `src/lib/imageUrl.ts` (new): pure `getProxiedImageUrl`; `storageApi.ts`
  re-exports it (r2 re-export unchanged).
- `src/lib/dnGroups.ts`: `normalizeSoHeader` moved here; `print.ts` re-exports
  it and now uses the shared profile preparation.
- `src/components/documents/DnPrintPreviewModal.tsx` (new):
  - Reuses `Modal` (`role="dialog"`, title, Escape/overlay close, 44px mobile
    close button) sized full-screen on mobile (`390×844`), wide centered
    (`max-w-6xl`, `90vh`) on desktop.
  - Lazy-loads `PrintDocument` (Modern) or `PrintDocumentClassicV2` on demand
    via `React.lazy`; renders the same batch plan as `/documents/:id/print`
    (`getPrintBatches`, `blankForm = is_blank_form`, original single copy),
    including overflow warning, `PrintErrorBoundary` error card, and A4
    transform scaling to fit the frame with vertical scrolling.
  - Quiet draft caption `ตัวอย่างจากข้อมูลปัจจุบัน ยังไม่บันทึกและไม่ใช้เลขที่เอกสารจริง`.
- `src/app/(client)/deals/new.tsx` and
  `src/components/documents/DeliveryNoteFromQuotationForm.tsx`:
  - Step 4 keeps all summary rows/edit buttons; adds a prominent
    `ดูตัวอย่างใบส่งของ` button with short helper copy (disabled unless
    customer/date/items/print mode/profile are ready).
  - Opening builds the preview data from the latest live form state; closing
    returns to step 4 with state intact.
- `tests/unit/dnPrintPreview.test.ts` (new): 16 tests covering full/hidden/
  blank flags, project/PO/note mapping, section markers, draft doc number
  placeholder/override, line + document discounts/VAT/WHT/net, standalone vs
  quotation totals, quotation reference + line map, and profile preparation.

## Verification

- `npx tsc --noEmit -p tsconfig.app.json` — pass.
- `npx tsc --noEmit -p tsconfig.node.json` — pass.
- `npm run lint` — pass (0 errors, 54 pre-existing warnings; design-system,
  form-routing and year-era checks passed).
- `npm run build` — pass (dummy public Supabase env only; print templates emit
  as a separate lazy chunk).
- Targeted `tests/unit/dnPrintPreview.test.ts` — 16/16 passed.
- Full `npx vitest run tests/unit` with dummy `VITE_SUPABASE_URL` /
  `VITE_SUPABASE_ANON_KEY` — 61 files / 669 tests passed.
- Temporary local Vite + Playwright harness (mocked Supabase REST/auth via
  route interception; no `.env.local`; no live DB; harness removed afterwards):
  - 168/168 checks across 9 phases:
    - Classic V2 standalone desktop 1440×900: step 4 edit buttons/summary kept;
      opens real Classic V2 preview with `ฉบับร่าง`, project/PO/note, SO-01/SO-02
      group headings, job-detail line note, multi-page (2 pages) scroll; A4
      aspect; Escape closes and keeps form state; editing note + doc-number
      override after closing and reopening shows fresh values; hidden mode keeps
      qty and blanks price cells; blank mode blanks qty + price cells; helper
      copy/caption; no horizontal overflow; no page errors.
    - Classic V2 standalone mobile 390×844: full-screen modal 390×844, 44px
      close button, scaled pages fit, no overflow, close keeps step 4.
    - Classic V2 from-quote desktop: real Classic V2 preview shows `DN-Q-001`,
      customer, quotation ref `QT-2026-001` in header + group band, sourced +
      custom lines, totals; note edit/reopen recomputes; hidden mode blanks
      prices; close keeps state.
    - Classic V2 from-quote mobile: full-screen layout + reference/values.
    - Modern standalone desktop: real Modern preview, placeholder, live values;
      full/hidden/blank cell behavior verified (hidden omits amount cells, blank
      empties qty/amount cells); layout + no overflow/errors.
    - Modern from-quote desktop + mobile: header `เอกสารอ้างอิง QT-2026-001` and
      inline `อ้างอิง QT-2026-001` on sourced rows; mobile full-screen layout.
    - Parity phases for both Classic V2 and Modern: preview sheet text matches
      `/documents/doc-quote/print` saved-print original sheets page-for-page
      (same template component, same page count).
  - Tomorrow-locked preview harness (8/8 checks): setting delivery date to
    พรุ่งนี้ locks step 3 to blank → step 4 summary shows blank mode → preview
    renders Classic V2 blank (qty/price cells empty, amounts/totals hidden),
    close returns to step 4, no page errors.
  - Desktop modal close target uses Modal's existing 32px desktop hit area
    (44px on mobile); confirmed acceptable per design system.
- Live e2e/DB and UI snapshots not run (no `.env.local` / live Supabase).

## Residual risks / notes

- Preview uses the same client-side print components and pagination plan as
  `/documents/:id/print`; the PDF export renders the same page in headless
  Chrome with the same settings, so preview/PDF parity relies on the existing
  print pipeline contract (unchanged).
- From-quote preview mirrors the current save payload quirk where
  `vat_amount`/`wht_amount` saved as 0 (grand total includes VAT); if that save
  payload is ever fixed, `buildDnPrintPreviewData` must change with it.
- Preview is sized/scaled on the client; mobile A4 page text is intentionally
  scaled to fit width (readable dialog chrome, tiny document text is inherent).
