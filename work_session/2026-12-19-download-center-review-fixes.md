# 2026-12-19 — Download center review fixes (B1 + S1/S3/S4)

Follow-up to `2ea5b28` on branch `taxworkservice-ntp/fix-download-center`.
Review report: `review-download-center/REVIEW-DOWNLOAD-CENTER.md` (NEEDS CHANGES).
Local commit only — no push/merge/deploy/SQL.

## B1 — copy-only export parser (blocker)

- `src/lib/printExportRoute.ts`: added shared `parseCopyTypesParam(params)` handling
  single `copyTypes=copy`, `copyTypes=original`, both two-item permutations
  (`copy,original` / `original,copy`) and the legacy `copyType=copy` fallback.
  `parsePrintExportTarget` uses it.
- `src/app/(client)/documents/print.tsx`: preview export branch now uses the same
  `parseCopyTypesParam(searchParams)` (removed duplicated parser).
- `src/constants/index.ts`: `PRINT_LAYOUT_VERSION` bumped `5 → 6` so cached
  `copy-<signature>` entries that may hold original bytes are not served. Expect
  one cold render per variant after deploy; old entries become pruneable orphans.
- `tests/unit/pdfRenderPipeline.test.ts`: unit coverage for single values,
  permutations, fallback and server-payload → URL → parser round-trip.

## S1 — retry snapshot uses the failed job's selection

- `src/app/(client)/download-center/index.tsx`: `lastDocsJobRef` now snapshots
  `{ copyType, copyTypes, mergePdf, zipGrouping }` with docs/meta. `runDocumentsJob`
  uses the snapshot (`options ?? current state`), and `retryFailedDocuments` passes
  the saved options so retry renders/logs the original version and format even if
  the user changes chips/toggles before clicking retry.

## S2 — mobile visual baseline (not refreshed here)

- Environment is `win32`; only the darwin baseline exists:
  `e2e/visual.mobile.spec.ts-snapshots/download-center-visual-mobile-darwin.png`.
  No wrong-platform snapshot was committed.
- Needed on macOS/CI darwin with the test Supabase env/auth setup:
  `npm run test:ui-snapshots:mobile:update`
  then commit `e2e/visual.mobile.spec.ts-snapshots/download-center-visual-mobile-darwin.png`.

## S3 — stronger e2e coverage

- `e2e/download-center.spec.ts`:
  - copy ZIP test captures POST bodies from `/api/documents/**` and asserts
    `copyTypes: ["copy"]`, then opens the downloaded ZIP and asserts every entry
    name ends `_สำเนา.pdf`;
  - merge checkbox enabled for original and copy, disabled for both;
  - both-copy confirm summary asserted (builder confirm modal shows
    `ต้นฉบับ + สำเนา`);
  - existing tests untouched.

## S4 — hard-deadline continuation vs shared browser recycle/reset

- `server/handlers/_lib/renderRetry.js`: added `canMaintainSharedBrowser(deadline, now)`
  (false at/after deadline, true before or without numeric deadline).
- `server/handlers/_lib/chromium.js`: `resetSharedChromiumBrowser(expectedBrowser?)`
  and `recycleSharedChromiumBrowserAfterRender(expectedBrowser?, limit?)` only act
  while that exact browser is still the shared instance; stale credits/resets are
  ignored and return `false`. Counter resets on reset/disconnect/relaunch as before.
- `server/handlers/documents/[id]/pdf.js`:
  - `renderPdfAttempt` carries the browser on success and non-enumerable
    `renderBrowser` on wrapped errors; all render-path resets pass that browser;
  - all render-path resets/recycle check `canMaintainSharedBrowser(deadline)`, so
    late continuations after a hard deadline cannot touch a newer browser;
  - success recycle is now detached (`void ... .catch`) from the response path: it
    clears the shared memo synchronously and closes the old browser in the
    background, so it cannot push a near-deadline success past the hard deadline.
- `tests/unit/pdfRenderPipeline.test.ts`: added deadline helper test + stale
  late recycle/reset identity test; updated recycle calls to pass the browser.

## Nice-to-have

- `src/lib/download/pdfBatch.ts`: narrowed retryable `TypeError` to network fetch
  error messages only; added unit test that a non-network `TypeError` is not retried.

## Verification

- `npx tsc --noEmit -p tsconfig.app.json` — pass.
- `npx tsc --noEmit -p tsconfig.node.json` — pass.
- `npm run lint` — pass: 0 errors, 54 pre-existing warnings; design-system,
  form-routing, year-era checks passed.
- `npm run build` — pass (Vite; existing `%VITE_SUPABASE_URL%` warnings only).
- Targeted unit tests (pdfBatchRetry, pdfRenderPipeline, pdfWarm, pdfRequest,
  browserDownload, downloadCopySelection) — 6 files / 77 tests passed.
- Full `npx vitest run tests/unit` (dummy `VITE_SUPABASE_URL` /
  `VITE_SUPABASE_ANON_KEY`, `.env.local` absent) — 57 files / 640 tests passed.
- `npx playwright test e2e/download-center.spec.ts --list` (dummy env) —
  12 tests in 2 files listed (setup + 11 download-center).
- Local render check (temporary Vite harness importing the shared parser +
  `PrintExportDocument` from the real fixture, local Chrome):
  - `copyTypes=original`: label `ต้นฉบับ`, 1 PDF page, valid `%PDF-`;
  - `copyTypes=copy`: label `สำเนา`, 1 PDF page, valid `%PDF-`;
  - `copyTypes=original,copy`: labels `ต้นฉบับ`,`สำเนา`, 2 PDF pages, valid;
  - `copyTypes=copy&template=classic_v2`: classic label `สำเนา`, 1 page, valid.
- Local Chrome shared-browser check with new API: reset closes first, new browser
  launches, stale `recycle(first)` / `resetSharedChromiumBrowser(first)` return
  false without closing the new browser, current browser recycles at 10 credits and
  a third browser launches connected; closed cleanly.

## Remaining / notes

- S2 darwin mobile baseline still needs regeneration on macOS/CI darwin.
- Live e2e and real Supabase/DB were not run; production Vercel memory pressure not
  reproduced.
- Cache version bump means first download per variant after deploy is a miss; old
  cache objects remain until lifecycle rule/prune.
