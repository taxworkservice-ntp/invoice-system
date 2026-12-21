# 2026-12-21 — HOTFIX: production PDF 502 (ERR_INSUFFICIENT_RESOURCES / page timeout)

Starting point: `origin/main` `7078a2f` on branch
`taxworkservice-ntp/hotfix-pdf-resources`. Local commit only — no push / merge /
deploy / SQL.

## Root cause (evidence)

The failure is **not** from the recent client print/preview commits
(`4cbd445`, `557b476`, `7078a2f`):

- Export boot chunk graph was unchanged/slightly smaller: main static 940.6 kB
  in both `462a496` and `7078a2f`; export union static 1,305,560 B (`462a496`)
  vs 1,303,208 B (`7078a2f`). The failing `page.goto` is at ~1.2 s across both
  attempts; the export page's JS/templates never run before navigation fails.
- Live production probe on a `testcompany@gmail.com` delivery note
  (`771a2681-…`, read-only PDF request, `warm` not set):
  - `copyTypes=original` → 200, 13.2 s cold cache miss, valid PDF.
  - `copyTypes=original,copy&interleave=1` → **502**
    `PDF render failed (stage=page elapsed=15003ms reason=Creating print page timed out)`
    — `browser.newPage()` hung on the reused warm Chromium, **before any page
    was loaded**.
- The handler kept one `--single-process` serverless Chromium alive across
  requests (`getSharedChromiumBrowser`, recycled only after 10 renders). A
  warmed instance's renderer retained memory across pages; once wedged, the
  shared browser failed `newPage` / `goto` (ERR_INSUFFICIENT_RESOURCES) for
  subsequent requests. A non-transient `stage=page` timeout also never reset
  the shared browser, so that instance stayed poisoned for later requests.
  `PRINT_LAYOUT_VERSION 6→7` increased cold renders per instance, making the
  accumulated-memory failure show up in production.

## Fix

- `server/handlers/documents/[id]/pdf.js`: launch a **dedicated Chromium per
  render attempt** (`launchChromium()`, still memoizing executable extraction)
  and close it in `finally` (bounded by `cleanupMs`); no browser is reused
  across requests. The serial render queue still guarantees one browser at a
  time. Track `activeRenderBrowser` so the hard-deadline path closes a wedged
  browser. Retry uses a fresh browser after the bounded reset delay. Shared
  browser helpers remain in `_lib/chromium.js` for test coverage/compat but
  the PDF handler no longer uses them.
- `server/handlers/_lib/renderRetry.js`: classify `Creating print page timed
  out` as transient so the single retry gets a fresh browser.
- `vite.config.ts`: pin Vite's virtual `vite/preload-helper` (and
  modulepreload polyfill) to `react-vendor`. Previously Rollup merged the
  helper into the `pdf` (jspdf) chunk, so the entry module statically loaded
  the 342 kB jspdf bundle plus the 390 kB vendor bundle on **every** page —
  including the lean server-side PDF export root. Entry static closure drops
  from 940,609 B (4 chunks) to 192,802 B (2 chunks); export union static
  closure drops from 1,305,560 B to 954,692 B (saves ~351 kB jspdf parse per
  render, lower Chromium boot memory/CPU). Print output and
  `PRINT_LAYOUT_VERSION = 7` are unchanged.

## Verification

- `npx tsc --noEmit -p tsconfig.app.json` / `tsconfig.node.json` — pass.
- `npm run lint` — 0 errors (54 pre-existing warnings), design/form-routing/
  year-era checks pass.
- `npm run build` — pass; `index-CnQWzLdb.js` (3 kB) imports only
  `react-vendor-Dz8VOTRt.js` (189.8 kB).
- `npx vitest run tests/unit` — 61 files / 684 tests passed (includes new
  `Creating print page timed out` transient assertion).
- `npm run test:print-layout:estimate` / `:fill` — pass.

## Remaining

- Coordinator deploy + live verification (owner document + repeated renders on
  a warm Vercel instance) required.
- If Vercel memory pressure still occurs on a single large document, raise the
  function memory in Vercel project settings (not changed here to avoid plan
  risk).
