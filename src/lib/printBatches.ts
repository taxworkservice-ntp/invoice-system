import type { PrintDocumentData } from "./print";
import { applyAppendixToData, isDnMarkerLine } from "./print";
import {
  buildDnBlocks,
  buildDnSectionPlan,
  buildDnSoHeaderPlan,
  dnHeaderLabel,
  filterDnRenderLines,
  getDnSoHeaderText,
  planDnRows,
} from "./dnGroups";
import {
  CLASSIC_V2_TYPE_GLOBAL_KEY,
  DOCUMENT_FONT_SCALE_DEFAULT,
  CLASSIC_V2_META_ROW_RESERVE_MM,
  CLASSIC_V2_HIDE_EN_META_ROW_MM,
  CLASSIC_V2_HIDE_EN_THEAD_MM,
  CLASSIC_V2_HIDE_EN_SIG_MM,
  CLASSIC_V2_COMPACT_SIG_MM,
  CLASSIC_V2_COMPACT_DN_BONUS_MM,
  CLASSIC_V2_SIG_STRIP_MM,
  getClassicV2FontScaleMult,
  getClassicV2EffectiveFontScaleMult,
  getClassicV2EffectiveSectionScaleMult,
} from "../constants";
import {
  CLASSIC_V2_CONTENT_BOX_MM,
  CLASSIC_V2_FIXED_SAFETY_MM,
  classicV2DnReferenceFitsLastPage,
  estimateClassicV2DnReferenceTableHeight,
  getClassicV2PageHeaderMm,
  normalizeClassicV2FontScales,
  resolveClassicV2FixedProfile,
} from "./classicV2Geometry";
import { paginateRows, type GenericPageBatch } from "./pagination";
import type { ClassicV2FontScales } from "./pagination";
import { resolveYearEra } from "./yearEra";
import {
  estimateClassicV2FullRowHeight,
  estimateClassicV2TermsExtraReserveMm,
  estimateDnReferenceRowHeightMm,
  estimateDnReferenceTableOverheadMm,
  estimateLineItemHeight,
  estimateSummaryRowHeight,
} from "./printRowHeight";
import { resolveTermsByType } from "./terms";
import type {
  BillingNoteInvoice,
  DocumentLineItem,
  InvoiceDeliveryNote,
  ReceiptInvoice,
} from "../types";

export type PrintBatch =
  | { kind: "line_items"; batch: GenericPageBatch<DocumentLineItem> }
  | { kind: "billing_invoices"; batch: GenericPageBatch<BillingNoteInvoice> }
  | { kind: "receipt_invoices"; batch: GenericPageBatch<ReceiptInvoice> }
  | { kind: "dn_reference"; batch: GenericPageBatch<InvoiceDeliveryNote> };

export function getPrintBatches(
  data: PrintDocumentData,
  blankForm = false,
  dnAppendix = data.document.dn_appendix,
): PrintBatch[] {
  const { filteredLineItems } = applyAppendixToData({ ...data, document: { ...data.document, dn_appendix: dnAppendix } });
  const isClassicV2 = data.template === "classic_v2";
  const sectionScales = data.clientProfile.pdf_section_font_scales ?? data.clientProfile.classic_v2_section_font_scales;
  const typeFontScales = (data.clientProfile.pdf_type_font_scales ?? data.clientProfile.classic_v2_type_font_scales)?.[data.document.doc_type];
  // An explicit per-document override applies to the whole document (all
  // sections) — it beats type and workspace scales.
  const docOverrideMult =
    data.document.print_font_scale && data.document.print_font_scale !== DOCUMENT_FONT_SCALE_DEFAULT
      ? getClassicV2FontScaleMult(data.document.print_font_scale)
      : null;
  // Shared font scales apply to both HTML templates (Modern + Classic V2); the
  // Modern-only extras below (space bonus, cheque strip, per-page strip,
  // continuation-full-header) stay gated on isClassicV2.
  const globalScale = docOverrideMult ?? getClassicV2EffectiveFontScaleMult(
    data.document.print_font_scale,
    typeFontScales?.[CLASSIC_V2_TYPE_GLOBAL_KEY],
    data.clientProfile.pdf_font_scale ?? data.clientProfile.classic_v2_font_scale,
  );
  const itemsScale = docOverrideMult ?? getClassicV2EffectiveSectionScaleMult("items", typeFontScales, sectionScales, globalScale);
  const numScale = docOverrideMult ?? getClassicV2EffectiveSectionScaleMult("num", typeFontScales, sectionScales, globalScale);
  const headerScale = docOverrideMult ?? getClassicV2EffectiveSectionScaleMult("header", typeFontScales, sectionScales, globalScale);
  const termsScale = docOverrideMult ?? getClassicV2EffectiveSectionScaleMult("terms", typeFontScales, sectionScales, globalScale);
  // Budgets account for every fixed page block; row-text estimates use the
  // description (items) + numeric column scales. Sub-slots (company/title/
  // info/net/payment) ride along so the paginator can reserve using the
  // tallest sub-scale of each fixed block.
  const budgetScales: number | ClassicV2FontScales = docOverrideMult ?? {
    header: headerScale,
    header_company: getClassicV2EffectiveSectionScaleMult("header_company", typeFontScales, sectionScales, globalScale),
    header_title: getClassicV2EffectiveSectionScaleMult("header_title", typeFontScales, sectionScales, globalScale),
    header_info: getClassicV2EffectiveSectionScaleMult("header_info", typeFontScales, sectionScales, globalScale),
    items: itemsScale,
    num: numScale,
    thead: getClassicV2EffectiveSectionScaleMult("thead", typeFontScales, sectionScales, globalScale),
    totals: getClassicV2EffectiveSectionScaleMult("totals", typeFontScales, sectionScales, globalScale),
    totals_net: getClassicV2EffectiveSectionScaleMult("totals_net", typeFontScales, sectionScales, globalScale),
    payment: getClassicV2EffectiveSectionScaleMult("payment", typeFontScales, sectionScales, globalScale),
    terms: termsScale,
    footer: getClassicV2EffectiveSectionScaleMult("footer", typeFontScales, sectionScales, globalScale),
    en: docOverrideMult ?? getClassicV2EffectiveSectionScaleMult("en", typeFontScales, sectionScales, globalScale),
  };
  // Optional meta rows (ชื่อโครงการ / PO NO.) grow the info band the same way —
  // reserve their measured height so dense pages never overflow A4. With
  // ซ่อนป้ายภาษาอังกฤษ the meta rows render shorter, so their reserve shrinks
  // accordingly.
  const hideEn = isClassicV2 && data.clientProfile.classic_v2_hide_english_labels === true;
  const compactSig = isClassicV2 && data.clientProfile.classic_v2_compact_signature === true;
  // Opt-in compact delivery-note spacing (no font change) — mirrors the CSS
  // class and the compactDn row metrics; DN-only.
  const compactDn =
    isClassicV2 &&
    data.clientProfile.classic_v2_compact_dn === true;
  // The column rules run through the merged band rows: the band text and the
  // project heading sit in the description column (and wrap there).
  const columnRulesContinuous =
    isClassicV2 && data.clientProfile.classic_v2_column_rules_continuous === true;
  // The band label carries the DN ref with the workspace's year era — the
  // same text the renderer prints, so the model charges the same lines.
  const printEra = resolveYearEra(data.clientProfile);
  const metaRowReserveMm = hideEn
    ? CLASSIC_V2_META_ROW_RESERVE_MM - CLASSIC_V2_HIDE_EN_META_ROW_MM
    : CLASSIC_V2_META_ROW_RESERVE_MM;
  const extraReserveMm = (isClassicV2
    ? (data.document.customer_po_number ? metaRowReserveMm : 0) * headerScale
    : 0);
  // Classic V2 draws two full-width rows inside the items table: the project
  // heading as its first row (first page only) and the document note as its
  // last (a footer-page row, like the totals block). Both occupy real height,
  // so both are reserved — the note through extraReserveMm (first + last
  // pages), the heading through firstPageReserveMm (single + multi-page first).
  const totalsScale = docOverrideMult ?? getClassicV2EffectiveSectionScaleMult("totals", typeFontScales, sectionScales, globalScale);
  const showsBillingSummary =
    data.document.doc_type === "billing_note" &&
    (data.document.vat_registered || data.billingNoteInvoices.length > 0);
  const showsReceiptSummary =
    data.document.doc_type === "receipt" &&
    data.document.vat_registered &&
    data.receiptInvoices.length > 0;
  const showsSummaryTable = showsBillingSummary || showsReceiptSummary;
  // Summary tables (billing note / receipt invoice list) do not render the
  // generic items-table note row, so do not reserve it for them.
  const noteRowMm = isClassicV2 && !showsSummaryTable
    ? estimateClassicV2FullRowHeight(data.document.note, {
        // "บันทึก (NOTE): " shares the note's first line.
        labelChars: 15,
        fontScale: totalsScale,
      })
    : 0;
  // Long closing terms grow the bottom row's terms column beyond the measured
  // 3-line fixture baseline; reserve the extra lines on first/single + last.
  const classicTerms = isClassicV2
    ? resolveTermsByType(
        data.clientProfile.classic_terms_by_type,
        data.clientProfile.classic_terms,
        data.document.doc_type,
      )
    : [];
  const termsExtraMm = isClassicV2
    ? estimateClassicV2TermsExtraReserveMm(classicTerms, totalsScale)
    : 0;
  const projectRowMm = isClassicV2
    ? estimateClassicV2FullRowHeight(data.document.task_name, {
        fontScale: itemsScale,
        narrowColumn: columnRulesContinuous,
      })
    : 0;
  // Space savings returned to the budgets (fixed blocks render smaller):
  // hide-EN shrinks each visible meta row + thead + signature titles; the
  // compact signature band shrinks the whole band. DATE/NO always print;
  // DUE DATE / PO / PROJECT are conditional. The multi-page first page has
  // no totals/signature band, so its bonus covers the band + thead only.
  const metaRowCount =
    2 +
    (data.document.due_date ? 1 : 0) +
    (data.document.customer_po_number ? 1 : 0);
  const hideEnBandMm = hideEn ? metaRowCount * CLASSIC_V2_HIDE_EN_META_ROW_MM : 0;
  const hideEnTheadMm = hideEn ? CLASSIC_V2_HIDE_EN_THEAD_MM : 0;
  const hideEnSigBonus = hideEn ? CLASSIC_V2_HIDE_EN_SIG_MM : 0;
  const compactSigBonus = compactSig ? CLASSIC_V2_COMPACT_SIG_MM : 0;
  const spaceBonusMm = isClassicV2 && (hideEn || compactSig || compactDn)
    ? {
        first: hideEnBandMm + hideEnTheadMm + hideEnSigBonus + compactSigBonus + (compactDn ? CLASSIC_V2_COMPACT_DN_BONUS_MM.first : 0),
        firstMulti: hideEnBandMm + hideEnTheadMm + (compactDn ? CLASSIC_V2_COMPACT_DN_BONUS_MM.firstMulti : 0),
        continuation: hideEnTheadMm + (compactDn ? CLASSIC_V2_COMPACT_DN_BONUS_MM.continuation : 0),
        last: hideEnBandMm + hideEnTheadMm + hideEnSigBonus + compactSigBonus + (compactDn ? CLASSIC_V2_COMPACT_DN_BONUS_MM.last : 0),
      }
    : undefined;
  const continuationFullHeader = isClassicV2 && data.clientProfile.classic_v2_full_page_header === true;
  // Per-page signature-initials strip (เซ็นกำกับทุกหน้า): pinned to the
  // bottom of multi-page first + continuation pages. Reserve its height in
  // those pages' row budgets (mirrors the render condition in
  // PrintDocumentClassicV2); single/last pages show the full band instead.
  const stripReserveMm = isClassicV2 && data.clientProfile.classic_v2_sign_every_page === true
    ? CLASSIC_V2_SIG_STRIP_MM
    : 0;
  // A billing note's rows are its linked invoice list for both VAT and
  // non-VAT workspaces (mirrors PrintDocumentClassicV2 / PrintLineItemsTable).
  const fixedProfile = isClassicV2
    ? resolveClassicV2FixedProfile(
        data.document.doc_type,
        data.document.hide_amounts_on_print,
        blankForm,
      )
    : undefined;
  const reserveTotalsForFixed =
    data.document.doc_type !== "delivery_note" ||
    (data.document.hide_amounts_on_print === false && !blankForm);
  // Classic V2 invoice DN-reference table (`อ้างอิงใบส่งของ`): links exist but
  // the line items carry no inline refs. It renders once on the last/single
  // page; reserve its estimated height there. If it cannot share the last page
  // with at least one row, it moves to a final planned section instead.
  const hasDnRefTable =
    isClassicV2 &&
    data.invoiceDeliveryNotes.length > 0 &&
    data.document.doc_type !== "delivery_note" &&
    !data.showInlineDeliveryNotes &&
    !data.isDeliveryNoteSummaryInvoice;
  const dnRefNumbers = data.invoiceDeliveryNotes.map((dn) => dn.delivery_note_number);
  const dnRefHeightMm = hasDnRefTable
    ? estimateClassicV2DnReferenceTableHeight(dnRefNumbers, budgetScales)
    : 0;
  const baseFooterExtraMm = extraReserveMm + noteRowMm + termsExtraMm;
  const dnRefFitsLast =
    hasDnRefTable &&
    classicV2DnReferenceFitsLastPage({
      profile: fixedProfile ?? "invoice",
      scales: budgetScales,
      reserveTotalsBlock: reserveTotalsForFixed,
      continuationFullHeader,
      baseExtraReserveMm: baseFooterExtraMm,
      dnRefHeightMm,
      bonusLastMm: spaceBonusMm?.last ?? 0,
    });
  const dnRefReserveMm = hasDnRefTable && dnRefFitsLast ? dnRefHeightMm : 0;
  const footerExtraReserveMm = baseFooterExtraMm + dnRefReserveMm;
  // The full-page-header last-page predicate must mirror the renderer and use
  // the footer reserve (note/PO/terms extra) without the DN-ref table height.
  const fullHeaderReserveMm = baseFooterExtraMm;

  const buildDnReferenceSectionBatches = (): PrintBatch[] => {
    const links = data.invoiceDeliveryNotes;
    if (links.length === 0) return [];
    const normalizedScales = normalizeClassicV2FontScales(budgetScales);
    const headerMm = getClassicV2PageHeaderMm("continuation", normalizedScales);
    const overheadMm = estimateDnReferenceTableOverheadMm({
      theadScale: normalizedScales.thead,
      enScale: normalizedScales.en,
    });
    const rowBudgetMm =
      CLASSIC_V2_CONTENT_BOX_MM - headerMm - overheadMm - CLASSIC_V2_FIXED_SAFETY_MM;
    const rowHeights = links.map((link) =>
      estimateDnReferenceRowHeightMm({
        numScale: normalizedScales.num,
        maxDeliveryNumberChars: link.delivery_note_number.length,
      }),
    );
    const batches: GenericPageBatch<InvoiceDeliveryNote>[] = [];
    let index = 0;
    while (index < links.length) {
      let acc = 0;
      let count = 0;
      while (index + count < links.length) {
        const h = rowHeights[index + count];
        if (count > 0 && acc + h > rowBudgetMm + 0.01) break;
        acc += h;
        count += 1;
      }
      if (count === 0) count = 1;
      batches.push({
        items: links.slice(index, index + count),
        mode: "continuation",
        startIndex: index + 1,
      });
      index += count;
    }
    return batches.map((batch) => ({ kind: "dn_reference" as const, batch }));
  };
  const appendDnReferenceBatches = (batches: PrintBatch[]): PrintBatch[] =>
    hasDnRefTable && !dnRefFitsLast
      ? [...batches, ...buildDnReferenceSectionBatches()]
      : batches;

  if (showsBillingSummary) {
    return appendDnReferenceBatches(
      paginateRows(
        data.billingNoteInvoices,
        data.template,
        "summary_rows",
        {
          estimateHeight: () => estimateSummaryRowHeight(data.template, itemsScale, numScale),
          fontScale: budgetScales,
          extraReserveMm: footerExtraReserveMm,
          spaceBonusMm,
          stripReserveMm,
          continuationFullHeader,
          fixedProfile,
          fullHeaderReserveMm,
        },
      ).map((batch) => ({ kind: "billing_invoices" as const, batch })),
    );
  }

  if (showsReceiptSummary) {
    return appendDnReferenceBatches(
      paginateRows(
        data.receiptInvoices,
        data.template,
        "summary_rows",
        {
          estimateHeight: () => estimateSummaryRowHeight(data.template, itemsScale, numScale),
          fontScale: budgetScales,
          extraReserveMm: footerExtraReserveMm,
          spaceBonusMm,
          stripReserveMm,
          continuationFullHeader,
          fixedProfile,
          fullHeaderReserveMm,
        },
      ).map((batch) => ({ kind: "receipt_invoices" as const, batch })),
    );
  }

  const hideDeliveryAmounts =
    data.document.doc_type === "delivery_note" &&
    data.document.hide_amounts_on_print !== false;
  const effectiveHideAmounts = blankForm ? false : hideDeliveryAmounts;
  // Classic V2 delivery notes draw their totals column only when amounts are
  // shown and the form isn't blank (see PrintDocumentClassicV2). Mirror that
  // gate here so the paginator does not reserve the scaled totals block for a
  // block the sheet never renders — that phantom reserve was splitting small
  // DNs into an extra page at large font scales.
  const reserveDnTotalsBlock = reserveTotalsForFixed;

  const hasMultiInvoiceRefs =
    !data.document.vat_registered &&
    (data.receiptInvoices.length > 1 || data.billingNoteInvoices.length > 1);

  // Classic V2 detail mode renders hierarchical DN group headers derived at
  // print time — the qty-0 marker rows and DN section-header lines never
  // render, so pagination must exclude them. Each group header paginates as one atomic unit with its
  // first child (strict keep-with-next: a header can never strand at a page
  // bottom), so pagination runs on { item, hasHeader } units and unwraps back
  // to plain line batches. Classic V1 still renders marker rows; modern
  // renders plain lines.
  const itemsForPagination = isClassicV2
    ? filteredLineItems.filter((item) => !isDnMarkerLine(item))
    : filteredLineItems;

  if (isClassicV2) {
    // Same SO-group precedence as the renderer: an explicitly typed header
    // on a delivery note wraps every line in one group, otherwise DN
    // section markers split it into named groups. The plan input keeps
    // section markers (they become headers); batches unwrap back to real
    // lines only, so markers never paginate as rows. Pagination and
    // render share the predicates, so they can never disagree.
    const soGroupHeader = getDnSoHeaderText(data.document.doc_type, data.document.dn_so_header);
    // Legacy single header: markers never render as rows, so the plan must be
    // built from render-filtered lines or the header attaches to a marker and
    // the 1.x numbering skips. Section plans still need their markers.
    const soHeaderRenderLines = filterDnRenderLines(filteredLineItems);
    const rowPlan = soGroupHeader
      ? buildDnSoHeaderPlan(soHeaderRenderLines, soGroupHeader)
      : data.document.doc_type === "delivery_note"
        ? buildDnSectionPlan(itemsForPagination, data.lineDeliveryNoteMap)
        : planDnRows(buildDnBlocks(itemsForPagination, data.lineDeliveryNoteMap));
    const units = rowPlan.map((p) => ({
      item: p.item,
      hasHeader: p.header !== null,
      soHeader: p.header?.soHeader ?? null,
      // Empty number = SO-only band (DN section/legacy header): its first SO
      // line is already part of the band charge.
      headerHasRefLine: !!p.header?.number,
      // With the column rules running through the band, the band's text sits
      // in the description column — the ref line can wrap there, so it is
      // charged at that width.
      headerRefText:
        columnRulesContinuous && p.header ? dnHeaderLabel(p.header, printEra) : null,
    }));
    const classicBatches = paginateRows(units, data.template, "line_items", {
      estimateHeight: (unit) =>
        estimateLineItemHeight(unit.item, data.template, {
          fontScale: itemsScale,
          numScale,
          // Classic V2 always renders the amount-column grid (values hide,
          // geometry doesn't), so the description column is always the
          // narrow variant — estimate wrapping against it unconditionally.
          hideDeliveryAmounts: false,
          hasLineDiscount:
            (unit.item.discount_amount ?? 0) > 0 || (unit.item.discount_percent ?? 0) > 0,
          hasInlineDnRef: false,
          // A section band shares the row geometry (single line, same padding),
          // so it charges the same reserve as a normal row.
          hasDnGroupBand: unit.hasHeader,
          dnGroupSoHeader: unit.soHeader,
          dnGroupHasRefLine: unit.headerHasRefLine,
          dnGroupNarrow: columnRulesContinuous,
          dnGroupRefText: unit.headerRefText,
          // DN line notes are shorter than the item-name metric; scope the
          // calibrated metric to delivery notes.
          dnNotes: data.document.doc_type === "delivery_note",
          compactDn,
          hasLineImage:
            data.document.doc_type === "quotation" && !!unit.item.image_url,
          hasInvoiceRef: hasMultiInvoiceRefs && !!data.invoiceNumberMap[unit.item.document_id],
        }),
      fontScale: budgetScales,
      extraReserveMm: footerExtraReserveMm,
      firstPageReserveMm: projectRowMm,
      continuationFullHeader,
      spaceBonusMm,
      stripReserveMm,
      reserveTotalsBlock: reserveDnTotalsBlock,
      fixedProfile,
      fullHeaderReserveMm,
    }).map((batch) => ({
      kind: "line_items" as const,
      batch: { ...batch, items: batch.items.map((u) => u.item) },
    }));
    return appendDnReferenceBatches(classicBatches);
  }

  return paginateRows(itemsForPagination, data.template, "line_items", {
    estimateHeight: (item) =>
      estimateLineItemHeight(item, data.template, {
        fontScale: itemsScale,
        numScale,
        hideDeliveryAmounts: effectiveHideAmounts,
        hasLineDiscount:
          (item.discount_amount ?? 0) > 0 || (item.discount_percent ?? 0) > 0,
        hasInlineDnRef:
          data.template !== "classic_v2" &&
          !!data.showInlineDeliveryNotes &&
          !!data.lineDeliveryNoteMap[item.id],
        hasDnGroupBand: false,
        hasLineImage:
          isClassicV2 && data.document.doc_type === "quotation" && !!item.image_url,
        hasInvoiceRef: hasMultiInvoiceRefs && !!data.invoiceNumberMap[item.document_id],
      }),
    fontScale: budgetScales,
    extraReserveMm: footerExtraReserveMm,
    continuationFullHeader,
    spaceBonusMm,
    stripReserveMm,
    // Only Classic V2 understands reserveTotalsBlock; Modern / Classic v1 keep
    // their original budgets (S-P2-1).
    reserveTotalsBlock: isClassicV2 ? reserveDnTotalsBlock : undefined,
    fixedProfile,
    fullHeaderReserveMm: isClassicV2 ? fullHeaderReserveMm : undefined,
  }).map((batch) => ({ kind: "line_items", batch }));
}
