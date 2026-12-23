import { printTitle } from "../../lib/docLabels";
import type { PrintDocumentData } from "../../lib/print";

export function PrintContinuationHeader({
  data,
  pageIndex,
  totalPages,
  showPageNumber = true,
}: {
  data: PrintDocumentData;
  pageIndex: number;
  totalPages: number;
  /** Classic V2 prints the page number in the absolute per-sheet footer instead. */
  showPageNumber?: boolean;
}) {
  const { clientProfile, document, customer } = data;
  const label = printTitle(document);
  const isClassicV2 = data.template === "classic_v2";
  // Classic V2 declares its own --classic-fs-* slots (company / title / info /
  // en) on the sheet; Modern keeps the --modern-fs-* slots. Sizing through the
  // matching slot family keeps global, per-type and per-section scales working
  // on the continuation strip instead of falling back to inherited 12px.
  const vars = isClassicV2
    ? {
        company: "var(--classic-fs-company, 1)",
        title: "var(--classic-fs-title, 1)",
        info: "var(--classic-fs-info, 1)",
        en: "var(--classic-fs-en, 1)",
      }
    : {
        company: "var(--modern-fs-header-company, 1)",
        title: "var(--modern-fs-header-title, 1)",
        info: "var(--modern-fs-header-info, 1)",
        en: "var(--modern-fs-header-info, 1)",
      };

  return (
    <header
      className={`print-continuation-header flex items-center justify-between border-b-[0.5px] border-[#D3DAE6] pb-1.5${isClassicV2 ? " print-continuation-header--classic-v2" : ""}`}
    >
      <div className="flex items-center gap-3 min-w-0">
        <div>
          <div
            className="print-continuation-company font-semibold text-[#243043] leading-tight"
            style={{ fontSize: `calc(11px * ${vars.company})` }}
          >
            {clientProfile.company_name_th}
          </div>
          <div
            className="print-continuation-title text-[#1F2937]"
            style={{ fontSize: `calc(7.5px * ${vars.title})` }}
          >
            {label.thai}{" │ "}
            {document.doc_number || "-"}
          </div>
        </div>
        <div
          className="print-continuation-info text-[#1F2937] leading-tight min-w-0 truncate border-l-[0.5px] border-[#D3DAE6] pl-3"
          style={{ fontSize: `calc(8px * ${vars.info})` }}
        >
          <span className="print-continuation-billto text-[#475467] print-en-label">
            BILL TO{" "}
          </span>
          {customer.name}
        </div>
      </div>
      {showPageNumber ? (
        <div
          className="flex items-center gap-3 shrink-0 text-[#1F2937]"
          style={{ fontSize: `calc(8px * ${vars.info})` }}
        >
          <div className="text-[#475467]">
            <span
              className="print-continuation-page font-semibold text-[#378ADD]"
              style={{ fontSize: `calc(9px * ${vars.info})` }}
            >
              หน้า {pageIndex}
            </span>
            {" / "}{totalPages}
          </div>
        </div>
      ) : null}
    </header>
  );
}
