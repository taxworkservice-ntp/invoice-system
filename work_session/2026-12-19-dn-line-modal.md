# 2026-12-19 — DN line-item modal UX simplification (item 55)

Branch: `taxworkservice-ntp/fix-dn-line-modal` (from `origin/main` `54a3aac`).
Local commit only — no push/merge/deploy/SQL.

## Changes

- `src/components/documents/LineItemEditorModal.tsx` (`dnMode` branch only):
  - Removed the collapsible `ราคาและส่วนลด (ใช้คิดเงินต่อ)` accordion, its
    `dnPriceOpen` state/effects, price panel id and duplicate price header.
  - Price (`ราคา/หน่วย`) and discount (`ส่วนลด %`) are always visible. With
    `allowDiscount` false the price field takes the full row (`grid-cols-1`).
  - Kept price-review confirmation gate (`needsPriceConfirm`), confirm/unconfirm
    control, edit-confirms-price, catalog deviation warning, price hint/history
    link, and `pricesInternalOnly` note (plain copy:
    `ราคานี้ใช้คิดยอดในระบบ ไม่แสดงในใบส่งของ`).
  - Labels/copy: `สินค้า / บริการ`; catalog placeholder
    `ค้นหาจากแค็ตตาล็อก หรือพิมพ์ชื่อใหม่`; single line total
    `ยอดรายการ ฿...` with `{qty} × ฿{unit_price}` subline.
  - Kept single collapsible `รายละเอียดเพิ่มเติม` (note, carton control, extra,
    hide-price toggle, hidden-price badge, auto-open on `lineHasExtraDetails`).
  - Footer hierarchy: new item has `ยกเลิก` left, `บันทึกและเพิ่มใหม่` +
    `เพิ่มรายการ` right; edit has `ลบรายการ` left, `ยกเลิก` + `บันทึก` right;
    pending-review hint text no longer names the removed accordion.
  - Non-DN branch unchanged.
- `src/components/documents/DeliveryNoteFromQuotationForm.tsx`: updated one
  comment to the new `บันทึกและเพิ่มใหม่` label.
- E2E static locator updates for the DN modal:
  - `e2e/deal-carton.spec.ts`: standalone DN placeholder.
  - `e2e/dn-carton.spec.ts`, `e2e/dn-price-warning.spec.ts`: removed obsolete
    price-accordion toggle steps; price controls are always visible.
  - Non-DN e2e placeholder locators stay unchanged.

## Verification

- `npx tsc --noEmit -p tsconfig.app.json` — pass.
- `npx tsc --noEmit -p tsconfig.node.json` — pass.
- `npm run lint` — pass: 0 errors, 54 pre-existing warnings; design-system,
  form-routing and year-era checks passed.
- `npm run build` — pass (existing `%VITE_SUPABASE_URL%` index.html warnings).
- Targeted unit tests (`lineDraft`, `documentLine`, `dnWizard`,
  `dnTemplateFields`) — 4 files / 47 tests passed.
- Full `npx vitest run tests/unit` with dummy `VITE_SUPABASE_URL` /
  `VITE_SUPABASE_ANON_KEY` (`.env.local` absent in this worktree) — 60 files /
  651 tests passed.
- Playwright static listing with dummy env for `deal-carton`, `dn-carton`,
  `dn-price-warning` — 4 tests in 4 files listed.
- Static check: standalone DN (`deals/new.tsx`) and DN-from-quotation
  (`DeliveryNoteFromQuotationForm.tsx`) both render `LineItemEditorModal` with
  `dnMode`.

## Remaining

- Live e2e/DB and visual snapshots were not run (no `.env.local`, no live
  Supabase). Mobile layout was reasoned from existing flex-wrap/tap-target
  classes rather than browser-tested.
