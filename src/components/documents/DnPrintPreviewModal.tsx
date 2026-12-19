import { Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Modal } from "../ui/Modal";
import { Spinner } from "../ui/Spinner";
import { PrintErrorBoundary } from "../print/PrintErrorBoundary";
import type { PrintDocumentData } from "../../lib/print";
import { getPrintBatches } from "../../lib/printBatches";
import { DN_PRINT_PREVIEW_CAPTION } from "../../lib/dnPrintPreview";
import { PRINT_SHEET_HEIGHT_PX } from "../../constants";

// The real print templates are heavy (Classic V2 is ~100KB of JSX/CSS rules);
// lazy-load only the template the workspace uses, and only when the preview
// opens, so the DN forms stay fast until the officer asks for a preview.
const LazyPrintDocument = lazy(() =>
  import("../print/PrintDocument").then((module) => ({
    default: module.PrintDocument,
  })),
);
const LazyPrintDocumentClassicV2 = lazy(() =>
  import("../print/PrintDocumentClassicV2").then((module) => ({
    default: module.PrintDocumentClassicV2,
  })),
);

// Each page gets a 1px wrapper border; the stack is 2px wider than the A4
// sheet so the border never eats into the fixed 210mm print geometry.
const STACK_WIDTH = "calc(210mm + 2px)";

export interface DnPrintPreviewModalProps {
  open: boolean;
  onClose: () => void;
  data: PrintDocumentData;
}

/**
 * On-demand draft print preview for delivery-note step 4. Renders the exact
 * print components and pagination plan used by `/documents/:id/print` from
 * live (unsaved) form data, scaled to fit the dialog.
 */
export function DnPrintPreviewModal({ open, onClose, data }: DnPrintPreviewModalProps) {
  const blankForm = data.document.is_blank_form === true;
  const batches = useMemo(() => getPrintBatches(data, blankForm), [data, blankForm]);
  const [renderError, setRenderError] = useState("");
  const [overflowPages, setOverflowPages] = useState<number[]>([]);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const stackRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState(1);
  const [scaledWidth, setScaledWidth] = useState<number | null>(null);
  const [scaledHeight, setScaledHeight] = useState<number | null>(null);

  // Scale the fixed A4 stack to the available dialog width; keep the wrapper
  // sized to the scaled document so the scroll container knows its real height.
  useLayoutEffect(() => {
    const frame = frameRef.current;
    const stack = stackRef.current;
    if (!open || !frame || !stack) return;

    const update = () => {
      const computed = getComputedStyle(frame);
      const paddingX =
        (parseFloat(computed.paddingLeft) || 0) + (parseFloat(computed.paddingRight) || 0);
      const availableWidth = Math.max(0, frame.clientWidth - paddingX);
      const stackWidth = stack.offsetWidth;
      const stackHeight = stack.offsetHeight;
      if (!stackWidth || !stackHeight) return;
      const nextScale = Math.min(1, availableWidth / stackWidth);
      setScale(nextScale);
      setScaledWidth(stackWidth * nextScale);
      setScaledHeight(stackHeight * nextScale);
    };

    update();
    const resizeObserver = new ResizeObserver(update);
    resizeObserver.observe(frame);
    resizeObserver.observe(stack);
    window.addEventListener("resize", update);
    window.document.fonts?.ready?.then(update).catch(() => undefined);
    return () => {
      resizeObserver.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [open, batches, renderError]);

  // Warn about any sheet taller than A4 (the exported PDF clips it), matching
  // the `/documents/:id/print` preview contract.
  useEffect(() => {
    const stack = stackRef.current;
    if (!open || !stack || renderError) {
      setOverflowPages((previous) => (previous.length === 0 ? previous : []));
      return;
    }

    const measure = () => {
      const over: number[] = [];
      stack.querySelectorAll<HTMLElement>(".print-sheet").forEach((sheet, index) => {
        if (sheet.offsetHeight > PRINT_SHEET_HEIGHT_PX + 2) over.push(index + 1);
      });
      setOverflowPages((previous) =>
        previous.length === over.length && previous.every((page, index) => page === over[index])
          ? previous
          : over,
      );
    };

    measure();
    const resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(stack);
    // The lazy template mounts after this effect; watch for its sheets too.
    const mutationObserver = new MutationObserver(measure);
    mutationObserver.observe(stack, { childList: true, subtree: true });
    window.document.fonts?.ready?.then(measure).catch(() => undefined);
    return () => {
      resizeObserver.disconnect();
      mutationObserver.disconnect();
    };
  }, [open, batches, renderError]);

  const template = data.template;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="ตัวอย่างใบส่งของ"
      size="full"
      className="flex !h-[100dvh] !max-h-[100dvh] !w-full !max-w-none flex-col !overflow-hidden !rounded-none !p-3 md:!h-[90vh] md:!max-h-[90vh] md:!max-w-6xl md:!rounded-card md:!p-5"
    >
      <p className="shrink-0 text-label leading-5 text-ink-500">{DN_PRINT_PREVIEW_CAPTION}</p>

      {overflowPages.length > 0 ? (
        <div
          role="status"
          className="mt-3 flex shrink-0 items-start gap-2 rounded-control border border-warning-border bg-warning-soft px-3 py-2.5"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-text" />
          <p className="text-label leading-5 text-warning-text">
            หน้า {overflowPages.join(", ")} เกินขนาดกระดาษ A4 — ส่วนที่เกินจะถูกตัดในไฟล์ PDF
            ลองลดขนาดตัวอักษรของเอกสาร หรือแบ่งรายการออกเป็นหลายหน้า
          </p>
        </div>
      ) : null}

      {renderError ? (
        <div className="mt-3 min-h-0 flex-1 rounded-control border border-line bg-paper-field px-4 py-5">
          <p className="text-body font-semibold text-ink-900">แสดงตัวอย่างเอกสารไม่ได้</p>
          <p className="mt-1 break-words text-label leading-5 text-ink-600">{renderError}</p>
          <p className="mt-3 text-label text-ink-400">
            ปิดหน้าต่างนี้แล้วตรวจสอบข้อมูลอีกครั้ง หรือบันทึกเอกสารเพื่อตรวจสอบผลลัพธ์จริง
          </p>
        </div>
      ) : (
        <div
          ref={frameRef}
          role="region"
          aria-label="ตัวอย่างเอกสารใบส่งของ"
          className="mt-3 min-h-0 flex-1 overflow-y-auto overflow-x-hidden rounded-control border border-line bg-paper-field p-3 md:p-4"
        >
          <div
            className="mx-auto"
            style={{
              width: scaledWidth != null ? `${scaledWidth}px` : STACK_WIDTH,
              height: scaledHeight != null ? `${scaledHeight}px` : undefined,
            }}
          >
            <div
              ref={stackRef}
              className="flex flex-col gap-3"
              style={{
                width: STACK_WIDTH,
                transform: `scale(${scale})`,
                transformOrigin: "top left",
              }}
            >
              <Suspense
                fallback={
                  <div
                    className="flex items-center justify-center bg-white"
                    style={{ width: "210mm", height: "297mm" }}
                  >
                    <Spinner />
                  </div>
                }
              >
                <PrintErrorBoundary
                  onError={(error) =>
                    setRenderError(error?.message || String(error) || "แสดงตัวอย่างเอกสารไม่ได้")
                  }
                >
                  {batches.map((printBatch, index) => {
                    const { kind, batch } = printBatch;
                    const props = {
                      data,
                      copyType: "original" as const,
                      pageMode: batch.mode,
                      pageIndex: index + 1,
                      totalPages: batches.length,
                      batchLineItems: kind === "line_items" ? batch.items : undefined,
                      batchBillingNoteInvoices:
                        kind === "billing_invoices" ? batch.items : undefined,
                      batchReceiptInvoices:
                        kind === "receipt_invoices" ? batch.items : undefined,
                      batchStartIndex: kind === "line_items" ? batch.startIndex : undefined,
                      summaryStartIndex: batch.startIndex,
                      blankForm,
                    };
                    return (
                      <div
                        key={`dn-preview-page-${index}`}
                        data-dn-preview-page={index + 1}
                        className="overflow-hidden rounded-control border border-line bg-white"
                      >
                        {template === "classic_v2" ? (
                          <LazyPrintDocumentClassicV2 {...props} />
                        ) : (
                          <LazyPrintDocument {...props} />
                        )}
                      </div>
                    );
                  })}
                </PrintErrorBoundary>
              </Suspense>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
