# 2026-12-18 — Professional PDF render pipeline (reliable, fast, desktop + mobile)

Branch/worktree: `taxworkservice-ntp/fix-pdf-pipeline` (from local `main` `1ec5b53`).
Initial commit `8553ba2`; follow-up hardening commit on top of it after independent
review (`review-pdf-pipeline/REVIEW-PDF-PIPELINE.md`). Local commits only — not
pushed/merged/deployed. No SQL migration, no new vendor/service.

## What changed

### 1. Serverless Chromium lifecycle (`server/handlers/_lib/chromium.js`, `documents/[id]/pdf.js`)
- One memoized warm browser per function instance (`getSharedChromiumBrowser`), health
  checked with `browser.isConnected()`, auto-reset on `disconnected`, explicit
  `resetSharedChromiumBrowser()` on crash/transient failure/hard deadline; one
  `browser.newPage()` per render and page closed (bounded) in `finally`.
- Renders on an instance are serialized through a bounded FIFO queue
  (`_lib/renderQueue.js`, `maxPending = 4`, `maxPendingLow = 2`): one Chromium page at a
  time. Normal (real download) queue full rejects immediately (`503`); waiter deadline
  expiry rejects cleanly (`504`). Warm jobs run at low priority: they are skipped
  (`503`, client warm retries once in background) when real work is active/waiting, at
  most two warm jobs wait behind an active warm render, normal work always drains before
  warm waiters, and warm waiters never count toward normal `maxPending` — so warm
  backlog cannot cause real downloads to get 503.
- Hard render deadline: each queue task races the whole `renderPdfWithRetry` loop
  against `RENDER_BUDGET_MS` (`_lib/renderRetry.js` `raceHardDeadline`); on hard deadline
  the shared browser is reset (bounded close) before releasing the queue slot so an
  unbounded Playwright await can never wedge the instance. Cleanup helpers
  (`describeRenderPage`, `page.close`) are time-bounded; page close timeout also resets
  the browser. Individual stages/operations are bounded too
  (`extract 90s / launch 20s / page 15s / operation 10s / goto 30s / selector 60s /
  assets 10s / pdf 30s / cleanup 2s`), all clamped by the overall deadline.
- Linux/serverless launch: `chromium.setGraphicsMode = false` (removes WebGL/ANGLE/
  SwiftShader flags; note installed `@sparticuz/chromium@149` still extracts the
  swiftshader archive during `executablePath()` but never uses it with graphics
  disabled), `--disable-dev-shm-usage` + `--disable-gpu` merged into `chromium.args`
  (deduped). Local/dev system Chrome launch is unchanged (`args: []`).
- First-call executable extraction is separately bounded and memoized (`launchOptionsPromise`)
  and survives browser resets, so a launch retry never re-extracts. Launch timeout and
  "Chromium browser is not connected" are transient retryable once with remaining
  budget; retry resets the browser and uses a fresh page, never loops.
- Exit cleanup is best-effort only: Playwright's `Browser` exposes no child-process
  handle (previous `browser.process?.()` tracking was dead code and removed); the exit
  hook asks the known shared browser to close, and Playwright normally closes the child
  when its pipe closes. No SIGKILL claim.
- Structured logs: `[pdf-render]` attempt timings (`extract/launch/goto/selector/assets/
  pdf/total`, total across retries), `[pdf-cache]` cache status (`hit|miss`), document
  render version, attempt, backfill result, total ms.
- `X-PDF-Cache: hit|miss` response header on PDF + warm JSON responses.

### 2. Timeout + Vercel config
- `vercel.json`: root `"fluid": true`; `api/index.js` `maxDuration: 300` (Hobby max);
  `regions` left `["bom1"]` (Supabase origin region unconfirmed).
- `RENDER_BUDGET_MS = 120s` is measured from **request start** (auth/profile/document/
  signature/customer preflight + queue wait + render). `backfillPdfCache` is raced with
  a `10s` budget (`backfillPdfCacheWithBudget`), so worst-case server response is ~130s.
  Deadline/queue failures return clear JSON (`502`/`503`/`504`) well before the platform
  cap.
- Client request timeout `PDF_REQUEST_TIMEOUT_MS = 160s` with `AbortController` combined
  with the user cancel signal (`src/lib/pdfRequest.ts`); above worst-case server response
  and below 300s cap; timer/listeners cleaned up in `finally`. Clear Thai error messages
  + existing retry UI; no infinite spinner.

### 3. Lightweight export boot / fewer queries
- `src/main.tsx` detects `/documents/:id/print?export=pdf` before boot and mounts a lean
  `PrintExportRoot` (`src/app/(client)/documents/print-export.tsx`) — no `AuthProvider`,
  workspace bootstrap, `ToastProvider`, router or app shell. Normal app boot loads App
  chunks dynamically; normal in-app print preview is unchanged. `boot()` rejection is
  caught, logged, and renders a Thai error card with retry (never a blank page).
- Shared `PrintExportDocument` (`src/components/print/PrintExportDocument.tsx`) renders
  the exact same export DOM/classes/styles as the previous print-page export branch;
  `getPrintBatches` moved verbatim to `src/lib/printBatches.ts`; stack carries
  `data-print-export="true"` so the handler only waits for the readiness observer on new
  bundles (old-bundle deploy race falls straight to legacy wait).
- Export document sets `html[data-print-ready="true"]` after fonts + images settle + 2
  rAF; both font and image waits are capped at 5s (parallel) so readiness is always set.
  Handler waits for that signal when present with bounded legacy fallback (fonts race
  capped too).
- `getPrintableDocumentDataBase`: removed duplicate `invoice_delivery_notes` query
  (`getDocumentDetail` already sets it for invoices), removed dead linked-documents query,
  started reference/deal source documents concurrently and source metadata before
  awaiting profile/bank queries. Results unchanged.

### 4. Cache + prewarm
- Per-instance single-flight keyed by **`cacheKey@render_updated_at`**
  (`renderFlightKey` in `_lib/singleFlight.js`): same-version concurrent requests share
  one render; a post-edit request can never join a pre-edit flight or receive stale bytes.
  R2/`files` cache key stays versionless and freshness/backfill race guards unchanged.
  Re-check inside the flight still uses that request's own document snapshot.
- `src/lib/pdfWarm.ts`: variant-aware (`copyTypes` + `interleave`, matching handler
  `pdfVariant`), deduped per variant, one background retry after 2s, silent contract.
  `warmPdfAfterFinalize` warms original + copy (reduced from 3 eager variants; combined
  variant is warm-on-preview, which selects exact copy order + interleave). Finalize/
  save/void/list actions updated to `warmPdfAfterFinalize`. Documents list bulk download
  remains client-side (unchanged). Server warm renders are low priority; skipped warms
  return 503 so the background retry can try again later, never blocking real downloads.

### 5. Consistent downloads on all devices
- `src/lib/download/browserDownload.ts`: lazy object URL (revoked after 60s), native
  share only on mobile when `userActivation` is still active, share race bounded by
  user cancel signal + 30s safety timeout, `AbortError` = user dismissed share,
  `NotAllowedError`/share failure falls back to anchor download, delayed tab open on
  mobile (popup-blocked harmless, anchor click is fallback). Print preview passes the
  request signal into share/download so cancel recovers immediately.
- Print preview: `handlePrint` retry wired (`lastFailedMode === "print"`), print
  popup-blocked toast unchanged, object URL kept 60s, separate-PDF pair uses
  `Promise.allSettled` so the specific failure wins over the sibling's abort error,
  cancel only silences when the top-level controller was aborted.
- Download-center batch: `pdfBatch.ts` passes `AbortSignal` into `apiFetchBlob`
  (refresh-safe 401 retry already used `apiFetchBlob`; verified no raw `getSession()` in
  download-center), per-attempt timeout with one retry, abort stops the worker;
  `useDownloadJob` returns to idle on user cancel instead of showing an error; timeout
  message is Thai.

## Follow-up review fixes (on top of `8553ba2`)
- **B1 (blocker):** single-flight key includes `document.render_updated_at`
  (`renderFlightKey`), with unit test proving distinct versions get distinct flights and
  same-version requests share one.
- **S1:** hard deadline race around whole render loop (`raceHardDeadline`), bounded
  cleanup/page close/describe, bounded operations/assets evaluate and legacy fonts wait,
  browser reset on hard deadline/close timeout; `PrintExportDocument` fonts race capped 5s.
- **S2:** removed dead `browser.process?.()` tracking; best-effort exit hook calls
  `browser.close()`; reset uses timer-clearing `raceTimeout`; comments/report corrected.
- **S3:** extraction separated from launch timeout (`extractMs` vs `launchMs`), launch
  options memoized across reset; launch timeout/not-connected retryable once.
- **S4:** render deadline from request start; backfill bounded 10s; client timeout 160s.
- **S5:** queue low-priority/backpressure for warm jobs + reduced finalize warm set
  (original + copy; preview adds selected combined); normal work never 503s from warm
  backlog; silent retry contract kept.
- **S6:** `main.tsx` boot catch renders Thai error card + logs.
- Nice-to-have: SwiftShader comment corrected; failed-render log total covers all
  attempts; `pdf` stage label set before deadline pre-check; `data-print-export` marker
  for readiness fallback; 11 behavioral `browserDownload` tests (share success/dismissed/
  NotAllowed fallback/popup blocked/timeout/cancel/pre-aborted/inactive activation/
  desktop); separate-pair specific error wins; queue/retry/hard-deadline tests added.

## Files
Modified in `8553ba2`:
- `vercel.json`
- `server/handlers/_lib/chromium.js`
- `server/handlers/documents/[id]/pdf.js`
- `src/main.tsx`, `src/lib/print.ts`, `src/lib/pdfWarm.ts`, `src/lib/download/pdfBatch.ts`
- `src/app/(client)/documents/print.tsx`, `src/app/(client)/download-center/index.tsx`
- `src/hooks/useDownloadJob.ts`
- `src/app/(client)/documents/index.tsx`, `src/app/(client)/documents/[id].tsx`,
  `src/app/(client)/deals/[id].tsx`
- `src/components/documents/{CreditNote,BillingNote,DeliveryNoteFromQuotation,InvoiceFromQuotation,InvoiceFromDeliveryNotes}Form.tsx`
- `tests/unit/pdfWarm.test.ts`, `tests/unit/pdfBatchRetry.test.ts`
Added in `8553ba2`:
- `server/handlers/_lib/{renderQueue,renderRetry,singleFlight}.js`
- `src/lib/{pdfRequest,printBatches,printExportRoute,download/browserDownload}.ts`
- `src/app/(client)/documents/print-export.tsx`
- `src/components/print/PrintExportDocument.tsx`
- `tests/unit/{pdfRenderPipeline,pdfRequest,browserDownload}.test.ts`
Follow-up commit modifies: `chromium.js`, `renderQueue.js`, `renderRetry.js`,
`singleFlight.js`, `pdf.js`, `print.tsx`, `PrintExportDocument.tsx`, `pdfRequest.ts`,
`pdfWarm.ts`, `main.tsx`, `pdfRenderPipeline.test.ts`, `browserDownload.test.ts`,
`pdfWarm.test.ts`, this session note.

## Local measurements (test company-vitest workspace, local Vite + dev API + system Chrome)

Before (baseline `1ec5b53`):
- Export boot `/documents/:id/print?export=pdf&copyTypes=original&interleave=1`:
  domcontentloaded **2828ms**, `.print-sheet` **5230ms**, settled 5245ms, **17** Supabase
  requests (bootstrap duplicates + duplicate `invoice_delivery_notes`).
- Normal preview `/documents/:id/print`: `.print-sheet` **1583ms**, 17 requests.

After `8553ba2`:
- Export boot: domcontentloaded **2069ms**, `.print-sheet` **3431ms**, settled 3445ms,
  **4** Supabase requests (`documents` + customer join, `document_line_items`,
  `invoice_delivery_notes`, `client_profiles`); no AuthProvider/workspace bootstrap.
- Normal preview: `.print-sheet` **1429ms**, 12 Supabase requests (duplicate
  `invoice_delivery_notes` gone; AuthProvider bootstrap unchanged by design).

Follow-up local checks (after review fixes; local network variability noted):
- API cold render original / hit / concurrent copy (same document):
  cold 200 miss **4166ms** (request total; stage render total 1404ms), hit 200 hit
  **1507ms**, 3 concurrent copy requests all 200 same 25213 bytes and **2502ms** total
  with one `[pdf-render]` entry / one backfill.
- Warm contention test: real download active + warm request same time -> warm returned
  **503** (`PDF renderer is busy`) in 1026ms while real returned **200** in 3050ms;
  warm retried after real finished -> 200 `{success:true,cached:false}`.
- Export route DOM smoke: `.print-export-stack[data-print-export="true"]` present,
  `data-print-ready="true"` set; boot chunk abort test rendered the Thai error card with
  0 page errors.
- Cold render local stage breakdown: extract 0–1ms (warm dev), launch 193–207ms,
  goto 159–1878ms, selector 838–1343ms, assets 9–10ms, pdf 30–33ms.
- No headless Chrome processes remained after stopping the local API server (Playwright
  closes child with pipe; exit hook is best-effort).

## Verification (follow-up final state)
- `npx tsc --noEmit -p tsconfig.app.json` — clean.
- `npx tsc --noEmit -p tsconfig.node.json` — clean.
- `npm run lint` — 0 errors (54 pre-existing warnings; no new warnings);
  design-system, form-routing, year-era checks pass.
- `npm run build` — passed.
- `npx vitest run tests/unit` — **55 files / 604 tests passed** (includes updated
  `pdfRenderPipeline` 16, `browserDownload` 11, `pdfWarm` 11, `pdfRequest` 6,
  `pdfBatchRetry` 5).
- `npm run test:print-layout:estimate` — passed.
- `npm run test:print-layout:fill` — passed.
- `npx tsx tests/print-layout/pagination.many.check.ts` — passed.
- `npm run test:print-layout` — pixel variants skipped because existing `win` baselines
  are print layout v3 while code is v5 (pre-existing stale baselines; no template or
  geometry changed).
- Local test artifacts cleaned (files rows for test docs deleted, `.local-storage`
  removed, dev servers stopped, no headless Chrome remains).

## Static e2e / spec audit (no live e2e/DB run)
- `e2e/receipt-print-purity.spec.ts`, `e2e/deal-financials-verify.spec.ts` (print
  preview routes): preview path unchanged; `getPrintableDocumentDataBase` results
  preserved.
- `e2e/deal-flow-qa.spec.ts` C3 popup `/documents/:id/print` expects
  `article.print-sheet` visible: normal preview boot still renders it (verified local
  preview/export smoke).
- `e2e/download-center.spec.ts`: stubs `**/api/documents/**`, asserts ZIP/merge/audit;
  `fetchDocumentPdfs` still uses `apiFetchBlob` POST with same body shape (+ explicit
  `interleave: 1`), abort path untouched by spec; timeout retry added.
- `tests/integration/printData.spec.ts` characterization expectations preserved (not
  run: live Supabase/workspace reset disallowed here).
- `tests/print-layout/*` fixture/scripts unchanged.

## Risks / verify after deploy
- Vercel serverless Chromium reuse/queue cannot be reproduced on local desktop Chrome:
  verify first cold render + repeated hit on Hobby with `fluid: true` + `maxDuration: 300`,
  memory headroom, cold extraction time (<90s extraction + <20s launch budget), and
  `@sparticuz/chromium@149` extraction behavior (`setGraphicsMode = false` removes GL/
  SwiftShader flags; archive still extracted).
- Watch `[pdf-render]`/`[pdf-cache]` logs and `X-PDF-Cache` header in production for hit
  rate, stage timings, single-flight, warm-skip 503s (expected under contention; client
  retries once), queue saturation and retry logs.
- Verify Fluid instance reuse keeps a healthy warm browser across invocations and that
  crashes/disconnects/hard deadlines relaunch cleanly without leaked Chromium; exit hook
  is best-effort only (Playwright closes child on pipe close).
- Verify real iOS Safari / Android Chrome share-sheet downloads and dismissal/cancel
  behavior (headless covered rejection fallback, timeout and cancel in unit tests).
- Existing win print-layout v3 baselines remain stale; recapture only if layout change
  intended (not part of this work).
- Confirm `fluid: true` root config is accepted by the deployed Vercel project and that
  `maxDuration: 300` takes effect for `api/index.js`.
- Optional future: separate-download `useDownloadJob` hook test/hook coverage; WHT
  download path still uses its pre-existing raw fetch helper (outside document PDF scope).
