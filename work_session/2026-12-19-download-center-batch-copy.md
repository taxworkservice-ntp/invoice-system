# 2026-12-19 — Download center batch PDF resilience + copy (สำเนา) option

Branch/worktree: `taxworkservice-ntp/fix-download-center` (from local `main` `aff0d71`).
Local commit only — not pushed/merged/deployed. No SQL, no cache/backfill changes.

## Part A — batch PDF resilience

- `src/lib/download/pdfBatch.ts`
  - Default `concurrency` is now `1` (sequential) so one tab never fires parallel
    serverless Chromium renders; `concurrency` option remains overridable.
  - Retry attempts increased to 3 total (1.5s then 3s backoff, abort-aware) and
    network failures (`TypeError` / fetch failure) are retried alongside timeout,
    408, 429 and 5xx. HTTP status still shown on final failure; cancellation stops
    immediately (including during backoff).
- `server/handlers/_lib/renderRetry.js`
  - `isTransientRenderError` now also inspects `error.renderInfo.consoleErrors` and
    `pageErrors` (covers `ERR_INSUFFICIENT_RESOURCES` logged in console with a
    generic/target-closed error; non-retryable codes still win).
  - Added `retryResetDelayMs` (bounded pause capped by the render deadline).
- `server/handlers/documents/[id]/pdf.js`
  - After a transient failure: reset shared browser, wait bounded 600ms (capped by
    deadline), then the single retry.
  - After every successful render: call `recycleSharedChromiumBrowserAfterRender()`.
- `server/handlers/_lib/chromium.js`
  - Shared browser is recycled after `MAX_SHARED_BROWSER_RENDERS = 10` successful
    renders (reset counter on reset/disconnect/relaunch). `resetSharedChromiumBrowser`
    closes cleanly and next render launches fresh.
- `src/components/download/DownloadJobBar.tsx`
  - Partial-failure list keeps the retry button and adds a hint that retry creates
    only the failed files again.

## Part B — original / copy / both selector

- Added `src/lib/download/copySelection.ts`:
  - `DownloadCopySelection = "original" | "copy" | "both"`;
    options order ต้นฉบับ / สำเนา / ต้นฉบับ + สำเนา;
    `copyTypesForSelection` (`original→[original]`, `copy→[copy]`,
    `both→[original,copy]`), `copySelectionLabel`, `canMergeSelection` (`both` false).
- `src/app/(client)/download-center/index.tsx`
  - State/type now includes `copy` (default remains `original`); chips render in the
    new order with `flex-wrap` for mobile; preset and builder flows both use the
    selected version.
  - Merge allowed for `original` or `copy` (`copyType !== "both"`), never `both`;
    button/confirm labels updated accordingly; confirm summary shows `สำเนา` /
    `ต้นฉบับ + สำเนา`; `logDownload` records `copyType` including `copy`.
  - Filenames keep existing `documentPdfFilename` variants: copy → `_สำเนา.pdf`,
    both → `_2ฉบับ.pdf`.
- `e2e/download-center.spec.ts`: added builder copy ZIP test (chip + confirm summary).

## Verification (this worktree)

- `npx tsc --noEmit -p tsconfig.app.json` — pass (no output).
- `npx tsc --noEmit -p tsconfig.node.json` — pass (no output).
- `npm run lint` — pass (0 errors; 54 pre-existing warnings; design/form-routing/
  year checks passed).
- `npm run build` — pass (Vite build, existing `%VITE_SUPABASE_URL%` warnings only).
- Targeted unit tests: `pdfBatchRetry` (12), `pdfRenderPipeline` (21), `pdfWarm`
  (18), `pdfRequest` (6), `browserDownload` (11), `downloadCopySelection` (4) — all
  pass.
- Full `tests/unit`: 57 files / 635 tests pass when `VITE_SUPABASE_URL` and
  `VITE_SUPABASE_ANON_KEY` are supplied (`.env.local` absent in this worktree;
  without them the two supabase-importing suites fail at module import).
- e2e static audit: `npx playwright test e2e/download-center.spec.ts --list` lists
  the spec + new copy test (10 download-center tests + auth setup); live e2e not run
  (no Supabase env/DB access).
- Local Chrome recycle check: launched local shared Chromium, recycled after 10
  render credits, confirmed fresh browser object connected, closed cleanly.

## Remaining risks

- Real Vercel serverless memory pressure not reproduced locally; mitigation is the
  client sequential default + longer retries and server transient classification +
  600ms reset delay + 10-render browser recycle.
- Client retries extend a persistent failure from ~2 attempts to 3 attempts with
  ~4.5s added wait; UI still shows progress/cancel.
