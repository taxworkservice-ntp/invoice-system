import { useEffect, useRef, useState, type ReactNode } from "react";
import { Loader2, AlertTriangle } from "lucide-react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Button } from "../../../components/ui/Button";
import { Spinner } from "../../../components/ui/Spinner";
import { SectionCard } from "../../../components/ui/SectionCard";
import { Switch } from "../../../components/ui/Switch";
import { StatusBadge } from "../../../components/ui/StatusBadge";
import { PrintDocument } from "../../../components/print/PrintDocument";
import type { CopyType } from "../../../components/print/PrintDocument";
import { PrintDocumentClassicV2 } from "../../../components/print/PrintDocumentClassicV2";
import { PrintErrorBoundary } from "../../../components/print/PrintErrorBoundary";
import { PrintExportDocument } from "../../../components/print/PrintExportDocument";
import { getPrintDocumentData, type PrintDocumentData } from "../../../lib/print";
import { getPrintBatches } from "../../../lib/printBatches";
import { apiFetchBlob } from "../../../lib/api";
import { buildZipBlob, safeZipSegment } from "../../../lib/download/zip";
import { saveBlobToDevice } from "../../../lib/download/browserDownload";
import {
  documentPdfFilename,
  documentZipFilename,
  type DocumentCopyVariant,
} from "../../../lib/download/filename";
import { warmPdfCache, warmPdfVariant } from "../../../lib/pdfWarm";
import {
  isAbortError,
  pdfRequestErrorMessage,
  withPdfRequestSignal,
} from "../../../lib/pdfRequest";
import { useToast } from "../../../hooks/useToast";
import { PRINT_LAYOUT_VERSION, PRINT_SHEET_HEIGHT_PX } from "../../../constants";
import { useWorkspaceFeatures } from "../../../hooks/useAuth";

type CopyOrder = "original-first" | "copy-first";

type SaveMode = "single" | "combined" | "separate" | "print";

/** Small segmented toggle (rounded-control + line + primary tokens). */
function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: Array<{ value: T; label: string; title?: string }>;
  onChange: (value: T) => void;
}) {
  return (
    <div className="inline-flex items-center rounded-control border border-line bg-ink-50 p-0.5">
      {options.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            title={option.title}
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={`rounded-[6px] px-2 py-0.5 text-label font-medium transition-colors ${
              active
                ? "border border-line-strong bg-white text-ink-900"
                : "border border-transparent text-ink-500 hover:text-ink-700"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** Inline "label + control" group for the download toolbar. */
function InlineControl({
  label,
  className = "",
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-2 ${className}`}>
      <span className="text-label font-medium text-ink-500">{label}</span>
      {children}
    </div>
  );
}

export default function DocumentPrintPreviewPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const [data, setData] = useState<PrintDocumentData | null>(null);
  const { hasFeature } = useWorkspaceFeatures(data?.document.user_id);
  const dnAppendixFeatureEnabled = hasFeature("dn_appendix");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [pdfError, setPdfError] = useState("");
  // A sheet that throws while rendering leaves a blank page behind: the error
  // boundary renders null and the failure is otherwise invisible — on screen it
  // looks like an empty document, and in a downloaded PDF it looks like a blank
  // page. The preview reports it here so the user can see (and quote) what
  // went wrong instead of staring at an empty sheet.
  const [renderError, setRenderError] = useState("");
  const previewFrameRef = useRef<HTMLDivElement | null>(null);
  const previewSheetRef = useRef<HTMLDivElement | null>(null);
  const [previewScale, setPreviewScale] = useState(1);
  const [previewHeight, setPreviewHeight] = useState<number | null>(null);
  const [previewViewportWidth, setPreviewViewportWidth] = useState<number | null>(null);
  const [previewMarginLeft, setPreviewMarginLeft] = useState<number | null>(null);
  // Pages whose content is taller than A4. The preview grows past the page
  // edge, but the exported PDF clips it (the page box is a fixed 297mm with
  // overflow hidden) — so the preview warns before a truncated file is made.
  const [overflowPages, setOverflowPages] = useState<number[]>([]);
  const [savingMode, setSavingMode] = useState<SaveMode | null>(null);
  const savingPdf = savingMode !== null;
  // Progress for the visible download status (total > 1 → determinate bar).
  const [downloadProgress, setDownloadProgress] = useState<{ current: number; total: number } | null>(null);
  const [showSlowHint, setShowSlowHint] = useState(false);
  const [lastFailedMode, setLastFailedMode] = useState<SaveMode | null>(null);
  // Which copy a failed single download was for, so the retry repeats it.
  const [lastFailedCopyType, setLastFailedCopyType] = useState<CopyType>("original");
  const abortRef = useRef<AbortController | null>(null);
  const toast = useToast();
  const [dnAppendix, setDnAppendix] = useState(
    data?.document.dn_appendix === true && (data?.invoiceDeliveryNotes.length ?? 0) > 0,
  );
  const blankForm = data?.document.is_blank_form === true;
  const exportMode = searchParams.get("export") === "pdf";
  const exportCopyTypes = searchParams.get("copyTypes") === "copy,original"
    ? ["copy", "original"] as CopyType[]
    : searchParams.get("copyTypes") === "original,copy"
      ? ["original", "copy"] as CopyType[]
      : [searchParams.get("copyType") === "copy" ? "copy" : "original"] as CopyType[];
  // โหมดอ้างอิง (ref mode — one printed line per delivery note) is chosen when
  // the invoice is created, on the create form, and saved into its lines: a
  // summary invoice cannot be expanded back into item detail, so it must not be
  // a switch that any print can flip. The preview prints what the document is.
  // Expectation-setting line if the render takes a while (cold renders run
  // 10–30s; cached ones are instant).
  useEffect(() => {
    if (!savingPdf) {
      setShowSlowHint(false);
      return;
    }
    const timer = window.setTimeout(() => setShowSlowHint(true), 4000);
    return () => window.clearTimeout(timer);
  }, [savingPdf]);

  const [copyOrder, setCopyOrder] = useState<CopyOrder>(() => {
    if (typeof window === "undefined") return "original-first";
    return window.localStorage.getItem("invoice-system.copy-order") === "copy-first"
      ? "copy-first"
      : "original-first";
  });
  // Two-copy download layout: interleave pages (original p1, copy p1, …) or
  // print each copy complete first. Remembered per browser like copyOrder.
  const [interleaveCopies, setInterleaveCopies] = useState(() => {
    if (typeof window === "undefined") return true;
    return window.localStorage.getItem("invoice-system.interleave-copies") !== "0";
  });
  const toggleInterleaveCopies = (value: boolean) => {
    setInterleaveCopies(value);
    window.localStorage.setItem("invoice-system.interleave-copies", value ? "1" : "0");
  };
  // The copies the preview shows, in the order the toolbar controls.
  const previewCopyTypes: CopyType[] =
    copyOrder === "copy-first" ? ["copy", "original"] : ["original", "copy"];
  const handleCopyOrderChange = (value: CopyOrder) => {
    setCopyOrder(value);
    window.localStorage.setItem("invoice-system.copy-order", value);
  };

  // Pre-warm the PDFs the preview offers: the two single copies and the
  // currently selected combined variant (matching copyOrder + interleave).
  // Fire-and-forget; deduped per variant inside pdfWarm.
  useEffect(() => {
    if (!id || exportMode) return;
    const copyTypes: CopyType[] =
      copyOrder === "copy-first" ? ["copy", "original"] : ["original", "copy"];
    warmPdfCache(id, "original");
    warmPdfCache(id, "copy");
    warmPdfVariant(id, { copyTypes, interleave: interleaveCopies ? 1 : 0 });
  }, [id, exportMode, copyOrder, interleaveCopies]);

  useEffect(() => {
    if (!exportMode) return;

    document.documentElement.classList.add("print-export-document");
    document.body.classList.add("print-export-document");
    document.documentElement.dataset.accentMode = "element";

    return () => {
      document.documentElement.classList.remove("print-export-document");
      document.body.classList.remove("print-export-document");
      delete document.documentElement.dataset.accentMode;
    };
  }, [exportMode]);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      if (!id) return;
      setLoading(true);
      setError("");
      try {
        const result = await getPrintDocumentData(id);
        if (cancelled) return;
        setData(result);
      } catch (err: unknown) {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : "ไม่สามารถเปิดหน้าแสดงเอกสารได้";
        setError(message);
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [id]);

  useEffect(() => {
    function updatePreviewScale() {
      const frame = previewFrameRef.current;
      const sheet = previewSheetRef.current;
      if (!frame || !sheet) return;

      if (window.innerWidth >= 768) {
        setPreviewScale(1);
        setPreviewHeight(null);
        setPreviewViewportWidth(null);
        setPreviewMarginLeft(null);
        return;
      }

      const viewportWidth = window.visualViewport?.width ?? window.innerWidth;
      const availableWidth = Math.max(280, viewportWidth - 16);
      const sheetWidth = sheet.scrollWidth;
      const sheetHeight = sheet.scrollHeight;
      if (!sheetWidth || !sheetHeight) return;

      const scale = Math.min(1, availableWidth / sheetWidth);
      const scaledWidth = sheetWidth * scale;
      setPreviewScale(scale);
      setPreviewHeight(sheetHeight * scale);
      setPreviewViewportWidth(availableWidth);
      setPreviewMarginLeft((availableWidth - scaledWidth) / 2);
    }

    requestAnimationFrame(() => updatePreviewScale());

    const observer = new ResizeObserver(() => updatePreviewScale());
    if (previewSheetRef.current) observer.observe(previewSheetRef.current);

    window.addEventListener("resize", updatePreviewScale);
    window.visualViewport?.addEventListener("resize", updatePreviewScale);

    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updatePreviewScale);
      window.visualViewport?.removeEventListener("resize", updatePreviewScale);
    };
  }, [data]);

  // Measure the rendered sheets against A4. The exported PDF clips a page box
  // at 297mm, so a sheet taller than A4 loses its tail in the file while the
  // preview still shows it — the user should hear about that before they
  // download. Measured in layout pixels (offsetHeight), so the mobile preview
  // zoom cannot distort the result.
  useEffect(() => {
    const container = previewSheetRef.current;
    if (!container) return;

    const limitPx = PRINT_SHEET_HEIGHT_PX + 2;
    const measure = () => {
      // The preview shows the original and the copy, so the sheets are counted
      // per copy: the copy's sheets carry `print-copy`. Both copies overflow
      // identically, so the page is reported once.
      const over: number[] = [];
      const pageOf = new Map<HTMLElement, number>();
      const counters = { original: 0, copy: 0 };
      container.querySelectorAll<HTMLElement>(".print-sheet").forEach((sheet) => {
        const isCopy = sheet.classList.contains("print-copy");
        counters[isCopy ? "copy" : "original"] += 1;
        pageOf.set(sheet, counters[isCopy ? "copy" : "original"]);
      });
      container.querySelectorAll<HTMLElement>(".print-sheet").forEach((sheet) => {
        if (sheet.offsetHeight > limitPx) {
          const page = pageOf.get(sheet) ?? 0;
          if (page > 0 && !over.includes(page)) over.push(page);
        }
      });
      over.sort((a, b) => a - b);
      setOverflowPages((previous) =>
        previous.length === over.length && previous.every((page, i) => page === over[i])
          ? previous
          : over,
      );
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [data]);

  async function triggerDownload(blob: Blob, filename: string, signal?: AbortSignal) {
    await saveBlobToDevice(blob, filename, { mimeType: "application/pdf", signal });
  }

  // One naming contract for every output: <doc>_<customer>_<date>[_variant].
  // The shared helper also owns sanitization, so a slash-formatted document
  // number stays readable instead of being rewritten by the browser.
  function pdfNameInput(data: PrintDocumentData, variant: DocumentCopyVariant) {
    return {
      docNumber: data.document.doc_number,
      customerCode: data.customer?.code,
      customerName: data.customer?.name,
      issueDate: data.document.issue_date,
      variant,
    };
  }

  async function getServerPdfBlob(copyTypes: Array<"original" | "copy">, signal?: AbortSignal) {
    if (!id) throw new Error("Missing document id");
    // apiFetchBlob refreshes near-expiry sessions and retries 401s — a raw
    // getSession() fetch sends stale tokens after an idle tab and fails.
    // withPdfRequestSignal adds the shared timeout and combines it with the
    // user's cancel signal; it throws PdfRequestTimeoutError on timeout.
    return withPdfRequestSignal(signal, (requestSignal) =>
      apiFetchBlob(`/api/documents/${encodeURIComponent(id)}/pdf`, {
        method: "POST",
        signal: requestSignal,
        body: JSON.stringify({
          copyTypes,
          interleave: interleaveCopies ? 1 : 0,
          layoutVersion: PRINT_LAYOUT_VERSION,
        }),
      }),
    );
  }

  /**
   * Print the document without downloading a file.
   *
   * The paper output is the server-rendered PDF, opened in a tab and printed
   * from the browser's PDF viewer. It renders both copies in the toolbar's
   * order and paging — the same document the preview shows — so the paper
   * equals the combined file on every platform.
   *
   * The tab must be opened inside the click handler — the render can take
   * seconds, and a window.open() after an await loses the user gesture that
   * popup blockers require. The tab shows a placeholder until the PDF is
   * ready, then navigates to it.
   */
  async function handlePrint() {
    const doc = data;
    if (!doc || savingPdf) return;

    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      toast.error("เบราว์เซอร์บล็อกหน้าต่างพิมพ์ — กรุณาอนุญาต pop-up สำหรับเว็บไซต์นี้");
      return;
    }

    printWindow.document.write(
      `<!doctype html><html lang="th"><head><meta charset="utf-8"><title>${documentPdfFilename(pdfNameInput(doc, "both"))}</title></head>` +
        `<body style="font-family:sans-serif;padding:24px;color:#444">กำลังเตรียมเอกสารสำหรับพิมพ์…</body></html>`,
    );
    printWindow.document.close();

    const controller = new AbortController();
    abortRef.current = controller;
    setSavingMode("print");
    setPdfError("");
    setLastFailedMode(null);
    setDownloadProgress({ current: 0, total: 1 });

    try {
      const blob = await getServerPdfBlob(previewCopyTypes, controller.signal);
      const url = URL.createObjectURL(blob);

      // Guard the load handler: the placeholder document fires its own load
      // event, and printing that would print an empty page.
      let pdfReady = false;
      printWindow.onload = () => {
        if (!pdfReady) return;
        window.setTimeout(() => {
          try {
            printWindow.focus();
            printWindow.print();
          } catch (error) {
            console.warn("Automatic print was refused by the browser:", error);
          }
        }, 300);
      };
      pdfReady = true;
      printWindow.location.href = url;
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      toast.success("เปิดหน้าต่างพิมพ์แล้ว");
    } catch (err) {
      if (isAbortError(err) && controller.signal.aborted) {
        printWindow.close();
      } else {
        console.error("Failed to open the print window:", err);
        printWindow.close();
        setPdfError(pdfRequestErrorMessage(err));
        setLastFailedMode("print");
        toast.error("พิมพ์ไม่สำเร็จ");
      }
    } finally {
      abortRef.current = null;
      setSavingMode(null);
      setDownloadProgress(null);
    }
  }

  function cancelDownload() {
    abortRef.current?.abort();
  }

  function retryLastDownload() {
    if (lastFailedMode === "single") void handleSavePdf(lastFailedCopyType);
    else if (lastFailedMode === "combined") void handleSaveBothPdf();
    else if (lastFailedMode === "separate") void handleSaveBothSeparatePdf();
    else if (lastFailedMode === "print") void handlePrint();
  }

  // Shared download runner: visible status, cancel, and honest success/error.
  async function runDownload(
    mode: SaveMode,
    total: number,
    task: (ctx: { signal: AbortSignal; bump: () => void }) => Promise<void>,
  ) {
    if (savingPdf) return;
    const controller = new AbortController();
    abortRef.current = controller;
    let current = 0;
    const bump = () => {
      current += 1;
      setDownloadProgress({ current, total });
    };
    setSavingMode(mode);
    setPdfError("");
    setLastFailedMode(null);
    setDownloadProgress({ current: 0, total });
    try {
      await task({ signal: controller.signal, bump });
      toast.success("ดาวน์โหลดแล้ว");
    } catch (err) {
      if (isAbortError(err) && controller.signal.aborted) {
        // User canceled — not an error.
      } else {
        console.error("Failed to save PDF:", err);
        setPdfError(pdfRequestErrorMessage(err));
        setLastFailedMode(mode);
        toast.error("บันทึก PDF ไม่สำเร็จ");
      }
    } finally {
      abortRef.current = null;
      setSavingMode(null);
      setDownloadProgress(null);
    }
  }

  // One copy: the original or the copy. Both are separate cached server
  // variants, so a repeat download is a cache hit.
  async function handleSavePdf(copyType: CopyType) {
    const doc = data;
    if (!doc || savingPdf) return;
    setLastFailedCopyType(copyType);
    const variant: DocumentCopyVariant = copyType === "copy" ? "copy" : "original";
    await runDownload("single", 1, async ({ signal }) => {
      const blob = await getServerPdfBlob([copyType], signal);
      await triggerDownload(blob, documentPdfFilename(pdfNameInput(doc, variant)), signal);
    });
  }

  async function handleSaveBothPdf() {
    const doc = data;
    if (!doc || savingPdf) return;
    const copyTypes: Array<"original" | "copy"> = copyOrder === "copy-first"
      ? ["copy", "original"]
      : ["original", "copy"];
    await runDownload("combined", 1, async ({ signal }) => {
      const blob = await getServerPdfBlob(copyTypes, signal);
      await triggerDownload(blob, documentPdfFilename(pdfNameInput(doc, "both")), signal);
    });
  }

  // Two separate PDF files (ต้นฉบับ + สำเนา) packaged as one ZIP. Each copy is
  // its own cached server variant, so repeats are cache hits.
  async function handleSaveBothSeparatePdf() {
    const doc = data;
    if (!doc || savingPdf) return;
    await runDownload("separate", 2, async ({ signal, bump }) => {
      const pair = new AbortController();
      const onAbort = () => pair.abort();
      if (signal.aborted) pair.abort();
      else signal.addEventListener("abort", onAbort, { once: true });
      const fetchCopy = (copyType: CopyType) =>
        getServerPdfBlob([copyType], pair.signal).then(
          (blob) => {
            bump();
            return blob;
          },
          (error) => {
            // Abort the sibling request so a failure doesn't leave it running.
            pair.abort();
            throw error;
          },
        );
      let originalBlob: Blob;
      let copyBlob: Blob;
      try {
        const settled = await Promise.allSettled([
          fetchCopy("original"),
          fetchCopy("copy"),
        ]);
        const errors = settled
          .filter((r): r is PromiseRejectedResult => r.status === "rejected")
          .map((r) => r.reason);
        if (errors.length > 0) {
          // Prefer the specific failure (timeout/HTTP error) over the sibling's
          // AbortError caused by pair.abort().
          throw errors.find((error) => !isAbortError(error)) ?? errors[0];
        }
        originalBlob = (settled[0] as PromiseFulfilledResult<Blob>).value;
        copyBlob = (settled[1] as PromiseFulfilledResult<Blob>).value;
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
      const entries = copyOrder === "copy-first"
        ? [
            { path: documentPdfFilename(pdfNameInput(doc, "copy")), blob: copyBlob },
            { path: documentPdfFilename(pdfNameInput(doc, "original")), blob: originalBlob },
          ]
        : [
            { path: documentPdfFilename(pdfNameInput(doc, "original")), blob: originalBlob },
            { path: documentPdfFilename(pdfNameInput(doc, "copy")), blob: copyBlob },
          ];
      const zip = await buildZipBlob(
        entries.map((entry) => ({ path: safeZipSegment(entry.path), blob: entry.blob })),
      );
      await triggerDownload(zip, documentZipFilename(pdfNameInput(doc, "both")), signal);
    });
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-page-bg">
        <Spinner />
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="min-h-screen bg-page-bg px-6 py-10">
        <div className="mx-auto max-w-3xl rounded-card border border-line bg-paper p-8">
          <h1 className="text-subtitle font-semibold text-ink-900">ไม่สามารถแสดงเอกสารได้</h1>
          <p className="mt-3 text-body text-ink-600">
            {error || "ไม่สามารถเตรียมเอกสารสำหรับการพิมพ์ได้"}
          </p>
          <div className="mt-6">
            <Button variant="secondary" onClick={() => navigate(-1)}>
              กลับ
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (exportMode) {
    return (
      <PrintExportDocument
        data={data}
        copyTypes={exportCopyTypes}
        interleave={searchParams.get("interleave") !== "0"}
        blankForm={blankForm}
        dnAppendix={dnAppendix}
      />
    );
  }

  const showDnAppendixOption = dnAppendixFeatureEnabled && data.invoiceDeliveryNotes.length > 0;
  const hasDocumentOptions = showDnAppendixOption;
  const headerDescription = blankForm
    ? `${data.document.doc_number || "เอกสาร"} · ฟอร์มเปล่า — ให้พนักงานกรอกจำนวนและราคาด้วยมือ`
    : data.document.doc_number || "เอกสาร";

return (
    <div className="print-preview-shell min-h-screen bg-page-bg px-2 py-3 sm:px-4 sm:py-6">
      <div
        className="print-toolbar mx-auto mb-3 w-full max-w-[230mm] sm:mb-4"
        style={previewViewportWidth ? { maxWidth: `${previewViewportWidth}px` } : undefined}
      >
        <SectionCard
          title="ดาวน์โหลดเอกสาร"
          description={headerDescription}
          titleRight={
            <div className="flex flex-wrap items-center justify-end gap-2">
              <StatusBadge docType={data.document.doc_type} vatRegistered={data.document.vat_registered === true} />
              <StatusBadge status={data.document.status} />
              {blankForm ? <StatusBadge tone="amber" label="ฟอร์มเปล่า" /> : null}
            </div>
          }
        >
          {hasDocumentOptions ? (
            <div className="flex flex-col gap-2 border-b border-line pb-3 sm:flex-row sm:items-center sm:gap-4">
              <span className="shrink-0 text-label font-medium text-ink-400 sm:w-[180px]">เนื้อหาเอกสาร</span>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                {showDnAppendixOption ? (
                  <InlineControl label="แนบภาคผนวกการส่งของ">
                    <Switch checked={dnAppendix} onChange={setDnAppendix} />
                  </InlineControl>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className={`flex flex-col gap-3 ${hasDocumentOptions ? "pt-3" : ""}`}>
            {overflowPages.length > 0 ? (
              <div
                role="status"
                className="flex items-start gap-2 rounded-control border border-warning-border bg-warning-soft px-3 py-2.5"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-text" />
                <p className="text-label leading-5 text-warning-text">
                  หน้า {overflowPages.join(", ")} เกินขนาดกระดาษ A4 (ต้นฉบับและสำเนา) — ส่วนที่เกินจะถูกตัดในไฟล์ PDF
                  ลองลดขนาดตัวอักษรของเอกสาร หรือแบ่งรายการออกเป็นหลายหน้า
                </p>
              </div>
            ) : null}
            {/* The three ways to get the document: both copies in one file,
                one copy, or two files. The group label on the left says which
                is which — the copy type is named in exactly one place. */}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <div className="shrink-0 sm:w-[180px]">
                <p className="text-label font-medium text-ink-800">ทั้งสองฉบับ</p>
                <p className="text-label text-ink-500">ตามที่แสดงในหน้านี้</p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-2 sm:shrink-0">
                <Button
                  onClick={handlePrint}
                  loading={savingMode === "print"}
                  disabled={savingPdf}
                  variant="secondary"
                  size="sm"
                  className="w-full sm:w-[120px]"
                >
                  พิมพ์
                </Button>
                <Button
                  onClick={handleSaveBothPdf}
                  loading={savingMode === "combined"}
                  disabled={savingPdf}
                  size="sm"
                  className="w-full sm:w-[160px]"
                >
                  2 ฉบับ รวมไฟล์เดียว
                </Button>
              </div>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <div className="shrink-0 sm:w-[180px]">
                <p className="text-label font-medium text-ink-800">ฉบับเดียว</p>
                <p className="text-label text-ink-500">ต้นฉบับ หรือ สำเนา ฉบับใดฉบับหนึ่ง</p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-1.5 sm:shrink-0">
                <Button
                  onClick={() => handleSavePdf("original")}
                  loading={savingMode === "single"}
                  disabled={savingPdf}
                  variant="secondary"
                  size="sm"
                  className="w-full sm:w-[80px]"
                >
                  ต้นฉบับ
                </Button>
                <Button
                  onClick={() => handleSavePdf("copy")}
                  loading={savingMode === "single"}
                  disabled={savingPdf}
                  variant="secondary"
                  size="sm"
                  className="w-full sm:w-[80px]"
                >
                  สำเนา
                </Button>
              </div>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <div className="shrink-0 sm:w-[180px]">
                <p className="text-label font-medium text-ink-800">สองไฟล์</p>
                <p className="text-label text-ink-500">ต้นฉบับ และ สำเนา แยกกัน</p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4 sm:shrink-0">
                <Button
                  onClick={handleSaveBothSeparatePdf}
                  loading={savingMode === "separate"}
                  disabled={savingPdf}
                  variant="secondary"
                  size="sm"
                  className="w-full sm:w-[160px]"
                >
                  2 ฉบับ แยกไฟล์
                </Button>
                <span className="text-label text-ink-300">ZIP · 2 ไฟล์</span>
              </div>
            </div>

            {/* How the two copies are arranged — it shapes the preview and the
                combined file, so it sits apart from the outputs. */}
            <div className="flex flex-col gap-3 border-t border-line pt-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
              <div className="shrink-0 sm:w-[180px]">
                <p className="text-label font-medium text-ink-800">จัดการฉบับ</p>
                <p className="text-label text-ink-500">ลำดับและการเรียงหน้าของสองฉบับ</p>
              </div>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                <InlineControl label="ลำดับ">
                  <Segmented
                    value={copyOrder}
                    onChange={handleCopyOrderChange}
                    options={[
                      { value: "original-first", label: "ต้นฉบับ → สำเนา" },
                      { value: "copy-first", label: "สำเนา → ต้นฉบับ" },
                    ]}
                  />
                </InlineControl>
                <InlineControl label="การเรียงหน้า">
                  <Segmented
                    value={interleaveCopies ? "interleave" : "grouped"}
                    onChange={(value) => toggleInterleaveCopies(value === "interleave")}
                    options={[
                      { value: "interleave", label: "สลับทีละหน้า", title: "ต้นฉบับและสำเนาสลับกันทีละหน้า" },
                      { value: "grouped", label: "แยกชุดละฉบับ", title: "พิมพ์ให้จบทีละชุดตามลำดับที่เลือก" },
                    ]}
                  />
                </InlineControl>
              </div>
            </div>

            {savingPdf ? (
              <div
                role="status"
                aria-live="polite"
                className="flex flex-col gap-2 rounded-control border border-line bg-paper-field px-3 py-2.5"
              >
                <div className="flex items-center gap-2">
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" />
                  <span className="text-label font-medium text-ink-900">
                    {downloadProgress && downloadProgress.total > 1
                      ? `กำลังสร้างไฟล์ ${downloadProgress.current}/${downloadProgress.total}`
                      : "กำลังสร้างไฟล์ PDF…"}
                  </span>
                  <button
                    type="button"
                    onClick={cancelDownload}
                    className="ml-auto text-label font-medium text-ink-500 hover:text-ink-700"
                  >
                    ยกเลิก
                  </button>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-ink-100">
                  {downloadProgress && downloadProgress.total > 1 ? (
                    <div
                      className="h-full rounded-full bg-primary transition-all duration-300"
                      style={{ width: `${Math.round((downloadProgress.current / downloadProgress.total) * 100)}%` }}
                    />
                  ) : (
                    <div className="h-full w-1/3 animate-progress-indeterminate rounded-full bg-primary" />
                  )}
                </div>
                {showSlowHint ? (
                  <p className="text-label text-ink-400">ครั้งแรกอาจใช้เวลาสักครู่ ครั้งต่อไปจะเร็วขึ้น</p>
                ) : null}
              </div>
            ) : null}

            {pdfError ? (
              <div className="flex items-center gap-2 text-label text-danger-text">
                <span>{pdfError}</span>
                {lastFailedMode ? (
                  <button
                    type="button"
                    onClick={retryLastDownload}
                    className="font-medium underline underline-offset-2 hover:text-danger-strong"
                  >
                    ลองใหม่
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        </SectionCard>
      </div>

      <div
        className="mx-auto w-full max-w-[230mm]"
        style={previewViewportWidth ? { maxWidth: `${previewViewportWidth}px` } : undefined}
      >
        {renderError ? (
          <div className="rounded-control border border-line bg-paper-field px-4 py-5">
            <p className="text-body font-semibold text-ink-900">แสดงเอกสารไม่ได้</p>
            <p className="mt-1 text-label leading-5 text-ink-600">{renderError}</p>
            <p className="mt-3 text-label text-ink-400">
              หากยังพิมพ์ไม่ได้ ให้ลองบันทึกเป็น PDF — เซิร์ฟเวอร์เรนเดอร์เอกสารคนละช่องทาง
            </p>
          </div>
        ) : (
          <div
            ref={previewFrameRef}
            className="print-preview-frame"
            style={previewHeight ? { height: `${previewHeight}px` } : undefined}
          >
            <div
              ref={previewSheetRef}
              className="print-preview-scale"
              style={{
                transform: `scale(${previewScale})`,
                ...(previewMarginLeft != null ? { marginLeft: `${previewMarginLeft}px` } : {}),
              }}
            >
              <PrintErrorBoundary onError={(err) => setRenderError(err?.message || String(err))}>
                {(() => {
                    const batches = getPrintBatches(data, blankForm);
                    // The preview is the whole document: the original and the
                    // copy, in the order and paging the toolbar controls — the
                    // same plan the combined PDF and "พิมพ์" use, so what you
                    // see is what you get. The page numbers stay per copy.
                    const plan = interleaveCopies
                      ? batches.flatMap((_, i) => previewCopyTypes.map((type) => ({ type, index: i })))
                      : previewCopyTypes.flatMap((type) => batches.map((_, i) => ({ type, index: i })));
                    return plan.map(({ type, index }) => {
                      const { kind, batch } = batches[index];
                      const props = {
                        data,
                        copyType: type,
                        pageMode: batch.mode,
                        pageIndex: index + 1,
                        totalPages: batches.length,
                        batchLineItems: kind === "line_items" ? batch.items : undefined,
                        batchBillingNoteInvoices: kind === "billing_invoices" ? batch.items : undefined,
                        batchReceiptInvoices: kind === "receipt_invoices" ? batch.items : undefined,
                        batchStartIndex: kind === "line_items" ? batch.startIndex : undefined,
                        summaryStartIndex: batch.startIndex,
                        blankForm,
                      };
                      return data.template === "classic_v2" ? (
                        <PrintDocumentClassicV2
                          key={`${type}-p${index}`}
                          {...props}
                        />
                      ) : (
                        <PrintDocument key={`${type}-p${index}`} {...props} />
                      );
                    });
                  })()
                }
              </PrintErrorBoundary>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
