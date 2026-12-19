import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { StatusPill } from "../ui/StatusPill";
import { PrintErrorBoundary } from "../print/PrintErrorBoundary";
import { PrintDocumentSheet } from "../print/PrintDocumentSheet";
import type { PrintDocumentData } from "../../lib/print";
import {
  buildPrintSheetPlan,
  findOverflowPrintPages,
  fitPrintScale,
} from "../../lib/printSheets";
import {
  DN_PRINT_PREVIEW_CAPTION,
  DN_PRINT_PREVIEW_DRAFT_BADGE,
  DN_PRINT_PREVIEW_HINT,
  DN_PRINT_PREVIEW_TITLE,
} from "../../lib/dnPreviewData";

// The stack is 2px wider than the A4 sheet so each page wrapper's 1px border
// never eats into the fixed 210mm sheet geometry.
const STACK_WIDTH = "calc(210mm + 2px)";

export interface DnPrintPreviewInlineProps {
  data: PrintDocumentData;
}

/**
 * Live, inline draft print preview for delivery-note step 4. Uses the shared
 * print page plan + `PrintDocumentSheet` (the exact components and props the
 * `/documents/:id/print` page renders) from live, unsaved form data.
 *
 * This module is lazy-loaded by the two DN forms when step 4 becomes active,
 * so the heavy print templates stay out of the form bundle until then.
 */
export function DnPrintPreviewInline({ data }: DnPrintPreviewInlineProps) {
  const titleId = useId();
  const plan = useMemo(
    () => buildPrintSheetPlan(data, { copyTypes: ["original"], interleave: true }),
    [data],
  );
  const [renderError, setRenderError] = useState("");
  const [overflowPages, setOverflowPages] = useState<number[]>([]);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const stackRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState(1);
  const [scaledWidth, setScaledWidth] = useState<number | null>(null);
  const [scaledHeight, setScaledHeight] = useState<number | null>(null);

  // Live form state can change while the preview is mounted: clear a previous
  // render failure so the boundary can retry with the new data.
  useEffect(() => {
    setRenderError("");
  }, [data]);

  // Scale the fixed A4 stack to fit the available frame width; keep the
  // wrapper sized to the scaled document so the scroll container knows its
  // real height.
  useLayoutEffect(() => {
    const frame = frameRef.current;
    const stack = stackRef.current;
    if (!frame || !stack) return;

    const update = () => {
      const computed = getComputedStyle(frame);
      const paddingX =
        (parseFloat(computed.paddingLeft) || 0) +
        (parseFloat(computed.paddingRight) || 0);
      const availableWidth = Math.max(0, frame.clientWidth - paddingX);
      const stackWidth = stack.offsetWidth;
      const stackHeight = stack.offsetHeight;
      if (!stackWidth || !stackHeight) return;
      const fit = fitPrintScale(availableWidth, stackWidth, stackHeight);
      setScale((previous) => (Math.abs(previous - fit.scale) < 0.0001 ? previous : fit.scale));
      setScaledWidth((previous) =>
        previous != null && Math.abs(previous - fit.width) < 0.5 ? previous : fit.width,
      );
      setScaledHeight((previous) =>
        previous != null && fit.height != null && Math.abs(previous - fit.height) < 0.5
          ? previous
          : fit.height,
      );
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
  }, [plan, renderError]);

  // Warn about any sheet taller than A4 (the exported PDF clips it), matching
  // the `/documents/:id/print` preview contract.
  useEffect(() => {
    const stack = stackRef.current;
    if (!stack || renderError) {
      setOverflowPages((previous) => (previous.length === 0 ? previous : []));
      return;
    }

    const measure = () => {
      const over = findOverflowPrintPages(stack);
      setOverflowPages((previous) =>
        previous.length === over.length &&
        previous.every((page, index) => page === over[index])
          ? previous
          : over,
      );
    };

    measure();
    const resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(stack);
    // Template pages can remount rows while fonts/images settle or Classic V2
    // measures its filler rows; watch for those structural changes too.
    const mutationObserver = new MutationObserver(measure);
    mutationObserver.observe(stack, { childList: true, subtree: true });
    window.document.fonts?.ready?.then(measure).catch(() => undefined);
    return () => {
      resizeObserver.disconnect();
      mutationObserver.disconnect();
    };
  }, [plan, renderError]);

  return (
    <section
      aria-labelledby={titleId}
      className="rounded-card border-[0.5px] border-card-border bg-white p-3 md:p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={titleId} className="text-title font-semibold text-ink-900">
          {DN_PRINT_PREVIEW_TITLE}
        </h3>
        <StatusPill label={DN_PRINT_PREVIEW_DRAFT_BADGE} tone="draft" />
      </div>
      <p className="mt-1 text-label leading-5 text-ink-500">{DN_PRINT_PREVIEW_CAPTION}</p>

      {overflowPages.length > 0 ? (
        <div
          role="status"
          className="mt-3 flex items-start gap-2 rounded-control border border-warning-border bg-warning-soft px-3 py-2.5"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-text" />
          <p className="text-label leading-5 text-warning-text">
            หน้า {overflowPages.join(", ")} เกินขนาดกระดาษ A4 — ส่วนที่เกินจะถูกตัดในไฟล์ PDF
            ลองลดขนาดตัวอักษรของเอกสาร หรือแบ่งรายการออกเป็นหลายหน้า
          </p>
        </div>
      ) : null}

      {renderError ? (
        <div className="mt-3 rounded-control border border-line bg-paper-field px-4 py-5">
          <p className="text-body font-semibold text-ink-900">แสดงตัวอย่างเอกสารไม่ได้</p>
          <p className="mt-1 break-words text-label leading-5 text-ink-600">{renderError}</p>
          <p className="mt-3 text-label text-ink-400">
            ตรวจสอบข้อมูลอีกครั้ง แล้วแก้ไขที่ขั้นตอน 1–3 ด้านบน
            หรือบันทึกเอกสารเพื่อตรวจสอบผลลัพธ์จริง
          </p>
        </div>
      ) : (
        <div
          ref={frameRef}
          role="region"
          aria-label="ตัวอย่างเอกสารใบส่งของ"
          className="mt-3 max-h-[60vh] overflow-y-auto overflow-x-hidden rounded-control border border-line bg-ink-50 p-3 md:max-h-[68vh] md:p-4"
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
              <PrintErrorBoundary
                resetKey={data}
                onError={(error) =>
                  setRenderError(error?.message || String(error) || "แสดงตัวอย่างเอกสารไม่ได้")
                }
              >
                {plan.map((entry) => (
                  <div
                    key={entry.key}
                    data-dn-preview-page={entry.pageIndex}
                    className="overflow-hidden rounded-control border border-line bg-white"
                  >
                    <PrintDocumentSheet data={data} entry={entry} />
                  </div>
                ))}
              </PrintErrorBoundary>
            </div>
          </div>
        </div>
      )}

      <p className="mt-2 text-label leading-5 text-ink-500">{DN_PRINT_PREVIEW_HINT}</p>
    </section>
  );
}
