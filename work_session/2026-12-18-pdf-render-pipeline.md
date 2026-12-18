# 2026-12-18 — Professional PDF render pipeline (reliable, fast, desktop + mobile)

Branch/worktree: `taxworkservice-ntp/fix-pdf-pipeline` (from local `main` `1ec5b53`).
Local commit only — not pushed/merged/deployed. No SQL migration, no new vendor/service.

## What changed

### 1. Serverless Chromium lifecycle (`server/handlers/_lib/chromium.js`, `documents/[id]/pdf.js`)
- One memoized warm browser per function instance (`getSharedChromiumBrowser`), health
  checked with `browser.isConnected()`, auto-reset on `disconnected`, explicit
  `resetSharedChromiumBrowser()` on crash/transient failure; `browser.newPage()` per
  render and page closed in `finally`.
- Renders on an instance are serialized through a bounded FIFO queue
  (`_lib/renderQueue.js`, `maxPending = 4`): one Chromium page at a time, full queue
  rejects immediately (`503`), waiter deadline expiry rejects cleanly (`504`).
- Linux/serverless launch: `chromium.setGraphicsMode = false` (no WebGL/SwiftShader
  flags, less `/tmp` + memory), `--disable-dev-shm-usage` + `--disable-gpu` merged into
  `chromium.args` (deduped). Local/dev system Chrome launch is unchanged (`args: []`).
- One retry for transient browser/page failures (`ERR_INSUFFICIENT_RESOURCES`, `Target
  closed`, crash, disconnected, connection reset) only if budget remains
  (`_lib/renderRetry.js`); retry resets the browser and uses a fresh page, never loops.
- Local API exit hook kills a warm Chromium child so dev/test processes don't leak.
- Structured logs: `[pdf-render]` attempt timings (`launch/goto/selector/assets/pdf/total`),
  `[pdf-cache]` cache status (`hit|miss`), attempt, backfill result, total ms.
- `X-PDF-Cache: hit|miss` response header on PDF + warm JSON responses.

### 2. Timeout + Vercel config
- `vercel.json`: root `"fluid": true`; `api/index.js` `maxDuration: 300` (Hobby max);
  `regions` left `["bom1"]` (Supabase origin region unconfirmed).
- Internal render budget `RENDER_BUDGET_MS = 120s`, stage budgets
  `launch 20s / goto 30s / selector 60s / assets 10s / pdf 30s`, all bounded by the
  render deadline; retry needs ≥15s remaining. Deadline/queue failures return clear JSON
  (`502`/`503`/`504`) well before the platform cap.
- Client request timeout `PDF_REQUEST_TIMEOUT_MS = 140s` with `AbortController` combined
  with the user cancel signal (`src/lib/pdfRequest.ts`); timer/listeners cleaned up in
  `finally`. Clear Thai error messages + existing retry UI; no infinite spinner.

### 3. Lightweight export boot / fewer queries
- `src/main.tsx` detects `/documents/:id/print?export=pdf` before boot and mounts a lean
  `PrintExportRoot` (`src/app/(client)/documents/print-export.tsx`) — no `AuthProvider`,
  workspace bootstrap, `ToastProvider`, router or app shell. Normal app boot loads App
  chunks dynamically; normal in-app print preview is unchanged.
- Shared `PrintExportDocument` (`src/components/print/PrintExportDocument.tsx`) renders
  the exact same export DOM/classes/styles as the previous print-page export branch;
  `getPrintBatches` moved verbatim to `src/lib/printBatches.ts`.
- Export document sets `html[data-print-ready="true"]` after fonts + images settle + 2
  rAF; handler waits for that signal when present with the old direct wait as fallback.
- `getPrintableDocumentDataBase`: removed duplicate `invoice_delivery_notes` query
  (`getDocumentDetail` already sets it for invoices), removed dead linked-documents query,
  started reference/deal source documents concurrently and source metadata before
  awaiting profile/bank queries. Results unchanged.

### 4. Cache + prewarm
- Per-instance single-flight per cache key (`_lib/singleFlight.js`: document + variant +
  signature) around render+backfill; concurrent requests await one render. Re-checks the
  fresh cache inside the flight; backfill race guard and R2/`files` freshness unchanged.
- `src/lib/pdfWarm.ts`: variant-aware (`copyTypes` + `interleave`, matching handler
  `pdfVariant`), deduped per variant, one background retry after 2s, silent contract.
  `warmPdfAfterFinalize` warms original + copy + default combined
  (`original,copy`, interleave 1). Print preview warms original + copy + currently
  selected combined variant (copy order + interleave). Finalize/save/void/list actions
  updated to `warmPdfAfterFinalize`. Documents list bulk download remains client-side
  (unchanged).

### 5. Consistent downloads on all devices
- `src/lib/download/browserDownload.ts`: lazy object URL (revoked after 60s), native
  share only on mobile when `userActivation` is still active, share race bounded by
  user cancel signal + 30s safety timeout, `AbortError` = user dismissed share,
  `NotAllowedError`/share failure falls back to anchor download, delayed tab open on
  mobile (popup-blocked harmless, anchor click is fallback). Print preview passes the
  request signal into share/download so cancel recovers immediately.
- Print preview: `handlePrint` retry now wired (`lastFailedMode === "print"`), print
  popup-blocked toast unchanged, object URL kept 60s, separate-PDF pair aborts sibling
  request on failure, cancel only silences when the top-level controller was aborted.
- Download-center batch: `pdfBatch.ts` passes `AbortSignal` into `apiFetchBlob`
  (refresh-safe 401 retry already used `apiFetchBlob`; verified no raw `getSession()` in
  download-center), per-attempt timeout with one retry, abort stops the worker; `useDownloadJob`
  returns to idle on user cancel instead of showing an error; timeout message is Thai.

## Files
Modified:
- `vercel.json`
- `server/handlers/_lib/chromium.js`
- `server/handlers/documents/[id]/pdf.js`
- `src/main.tsx`
- `src/lib/print.ts`
- `src/lib/pdfWarm.ts`
- `src/lib/download/pdfBatch.ts`
- `src/app/(client)/documents/print.tsx`
- `src/app/(client)/download-center/index.tsx`
- `src/hooks/useDownloadJob.ts`
- `src/app/(client)/documents/index.tsx`, `src/app/(client)/documents/[id].tsx`,
  `src/app/(client)/deals/[id].tsx`
- `src/components/documents/{CreditNote,BillingNote,DeliveryNoteFromQuotation,InvoiceFromQuotation,InvoiceFromDeliveryNotes}Form.tsx`
- `tests/unit/pdfWarm.test.ts`, `tests/unit/pdfBatchRetry.test.ts`
Added:
- `server/handlers/_lib/{renderQueue,renderRetry,singleFlight}.js`
- `src/lib/{pdfRequest,printBatches,printExportRoute,download/browserDownload}.ts`
- `src/app/(client)/documents/print-export.tsx`
- `src/components/print/PrintExportDocument.tsx`
- `tests/unit/{pdfRenderPipeline,pdfRequest,browserDownload}.test.ts`

## Local measurements (test company-vitest workspace, local Vite + dev API + system Chrome)

Before (baseline `1ec5b53`, same locally running servers) on test invoice document:
- Export boot `/documents/:id/print?export=pdf&copyTypes=original&interleave=1`:
  domcontentloaded **2828ms**, `.print-sheet` **5230ms**, settled 5245ms, **17** Supabase
  requests (3× profile/client_members/client_profiles/client_features bootstrap +
  duplicate `invoice_delivery_notes`).
- Normal preview `/documents/:id/print`: `.print-sheet` **1583ms**, 17 Supabase requests.

After:
- Export boot: domcontentloaded **2069ms**, `.print-sheet` **3431ms**, settled 3445ms,
  **4** Supabase requests (`documents` + customer join, `document_line_items`,
  `invoice_delivery_notes`, `client_profiles`); no AuthProvider/workspace bootstrap.
- Normal preview: `.print-sheet` **1429ms**, 12 Supabase requests (duplicate
  `invoice_delivery_notes` gone; AuthProvider bootstrap unchanged by design).
- Dev-server module compilation is included in the page timings; request reduction and
  render-stage timings below are the portable signal.

Server render (local API, warm shared Chrome after first request):
- Cold render original: 200, `X-PDF-Cache: miss`, valid `%PDF-`, 23063 bytes, **3116ms**
  total (stage render total 1207ms: goto 163, selector 855, assets 13, pdf 36;
  launch 0 reuse).
- Repeat cache hit: 200, `X-PDF-Cache: hit`, **785ms**, identical bytes (bytes compare 0).
- Warm combined (`warm:true`): 200 miss, JSON `{success:true,cached:false}`, 2803ms
  (render total 1439ms); repeat hit 775ms; warm repeat hit JSON `{cached:true}` 757ms.
- 3 concurrent same-document copy requests: all 200, same 23063 bytes, **2443ms**
  total, one `[pdf-render]` entry / one backfill (single-flight).
- Invalid document id: 404 JSON, no opaque 500.
- Print browser layout: no horizontal overflow at 1440×900 (scrollWidth 1440) or
  390×844 iPhone UA/touch (scrollWidth 390); no page errors; print popup navigated to a
  `blob:` URL; download-center loads with no overflow.
- Playwright desktop + mobile: original/copy/both/separate ZIP downloads all valid
  (`%PDF-`/`PK`), filenames unchanged; cancel returns to idle with no error; 502/503
  error shows Thai message + "ลองใหม่" retry succeeds; mobile native-share rejection
  (`NotAllowedError`) falls back to anchor download.
- No headless Chrome processes remain after stopping the local API server.

## Verification
- `npx tsc --noEmit -p tsconfig.app.json` — clean.
- `npx tsc --noEmit -p tsconfig.node.json` — clean.
- `npm run lint` — 0 errors (54 pre-existing warnings; no new warnings from this work);
  design-system, form-routing and year-era checks pass.
- `npm run build` — passed.
- `npx vitest run tests/unit` — all **55 files / 591 tests** passed (see final run).
- `npm run test:print-layout:estimate` — passed.
- `npm run test:print-layout:fill` — passed.
- `npx tsx tests/print-layout/pagination.many.check.ts` — passed.
- `npm run test:print-layout` — pixel variants skipped because existing `win`
  baselines are from print layout v3 while code is v5 (pre-existing stale baselines;
  no template/geometry changed in this work).
- Targeted unit tests: `pdfWarm`, `pdfBatchRetry`, `pdfRequest`, `pdfRenderPipeline`,
  `browserDownload` all green.

## Static e2e / spec audit (no live e2e/DB run)
- `e2e/receipt-print-purity.spec.ts`, `e2e/deal-financials-verify.spec.ts` (print
  preview routes): preview path unchanged; getPrintableDocumentDataBase results preserved.
- `e2e/deal-flow-qa.spec.ts` C3 popup `/documents/:id/print` expects
  `article.print-sheet` visible: normal preview boot still renders it.
- `e2e/download-center.spec.ts`: stubs `**/api/documents/**` and asserts ZIP/merge/audit;
  fetchDocumentPdfs still uses `apiFetchBlob` POST with same body shape (+ explicit
  `interleave: 1`) and returns same results; abort path not touched by spec.
- `tests/integration/printData.spec.ts` characterization expectations preserved
  (invoice DN link ordering, billing note linked invoices/items, receipt via billing
  note outstanding math, bank/profile attach). Not run here (live Supabase/workspace
  reset disallowed in this task).
- `tests/print-layout/*` fixture/scripts unchanged.

## Risks / verify after deploy
- Vercel serverless Chromium reuse/queue cannot be reproduced on local desktop Chrome:
  verify first cold render + repeated hit on Hobby with `fluid: true` + `maxDuration: 300`,
  memory headroom, and `@sparticuz/chromium` extraction (v149 still lists the SwiftShader
  archive in `executablePath()`; `setGraphicsMode = false` removes SwiftShader/GL flags
  and `--disable-dev-shm-usage`/`--disable-gpu` are applied on Linux).
- Watch `[pdf-render]`/`[pdf-cache]` logs and `X-PDF-Cache` header in production for
  cache hit rate, stage timings, single-flight behavior, queue 503s and any retry logs.
- Verify instance reuse keeps a healthy warm browser across Fluid invocations and that
  crashes/disconnects relaunch cleanly (no leaked Chromium).
- Verify real iOS Safari / Android Chrome share-sheet downloads (headless only verified
  share rejection fallback; 30s share timeout + cancel abort implemented).
- Existing win print-layout v3 baselines remain stale; recapture only if a layout change
  is intentional (not part of this work).
- Confirm `fluid: true` root config is accepted by the deployed Vercel project and that
  `maxDuration: 300` takes effect for `api/index.js`.
