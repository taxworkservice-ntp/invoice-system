# 2026-12-20 — DN step-4 inline live preview (item 60)

Follow-up on top of `557b476` on branch `taxworkservice-ntp/fix-dn-preview-exact`.
Local commit only — no push/merge/deploy/SQL.

## Change

- `DnPrintPreviewInline.tsx` (new, lazy-loaded) renders the real DN print
  preview inline on step 4 in both DN forms (`deals/new.tsx` standalone and
  `DeliveryNoteFromQuotationForm.tsx` from-quotation). It uses the shared
  `buildPrintSheetPlan` / `PrintDocumentSheet` path from live form state, with
  the `ตัวอย่างใบส่งของ` title + `ฉบับร่าง` badge, caption, quiet edit hint,
  bounded scrollable grey A4 frame (mobile `max-h-[60vh]`, desktop
  `md:max-h-[68vh]`), overflow warning, error boundary/error card, and draft
  reference resolution.
- Removed the click-to-open `DnPrintPreviewModal` (+ its state/imports) and the
  step-4 summary rows, per-field `แก้ไข` buttons, SO chips, `ข้อมูลเพิ่มเติม`
  review card and `ดูตัวอย่างใบส่งของ` trigger. `DnPrintPreviewFallback` is now
  an inline loading card; `PrintErrorBoundary` accepts an optional `resetKey`
  so a live-preview render error recovers when form data changes.
- Standalone copied/converted draft reference doc is still fetched read-only
  and lazily when step 4 becomes active, cached per draft id for the session.
- Both forms compute preview data with `useMemo` only while step 4 is active,
  via the unchanged save-path payload builders (no writes/RPC/number/PDF/cache
  calls). `PRINT_LAYOUT_VERSION` stays `7`; print output unchanged.
- Tests: `tests/unit/dnPreviewData.test.ts` adds 5 inline-preview tests
  (constants, SSR markup + frame classes, fallback, lazy import / removed copy
  guard in both forms, e2e static grep for removed copy).

## Verification

- `npx tsc --noEmit -p tsconfig.app.json` / `tsconfig.node.json` — pass.
- `npm run lint` — pass (0 errors, 54 pre-existing warnings; design / form-routing / year-era pass).
- `npm run build` — pass; `DnPrintPreviewInline` is a separate 5.2 kB lazy chunk,
  both form chunks dynamically import only it; print templates stay in the
  shared `printSheets` chunk (not imported by the form chunks).
- `npx vitest run tests/unit` (dummy public Supabase env) — 61 files / 684 tests passed.
- `npm run test:print-layout:estimate` / `:fill` — pass.
- Temporary local Vite + Playwright harness (desktop 1440×900 + mobile 390×844,
  mocked Supabase REST, local Chrome; all scratch files/env/process removed):
  160/160 checks pass across both DN forms — inline preview appears on step 4
  without summary/edit/`ดูตัวอย่าง` buttons, header/badge/caption/hint, full /
  hidden / blank modes incl. price columns, project/PO/SO/job details/note/
  totals, multi-page scroll inside the frame, footer reachable, steps 1–3
  tappable, live note/mode/doc-number updates, no horizontal overflow, no page
  errors, zero writes/RPC/PDF calls, and page-for-page `.print-sheet` outerHTML
  parity with `/documents/:id/print` (standalone full/hidden/blank, from-quote,
  and copied-draft reference `ORIG-Q-2025-77` with its read-only GET).

## Remaining

- Local commit only; coordinator live check / push remains.
