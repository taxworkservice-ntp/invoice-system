import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, Check, Eye, Plus } from "lucide-react";
import { AppShell } from "../layout/AppShell";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Spinner } from "../ui/Spinner";
import { EmptyState } from "../ui/EmptyState";
import { NumericInput } from "../ui/NumericInput";
import { LineItemEditorModal } from "./LineItemEditorModal";
import { PriceHistorySheet } from "./PriceHistorySheet";
import { PriceHint } from "./PriceHint";
import { useAuth, useClientProfile, useWorkspaceRole } from "../../hooks/useAuth";
import { getWorkspacePermissions } from "../../lib/permissions";
import { isDiscountEnabled } from "../../lib/discounts";
import { useCustomerReferenceHistory } from "../../hooks/useCustomerReferenceHistory";
import { priceHintKey, usePriceHints } from "../../hooks/usePriceHints";
import { useToast } from "../../hooks/useToast";
import { useItems } from "../../hooks/useItems";
import { supabase } from "../../lib/supabase";
import { warmPdfAfterFinalize } from "../../lib/pdfWarm";
import { resolveDocNumber } from "../../lib/docNumber";
import {
  DN_SECTION_TAG,
  countDnSectionRows,
  countSectionItems,
  deriveDnDisplayBlocks,
  getDnDuplicateSectionMarkers,
  getDnLineSectionMarkerIds,
  getDnSectionDisplayNumbers,
  getDnSectionMarkersWithoutChildren,
  getDnSectionSummaries,
  getLegacyDnHeaderForConversion,
  insertDnLineIntoSection,
  insertDnNamedSectionMarker,
  isDnSectionMarker,
  moveDnLineToSection,
  moveDnSection,
  removeDnSectionMarker,
  type DnDisplaySection,
  type DnDisplayUngrouped,
  type DnSectionMoveTarget,
} from "../../lib/dnGroups";
import { businessTodayString } from "../../lib/devDate";
import {
  type DocumentLine,
  cartonSaveQuantities,
  isPriceReviewRequired,
  pendingPriceReviewLines,
} from "../../lib/documentLine";
import {
  focusDomId,
  focusLineRow,
  moveLine as moveLineInList,
  refocusLineInput,
  removeLine as removeLineFromList,
} from "../../lib/lineDraft";
import { calculateLineAmounts, calculateTax } from "../../lib/tax";
import { useDocDate } from "../YearEraProvider";
import { formatCurrency } from "../../lib/format";
import type { Customer, Document, DocumentLineItem, DocumentStatus, Item } from "../../types";
import { EditableDocNumber } from "./EditableDocNumber";
import {
  DN_AMOUNT_DISPLAY_COPY,
  DN_AMOUNT_TOMORROW_LOCK_NOTE,
  DnAmountDisplayPicker,
  readLastDnAmount,
  writeLastDnAmount,
  type DnAmountDisplay,
} from "./DocumentOptions";
import { Modal } from "../ui/Modal";
import { PoTaskFields } from "./PoTaskFields";
import { DnSectionMarkerRow } from "./DnSectionMarkerRow";
import { DnSectionCard } from "./DnSectionCard";
import { DnSectionHeadingModal } from "./DnSectionHeadingModal";
import { normalizeDnSectionHeading } from "../../lib/dnSectionHeading";
import {
  isClassicV2Template,
  shouldShowDnReferenceField,
} from "../../lib/dnTemplateFields";
import { DeliveryNoteStepHeader } from "./DeliveryNoteStepHeader";
import { DeliveryNoteAccordionStep } from "./DeliveryNoteAccordionStep";
import { DeliveryNoteWizardFooter } from "./DeliveryNoteWizardFooter";
import { DeliveryDateChoice } from "./DeliveryDateChoice";
import { DnOptionalDetails } from "./DnOptionalDetails";
import { DnLineRowActions } from "./DnLineRowActions";
import { DnPrintPreviewModal } from "./DnPrintPreviewModal";
import {
  buildDnPrintPreviewData,
  mapQuotationDnPreviewLines,
} from "../../lib/dnPrintPreview";
import {
  DN_WIZARD_ERRORS,
  adjacentDnWizardStep,
  getDnValidationFocusKind,
  isTomorrowDeliveryDate,
  isValidIsoDate,
  navigateDnWizardStep,
  validateDnWizardStep,
  type DnWizardStep,
} from "../../lib/dnWizard";

type QuotationWithCustomer = Document & { customer?: Customer };

type DeliveryTotals = {
  delivered: number;
  pending: number;
};

/** This form's line: the shared line plus its quotation-source bookkeeping. */
export type DeliveryLine = DocumentLine & {
  source: DocumentLineItem | null;
  delivered: number;
  pending: number;
  base_quantity: number | null;
};

function round3(value: number) {
  return Math.round(value * 1000) / 1000;
}

function formatQty(value: number) {
  return round3(value).toLocaleString("th-TH", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 3,
  });
}

/** Same 768px breakpoint as Tailwind `md` — renders one line layout at a time. */
function useIsMobileViewport() {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 767px)").matches
      : false,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(max-width: 767px)");
    const update = () => setIsMobile(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return isMobile;
}

function blankDeliveryLine(): DeliveryLine {
  return {
    id: crypto.randomUUID(),
    source: null,
    quantity: 1,
    delivered: 0,
    pending: 0,
    item_name: "",
    item_id: null,
    item_sku: null,
    item_type: "product",
    unit: "ชิ้น",
    unit_price: 0,
    price_confirmed: false,
    discount_percent: 0,
    line_note: "",
    base_quantity: null,
    qty_carton: null,
    carton_unit: null,
    hide_amounts_on_print: false,
    isSectionMarker: false,
  };
}

function deliverySectionMarker(header: string): DeliveryLine {
  return {
    ...blankDeliveryLine(),
    quantity: 0,
    item_name: header,
    unit: "",
    unit_price: 0,
    price_confirmed: true,
    line_note: DN_SECTION_TAG,
    hide_amounts_on_print: false,
    isSectionMarker: true,
  };
}

function getBaseQuantity(source: DocumentLineItem, quantity: number) {
  if (!source.base_quantity || !source.quantity) return quantity;
  return round3((source.base_quantity / source.quantity) * quantity);
}

interface DeliveryNoteFromQuotationFormProps {
  quotationId: string;
  documentId?: string;
}

export function DeliveryNoteFromQuotationForm({
  quotationId,
  documentId,
}: DeliveryNoteFromQuotationFormProps) {
  const navigate = useNavigate();
  const docDate = useDocDate();
  const { profile } = useAuth();
  const userId = profile?.id;
  const { clientProfile } = useClientProfile(userId);
  const isClassicV2 = isClassicV2Template(clientProfile);
  // Catalog creation is an owner/manager action — officers pick from the catalog.
  const { workspaceRole, workspacePermissions } = useWorkspaceRole();
  const permissions = getWorkspacePermissions(workspaceRole, workspacePermissions);
  const businessToday = businessTodayString(clientProfile);
  const todayString = () => businessToday;
  const toast = useToast();
  const { items: catalogItems, addItem: addCatalogItem } = useItems(userId);

  const [quotation, setQuotation] = useState<QuotationWithCustomer | null>(null);
  const [quotationLines, setQuotationLines] = useState<DocumentLineItem[]>([]);
  const referenceHistory = useCustomerReferenceHistory(quotation?.customer_id || null);
  const [lines, setLines] = useState<DeliveryLine[]>([]);
  const [existingDraft, setExistingDraft] = useState<{
    id: string;
    doc_number: string | null;
  } | null>(null);
  // No-default date: the officer must pick explicitly (pre-filled dates get skipped).
  const [issueDate, setIssueDate] = useState("");
  const [note, setNote] = useState("");
  // Optional PO reference + task name, printed on the delivery note.
  const [customerPo, setCustomerPo] = useState("");
  const [taskName, setTaskName] = useState("");
  // Caption shown when an old draft's single SO header was converted into a
  // section-marker line on load (forms no longer write dn_so_header).
  const [legacyHeaderConverted, setLegacyHeaderConverted] = useState(false);
  // Grouping is emergent, not a mode: any section-marker line groups the
  // lines below it on the printout; no markers means a flat delivery note.
  // Hide lines that are already fully delivered (qty 0 + nothing remaining).
  const [hideCompleted, setHideCompleted] = useState(false);
  // Line currently open in the editor modal (null = modal closed).
  const [editingLineId, setEditingLineId] = useState<string | null>(null);
  // Add-SO-heading panel: add (top-level) or insert directly above a line.
  const [sectionHeadingPanel, setSectionHeadingPanel] = useState<
    { mode: "add" } | { mode: "insert-above"; lineId: string } | null
  >(null);
  // Amber empty-section warning only after Next/Save was attempted with one.
  const [sectionWarningAttempted, setSectionWarningAttempted] = useState(false);
  // Baseline of the line when its editor opened — Cancel restores it and drops
  // a still-blank new line (DN draft semantics).
  const lineEditSnapshotRef = useRef<{ id: string; line: DeliveryLine } | null>(null);
  // Marker of the SO section that launched the editor via "เพิ่มรายการในหัวข้อนี้"
  // so save-and-add-another keeps the next line inside that section.
  const lineEditorSectionAnchorRef = useRef<string | null>(null);
  // Line whose price-history sheet is open (null = closed).
  const [priceHistoryLineId, setPriceHistoryLineId] = useState<string | null>(null);
  // Ids created via the add buttons this session — the modal offers
  // "บันทึกและเพิ่มใหม่" for these instead of just บันทึก.
  const newLineIdsRef = useRef<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [docNumberOverride, setDocNumberOverride] = useState("");
  // Load failure gates the page; save failures render inside the wizard so
  // the officer keeps the form (and the existing-draft / เปิดร่าง banner).
  const [error, setError] = useState("");
  const [saveError, setSaveError] = useState("");
  // Required amount-display mode — never pre-selected. The officer picks
  // explicitly on every delivery note (draft edits hydrate the saved mode).
  const [amountDisplay, setAmountDisplay] = useState<DnAmountDisplay | null>(null);
  // Last mode explicitly chosen for this customer — shown as a tag only.
  const [amountHint, setAmountHint] = useState<DnAmountDisplay | null>(null);
  // Pending hidden→full switch awaiting modal confirmation (reveals prices to
  // the recipient — never a silent switch).
  const [pendingAmount, setPendingAmount] = useState<DnAmountDisplay | null>(null);
  const [dnPreviewOpen, setDnPreviewOpen] = useState(false);
  // One-page four-step accordion: all steps visible, only the active one
  // expanded. Back/Next only validates on Next and never drops entered data.
  const [step, setStep] = useState<DnWizardStep>(1);
  const [stepError, setStepError] = useState<string | null>(null);
  const [visitedSteps, setVisitedSteps] = useState<Set<DnWizardStep>>(
    () => new Set<DnWizardStep>([1]),
  );
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const isMobileViewport = useIsMobileViewport();
  // Scroll/focus the new step on step changes (skip the initial mount).
  const stepMountedRef = useRef(false);
  useEffect(() => {
    if (!stepMountedRef.current) {
      stepMountedRef.current = true;
      return;
    }
    const anchorId = (
      { 1: "dn-step-date", 2: "dn-step-lines", 3: "dn-step-print", 4: "dn-step-review" } as const
    )[step];
    const anchor = document.getElementById(anchorId);
    if (!anchor) return;
    anchor.setAttribute("tabindex", "-1");
    anchor.scrollIntoView({ behavior: "smooth", block: "start" });
    anchor.focus({ preventScroll: true });
  }, [step]);

  useEffect(() => {
    setVisitedSteps((previous) =>
      previous.has(step) ? previous : new Set(previous).add(step),
    );
  }, [step]);

  // a new heading/row edit clears the previous attempted-empty highlight.
  useEffect(() => {
    setSectionWarningAttempted(false);
  }, [lines]);

  // Capture the editor's opening baseline once per opened line.
  useEffect(() => {
    if (editingLineId == null) {
      lineEditSnapshotRef.current = null;
      return;
    }
    if (lineEditSnapshotRef.current?.id === editingLineId) return;
    const line = lines.find((item) => item.id === editingLineId);
    if (line) lineEditSnapshotRef.current = { id: line.id, line: { ...line } };
  }, [editingLineId, lines]);

  // Tomorrow's delivery is always printed with the amount columns left blank
  // (owner rule). Lock the mode to "blank" while the date is tomorrow.
  const isTomorrowDelivery = isTomorrowDeliveryDate(issueDate, businessToday);
  const applyAmountDisplay = (value: DnAmountDisplay) => {
    if (isTomorrowDelivery) return;
    setAmountDisplaySubmitAttempted(false);
    setStepError(null);
    setSaveError("");
    setAmountDisplay(value);
    writeLastDnAmount(quotation?.customer_id, value);
    setAmountHint(value);
  };

  // Load the per-customer hint once the quotation (and its customer) is known.
  useEffect(() => {
    setAmountHint(readLastDnAmount(quotation?.customer_id));
  }, [quotation?.customer_id]);
  // Turns the picker's hint red only after a save was attempted with no choice.
  const [amountDisplaySubmitAttempted, setAmountDisplaySubmitAttempted] = useState(false);
  // Force blank when tomorrow (also covers hydrated drafts whose saved mode
  // was full/hidden). Never writes the customer's last-used hint.
  useEffect(() => {
    if (!isTomorrowDelivery) return;
    if (amountDisplay !== "blank") setAmountDisplay("blank");
    if (pendingAmount != null) setPendingAmount(null);
    if (amountDisplaySubmitAttempted) setAmountDisplaySubmitAttempted(false);
    setStepError((current) => (current === DN_WIZARD_ERRORS.printMode ? null : current));
  }, [isTomorrowDelivery, amountDisplay, pendingAmount, amountDisplaySubmitAttempted]);
  const hideAmountsOnPrint = amountDisplay === "hidden";
  const isBlankForm = amountDisplay === "blank";
  // DN full-totals is settings-only (ตั้งค่า › ใบส่งของ): new docs follow the
  // workspace setting, draft edits keep their saved value frozen at hydrate.
  const frozenShowFullTotals = useRef<boolean | null>(null);

  const isEditing = Boolean(documentId);
  // Mandatory per-line price review before a DN can be saved (opt-in).
  // Blank-form DNs carry no prices on the document — exempt, like deals/new.tsx.
  const requirePriceReview = isPriceReviewRequired({
    requireDnPriceReview: clientProfile?.require_dn_price_review === true,
    isBlankForm,
  });
  // Catalog-price deviation guard (workspace setting; 0 = off). Shared with the
  // deal form so both delivery-note paths warn on the same rule.
  const priceWarnPct = clientProfile?.price_deviation_warn_pct ?? 10;

  // Explicit dates are never rewritten: today/tomorrow click handlers use the
  // workspace business date directly, and custom input stays exactly as typed.

  useEffect(() => {
    if (!quotationId || !userId) return;

    let cancelled = false;

    async function loadData() {
      setLoading(true);
      setError("");

      try {
        const { data: quotationData, error: quotationError } = await supabase
          .from("documents")
          .select("*, customer:customer_id(*)")
          .eq("id", quotationId)
          .eq("user_id", userId)
          .single();

        if (quotationError || !quotationData) throw quotationError || new Error("ไม่พบใบเสนอราคา");

        const quote = quotationData as unknown as QuotationWithCustomer;
        if (quote.doc_type !== "quotation") throw new Error("เอกสารนี้ไม่ใช่ใบเสนอราคา");
        if (["voided", "converted"].includes(quote.status)) {
          throw new Error("ไม่สามารถสร้างใบส่งของจากใบเสนอราคาที่ถูกยกเลิกหรือแปลงแล้ว");
        }

        const { data: quoteLines, error: linesError } = await supabase
          .from("document_line_items")
          .select("*")
          .eq("document_id", quotationId)
          .order("sort_order", { ascending: true });

        if (linesError) throw linesError;

        const [
          { data: sourcedDnLines, error: dnLinesError },
          { data: existingDoc, error: existingDocError },
          { data: existingLines, error: existingLinesError },
        ] = await Promise.all([
          supabase
            .from("document_line_items")
            .select("*, document:document_id(id, status, doc_type)")
            .eq("source_document_id", quotationId),
          documentId
            ? supabase
                .from("documents")
                .select("*")
                .eq("id", documentId)
                .eq("user_id", userId)
                .eq("converted_from_id", quotationId)
                .eq("doc_type", "delivery_note")
                .eq("status", "draft")
                .single()
            : Promise.resolve({ data: null, error: null }),
          documentId
            ? supabase
                .from("document_line_items")
                .select("*")
                .eq("document_id", documentId)
                .order("sort_order", { ascending: true })
            : Promise.resolve({ data: null, error: null }),
        ]);

        if (dnLinesError) throw dnLinesError;
        if (existingDocError) throw existingDocError;
        if (existingLinesError) throw existingLinesError;
        if (documentId && !existingDoc) throw new Error("ไม่พบร่างใบส่งของ");

        const { data: draftDoc, error: draftError } = await supabase
          .from("documents")
          .select("id, doc_number")
          .eq("user_id", userId)
          .eq("converted_from_id", quotationId)
          .eq("doc_type", "delivery_note")
          .eq("status", "draft")
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (draftError) throw draftError;

        if (documentId && existingDoc) {
          setIssueDate((existingDoc as Document).issue_date || todayString());
          setNote((existingDoc as Document).note || "");
          setCustomerPo((existingDoc as Document).customer_po_number || "");
          setTaskName((existingDoc as Document).task_name || "");
          setDocNumberOverride((existingDoc as Document).doc_number || "");
          setAmountDisplay(
            (existingDoc as Document & { is_blank_form?: boolean }).is_blank_form
              ? "blank"
              : (existingDoc as Document).hide_amounts_on_print === false
                ? "full"
                : "hidden",
          );
          frozenShowFullTotals.current = (existingDoc as Document).show_full_totals ?? null;
        } else {
          // Flow-down: carry the quotation's PO/task onto the new DN.
          setCustomerPo(quote.customer_po_number || "");
          setTaskName(quote.task_name || "");
        }

        const activeDraft =
          draftDoc && draftDoc.id !== documentId
            ? { id: draftDoc.id, doc_number: draftDoc.doc_number }
            : null;

        const totals = new Map<string, DeliveryTotals>();
        (
          (sourcedDnLines || []) as (DocumentLineItem & {
            document?: Pick<Document, "id" | "status" | "doc_type">;
          })[]
        ).forEach((line) => {
          if (
            !line.source_line_item_id ||
            line.document?.doc_type !== "delivery_note" ||
            line.document?.status === "voided"
          )
            return;
          if (documentId && line.document?.id === documentId) return;
          const current = totals.get(line.source_line_item_id) || { delivered: 0, pending: 0 };
          if (line.document?.status === "sent" || line.document?.status === "converted") {
            current.delivered = round3(current.delivered + line.quantity);
          } else if (line.document?.status === "draft") {
            current.pending = round3(current.pending + line.quantity);
          }
          totals.set(line.source_line_item_id, current);
        });

        const qLines = (quoteLines || []) as DocumentLineItem[];
        const sourceLineById = new Map(qLines.map((line) => [line.id, line]));
        const existingDnLines = (existingLines || []) as DocumentLineItem[];
        const coveredSourceIds = new Set<string>();
        const initialLines: DeliveryLine[] = [];

        if (documentId && existingDnLines.length > 0) {
          existingDnLines.forEach((line) => {
            if (isDnSectionMarker(line)) {
              initialLines.push({
                id: line.id,
                item_id: null,
                source: null,
                quantity: 0,
                delivered: 0,
                pending: 0,
                item_name: line.item_name,
                item_sku: null,
                item_type: "product",
                unit: "",
                unit_price: 0,
                price_confirmed: true,
                discount_percent: 0,
                line_note: DN_SECTION_TAG,
                base_quantity: null,
                qty_carton: null,
                carton_unit: null,
                hide_amounts_on_print: false,
                isSectionMarker: true,
              });
              return;
            }
            if (line.source_line_item_id) coveredSourceIds.add(line.source_line_item_id);
            const source = line.source_line_item_id
              ? sourceLineById.get(line.source_line_item_id) || null
              : null;
            const total = source
              ? totals.get(source.id) || { delivered: 0, pending: 0 }
              : { delivered: 0, pending: 0 };
            initialLines.push({
              id: line.id,
              source,
              quantity: round3(Number(line.quantity) || 0),
              delivered: total.delivered,
              pending: total.pending,
              item_name: line.item_name,
              item_id: line.item_id ?? null,
              item_sku: line.item_sku ?? source?.item_sku ?? null,
              item_type: line.item_type || source?.item_type || "product",
              unit: line.unit || source?.unit || "ชิ้น",
              unit_price: Number(line.unit_price) || 0,
              price_confirmed: false,
              discount_percent: Number(line.discount_percent) || 0,
              line_note: line.line_note ?? "",
              base_quantity: line.base_quantity ?? null,
              qty_carton: line.qty_carton ?? null,
              carton_unit: line.carton_unit ?? null,
              hide_amounts_on_print: line.hide_amounts_on_print ?? false,
              isSectionMarker: false,
            });
          });

          qLines.forEach((line) => {
            if (coveredSourceIds.has(line.id)) return;
            const total = totals.get(line.id) || { delivered: 0, pending: 0 };
            const remaining = round3(line.quantity - total.delivered - total.pending);
            if (remaining <= 0) return;
            initialLines.push({
              id: line.id,
              item_id: line.item_id ?? null,
              source: line,
              quantity: remaining,
              delivered: total.delivered,
              pending: total.pending,
              item_name: line.item_name,
              item_sku: line.item_sku,
              item_type: line.item_type,
              unit: line.unit || "ชิ้น",
              unit_price: Number(line.unit_price) || 0,
              price_confirmed: false,
              discount_percent: Number(line.discount_percent) || 0,
              line_note: line.line_note ?? "",
              base_quantity: null,
              qty_carton: line.qty_carton ?? null,
              carton_unit: line.carton_unit ?? null,
              hide_amounts_on_print: false,
              isSectionMarker: false,
            });
          });
          // Legacy single SO header becomes one marker line (forms no longer
          // write dn_so_header — the printed single group is identical).
          const legacyHeader = getLegacyDnHeaderForConversion(
            existingDnLines,
            (existingDoc as Document)?.dn_so_header,
          );
          if (legacyHeader) {
            initialLines.unshift({
              id: crypto.randomUUID(),
              item_id: null,
              source: null,
              quantity: 0,
              delivered: 0,
              pending: 0,
              item_name: legacyHeader,
              item_sku: null,
              item_type: "product",
              unit: "",
              unit_price: 0,
              price_confirmed: true,
              discount_percent: 0,
              line_note: DN_SECTION_TAG,
              base_quantity: null,
              qty_carton: null,
              carton_unit: null,
              hide_amounts_on_print: false,
              isSectionMarker: true,
            });
            setLegacyHeaderConverted(true);
          }
        } else {
          qLines.forEach((line) => {
            const total = totals.get(line.id) || { delivered: 0, pending: 0 };
            const remaining = round3(line.quantity - total.delivered - total.pending);
            initialLines.push({
              id: line.id,
              item_id: line.item_id ?? null,
              source: line,
              quantity: Math.max(0, remaining),
              delivered: total.delivered,
              pending: total.pending,
              item_name: line.item_name,
              item_sku: line.item_sku,
              item_type: line.item_type,
              unit: line.unit || "ชิ้น",
              unit_price: Number(line.unit_price) || 0,
              price_confirmed: false,
              discount_percent: Number(line.discount_percent) || 0,
              line_note: line.line_note ?? "",
              base_quantity: null,
              qty_carton: line.qty_carton ?? null,
              carton_unit: line.carton_unit ?? null,
              hide_amounts_on_print: false,
              isSectionMarker: false,
            });
          });
        }

        if (cancelled) return;
        setQuotation(quote);
        setQuotationLines(qLines);
        setLines(initialLines);
        setExistingDraft(activeDraft);
      } catch (err: any) {
        if (!cancelled) setError(err.message || "โหลดข้อมูลไม่สำเร็จ");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadData();
    return () => {
      cancelled = true;
    };
  }, [documentId, quotationId, userId]);

  const refetchExistingDraft = useCallback(async () => {
    if (!userId || !quotationId) return;
    const { data: draftDoc, error: draftError } = await supabase
      .from("documents")
      .select("id, doc_number")
      .eq("user_id", userId)
      .eq("converted_from_id", quotationId)
      .eq("doc_type", "delivery_note")
      .eq("status", "draft")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (draftError) return;
    setExistingDraft(
      draftDoc && draftDoc.id !== documentId
        ? { id: draftDoc.id, doc_number: draftDoc.doc_number }
        : null,
    );
  }, [documentId, quotationId, userId]);

  const selectedLines = useMemo(
    () => lines.filter((line) => line.quantity > 0 || line.isSectionMarker),
    [lines],
  );

  const overDeliveryLines = useMemo(
    () =>
      lines.filter(
        (line) =>
          line.source &&
          line.quantity > Math.max(0, round3(line.source.quantity - line.delivered - line.pending)),
      ),
    [lines],
  );

  // Live wizard inputs — each step validates only its own requirements.
  const emptyMarkerIds = useMemo(
    () =>
      selectedLines
        .filter((line) => line.isSectionMarker && !line.item_name.trim())
        .map((line) => line.id),
    [selectedLines],
  );
  const itemLineCount = useMemo(
    () => selectedLines.filter((line) => !line.isSectionMarker).length,
    [selectedLines],
  );
  // Unnamed product rows can be saved in this form, so every non-marker line
  // counts as reviewable here (the deal form counts named lines only).
  const pricePendingIds = useMemo(
    () =>
      requirePriceReview
        ? pendingPriceReviewLines(selectedLines, { namedOnly: false }).map((line) => line.id)
        : [],
    [requirePriceReview, selectedLines],
  );
  // Named sections with no deliverable line under them would silently drop off
  // the saved/printed document — block them (same run-splitting as print).
  const emptySectionIds = useMemo(
    () => getDnSectionMarkersWithoutChildren(selectedLines),
    [selectedLines],
  );
  const emptyNamedSections = useMemo(
    () =>
      getDnSectionSummaries(selectedLines).filter((section) =>
        emptySectionIds.has(section.markerId),
      ),
    [selectedLines, emptySectionIds],
  );
  const emptySectionNames = useMemo(
    () => emptyNamedSections.map((section) => section.name),
    [emptyNamedSections],
  );
  const wizardValidation = useMemo(
    () => ({
      requireCustomer: false,
      customerName: quotation?.customer?.name ?? null,
      issueDate,
      itemCount: itemLineCount,
      emptyMarkerCount: emptyMarkerIds.length,
      emptySectionNames,
      pendingPriceReviewCount: pricePendingIds.length,
      amountDisplay,
    }),
    [
      quotation?.customer?.name,
      issueDate,
      itemLineCount,
      emptyMarkerIds.length,
      emptySectionNames,
      pricePendingIds.length,
      amountDisplay,
    ],
  );
  const allRequiredStepsValid = ([1, 2, 3] as DnWizardStep[]).every(
    (current) => validateDnWizardStep(current, wizardValidation).ok,
  );

  // Line currently open in the editor modal (null = closed).
  const editingLine =
    editingLineId != null ? (lines.find((item) => item.id === editingLineId) ?? null) : null;
  const editingRemaining =
    editingLine?.source != null
      ? round3(editingLine.source.quantity - editingLine.delivered - editingLine.pending)
      : null;
  const editingOver =
    editingLine != null &&
    editingRemaining != null &&
    editingLine.quantity > Math.max(0, editingRemaining);

  // Last-price hints (เคยขาย…) per catalog line — same rule as the deal form,
  // via the shared hook. Independent of the DN price-review setting.
  const priceHints = usePriceHints({
    userId,
    customerId: quotation?.customer_id ?? null,
    itemIds: lines.map((line) => line.item_id),
    excludeDocumentId: documentId || null,
  });

  /** "Sold to this customer before at ฿x — use this price" shortcut. */
  const renderPriceHint = (line: DeliveryLine) => {
    const hintKey = priceHintKey(line.item_id, quotation?.customer_id ?? null);
    const priceHint = hintKey ? (priceHints[hintKey] ?? null) : null;
    if (!priceHint) return null;
    return (
      <PriceHint
        hint={priceHint}
        currentPrice={line.unit_price}
        confirmsPrice={requirePriceReview}
        onApply={() => updateLine(line.id, { unit_price: priceHint.price, price_confirmed: true })}
      />
    );
  };

  const handleSaveAndAddAnother = () => {
    const savedId = editingLineId;
    if (savedId) newLineIdsRef.current.delete(savedId);
    lineEditSnapshotRef.current = null;
    const sectionAnchor = lineEditorSectionAnchorRef.current;
    openLineEditor(addCustomLine(sectionAnchor), sectionAnchor);
  };

  // Header progress: how much of the quotation is already delivered + this round.
  const deliveryProgress = useMemo(() => {
    let quoted = 0;
    let delivered = 0;
    let thisRound = 0;
    for (const line of lines) {
      if (line.isSectionMarker || !line.source) continue;
      quoted = round3(quoted + Number(line.source.quantity || 0));
      delivered = round3(delivered + line.delivered);
      thisRound = round3(thisRound + (line.quantity > 0 ? line.quantity : 0));
    }
    return { quoted, delivered, thisRound };
  }, [lines]);

  const visibleLines = useMemo(() => {
    if (!hideCompleted) return lines;
    return lines.filter((line) => {
      if (line.isSectionMarker) return true;
      const remaining = line.source
        ? round3(line.source.quantity - line.delivered - line.pending)
        : null;
      // Keep lines with anything left to do, anything typed, or price-review pending.
      if (line.quantity > 0) return true;
      if (remaining == null) return true;
      return remaining > 0;
    });
  }, [hideCompleted, lines]);

  const hiddenCompletedCount = lines.length - visibleLines.length;
  const zeroQtyLineCount = useMemo(
    () => lines.filter((line) => !line.isSectionMarker && line.quantity === 0).length,
    [lines],
  );
  // Lines the "hide completed" filter can actually hide: sourced lines with
  // nothing left to deliver and a zero send quantity.
  const completedLineCount = useMemo(
    () =>
      lines.filter((line) => {
        if (line.isSectionMarker || line.quantity > 0 || !line.source) return false;
        return round3(line.source.quantity - line.delivered - line.pending) <= 0;
      }).length,
    [lines],
  );
  // Display sections mirror the print run-splitting; saved payload stays flat.
  const displayBlocks = useMemo(() => deriveDnDisplayBlocks(visibleLines), [visibleLines]);
  const namedSections = useMemo(() => getDnSectionSummaries(lines), [lines]);
  const deliverableSectionCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const block of deriveDnDisplayBlocks(selectedLines)) {
      if (block.kind === "section") counts.set(block.marker.id, block.items.length);
    }
    return counts;
  }, [selectedLines]);
  const duplicateSectionNames = useMemo(() => getDnDuplicateSectionMarkers(lines), [lines]);
  const lineSectionMarkerIds = useMemo(() => getDnLineSectionMarkerIds(lines), [lines]);

  const tax = useMemo(() => {
    return calculateTax(
      selectedLines
        .filter((line) => !line.isSectionMarker)
        .map((line) => ({
          unit_price: line.unit_price,
          quantity: line.quantity,
          discount_percent: line.discount_percent || 0,
        })),
      quotation?.vat_registered ?? false,
      quotation?.vat_rate ?? 7,
      quotation?.wht_rate ?? 0,
      { discountPercent: 0 },
    );
  }, [quotation?.vat_rate, quotation?.vat_registered, quotation?.wht_rate, selectedLines]);

  // Form badges mirror the printed G / G.j hierarchy whenever grouping is on.
  const lineNumbers = useMemo(() => getDnSectionDisplayNumbers(lines), [lines]);

  const moveLine = (lineId: string, direction: "up" | "down") => {
    setStepError(null);
    setSaveError("");
    setLines((current) => moveLineInList(current, lineId, direction));
  };

  const updateQuantity = (lineId: string, value: string) => {
    setStepError(null);
    setSaveError("");
    const nextQty = Number(value);
    setLines((current) =>
      current.map((line) =>
        line.id === lineId
          ? { ...line, quantity: Number.isFinite(nextQty) ? Math.max(0, round3(nextQty)) : 0 }
          : line,
      ),
    );
  };

  const setQuantityToRemaining = (lineId: string) => {
    setStepError(null);
    setSaveError("");
    setLines((current) =>
      current.map((line) => {
        if (line.id !== lineId || !line.source) return line;
        const remaining = round3(line.source.quantity - line.delivered - line.pending);
        return { ...line, quantity: Math.max(0, remaining) };
      }),
    );
  };

  const fillAllRemaining = () => {
    setStepError(null);
    setSaveError("");
    setLines((current) =>
      current.map((line) => {
        if (line.isSectionMarker || !line.source) return line;
        const remaining = round3(line.source.quantity - line.delivered - line.pending);
        return { ...line, quantity: Math.max(0, remaining) };
      }),
    );
  };

  const clearZeroLines = () => {
    setStepError(null);
    setSaveError("");
    setLines((current) =>
      current.filter((line) => {
        if (line.isSectionMarker) return true;
        if (line.quantity > 0) return true;
        // Keep sourced lines that still have anything remaining to deliver.
        if (line.source) {
          return round3(line.source.quantity - line.delivered - line.pending) > 0;
        }
        // Keep custom lines only when the user typed a name.
        return line.item_name.trim() !== "";
      }),
    );
  };

  const updateLine = (lineId: string, patch: Partial<DeliveryLine>) => {
    setStepError(null);
    setSaveError("");
    setLines((current) =>
      current.map((line) => (line.id === lineId ? { ...line, ...patch } : line)),
    );
  };

  /** Rename typing for marker lines — blank↔named swaps the row container, so
   * keep focus/caret in the same heading input across that transition. */
  const handleSectionNameChange = (lineId: string, value: string) => {
    const previous = lines.find((line) => line.id === lineId);
    updateLine(lineId, { item_name: value });
    if (previous && !previous.item_name.trim() !== !value.trim()) {
      refocusLineInput(lineId);
    }
  };

  const focusDnSection = (markerId: string) => {
    window.setTimeout(() => {
      const section = document.getElementById(`dn-section-${markerId}`);
      if (!section) return;
      section.scrollIntoView({ behavior: "smooth", block: "center" });
      section.focus({ preventScroll: true });
    }, 40);
  };

  const focusValidationIssue = (
    code: Parameters<typeof getDnValidationFocusKind>[0],
    stepAtFailure: DnWizardStep,
  ) => {
    const kind = getDnValidationFocusKind(code);
    if (kind === "section" && emptyNamedSections[0]) {
      focusDnSection(emptyNamedSections[0].markerId);
      return;
    }
    if (kind === "editor") return;
    if (kind === "field") {
      focusDomId(stepAtFailure === 3 ? "dn-step-print" : "dn-step-date");
      return;
    }
    focusDomId("dn-step-error");
  };

  /** Move an item line into a named SO section or out to the ungrouped area. */
  const moveItemToSection = (lineId: string, target: DnSectionMoveTarget) => {
    setStepError(null);
    setSaveError("");
    setLines((current) => moveDnLineToSection(current, lineId, target) ?? current);
    focusLineRow(lineId);
  };

  /** Reorder a whole named SO section (marker + following item lines). */
  const moveSectionBlock = (markerId: string, direction: "up" | "down") => {
    setStepError(null);
    setSaveError("");
    setLines((current) => moveDnSection(current, markerId, direction) ?? current);
    window.setTimeout(() => {
      const section = document.getElementById(`dn-section-${markerId}`);
      if (section instanceof HTMLElement) section.focus({ preventScroll: true });
    }, 20);
  };

  /** Apply a catalog item to a line (dropdown pick or exact-name typing).
   * The price always needs a fresh look — catalog prices are never auto-confirmed. */
  const applyCatalogItem = (lineId: string, catalogItem: Item) => {
    updateLine(lineId, {
      item_name: catalogItem.name,
      item_id: catalogItem.id,
      item_sku: catalogItem.sku ?? null,
      item_type: catalogItem.item_type,
      unit: catalogItem.base_unit || "ชิ้น",
      unit_price: Number(catalogItem.unit_price) || 0,
      price_confirmed: false,
    });
  };

  /** Name typing with exact-match catalog linking (mirrors the deal form). */
  const handleLineNameChange = (lineId: string, value: string) => {
    const name = value.trim();
    const match = name
      ? catalogItems.find((item) => item.name.toLowerCase() === name.toLowerCase())
      : undefined;
    if (match) {
      applyCatalogItem(lineId, match);
      updateLine(lineId, { item_name: value });
      return;
    }
    updateLine(lineId, { item_name: value, item_id: null, item_sku: null, price_confirmed: false });
  };

  const createCatalogItem = async (
    lineId: string,
    input: {
      name: string;
      unit_price: number;
      base_unit: string;
      item_type: "product" | "service";
    },
  ) => {
    const created = await addCatalogItem(input);
    applyCatalogItem(lineId, created);
    return created;
  };

  const openLineEditor = (lineId: string, sectionAnchor: string | null = null) => {
    lineEditorSectionAnchorRef.current = sectionAnchor;
    setEditingLineId(lineId);
  };

  /** Create a blank item line (inside the anchored section when provided) and
   * return its id — the caller opens the editor modal. */
  const addCustomLine = (sectionMarkerId: string | null = null) => {
    setStepError(null);
    setSaveError("");
    const line = blankDeliveryLine();
    newLineIdsRef.current.add(line.id);
    setLines((current) => insertDnLineIntoSection(current, line, sectionMarkerId));
    return line.id;
  };

  /** Open the add-SO-heading panel (nothing is inserted until confirmed). */
  const addSectionMarker = () => {
    setStepError(null);
    setSaveError("");
    setSectionHeadingPanel({ mode: "add" });
  };

  /** Open the panel to insert a heading directly above a line. */
  const insertSectionMarkerAbove = (lineId: string) => {
    setStepError(null);
    setSaveError("");
    setSectionHeadingPanel({ mode: "insert-above", lineId });
  };

  const confirmSectionHeading = (value: string) => {
    const heading = normalizeDnSectionHeading(value);
    const request = sectionHeadingPanel;
    if (!heading || !request) return;
    const marker = deliverySectionMarker(heading);
    const result = insertDnNamedSectionMarker(lines, marker, request);
    if (!result.inserted) return;
    setSectionHeadingPanel(null);
    setStepError(null);
    setSaveError("");
    setLines(result.lines);
    focusDnSection(marker.id);
  };

  /** Append a blank item at the end of a marker's section, opened in the editor modal. */
  const addItemToSection = (markerId: string) => {
    setStepError(null);
    setSaveError("");
    const line = blankDeliveryLine();
    newLineIdsRef.current.add(line.id);
    setLines((current) => insertDnLineIntoSection(current, line, markerId));
    openLineEditor(line.id, markerId);
  };

  /** Delete an SO heading (named or blank): its following items move to the
   * ungrouped area instead of falling under a previous SO. */
  const removeSectionMarker = (markerId: string) => {
    setStepError(null);
    setSaveError("");
    if (lineEditorSectionAnchorRef.current === markerId) {
      lineEditorSectionAnchorRef.current = null;
    }
    setEditingLineId((current) => (current === markerId ? null : current));
    setLines((current) => removeDnSectionMarker(current, markerId) ?? current);
  };

  const removeLine = (lineId: string) => {
    setStepError(null);
    setSaveError("");
    newLineIdsRef.current.delete(lineId);
    if (lineEditSnapshotRef.current?.id === lineId) lineEditSnapshotRef.current = null;
    if (lineEditorSectionAnchorRef.current === lineId) {
      lineEditorSectionAnchorRef.current = null;
    }
    setEditingLineId((current) => (current === lineId ? null : current));
    setLines((current) => removeLineFromList(current, lineId));
  };

  /** Save from the editor: keep the live draft edits, promote a new line to an
   * existing one, and close. */
  const handleEditorSave = () => {
    const id = editingLineId;
    if (id) newLineIdsRef.current.delete(id);
    lineEditSnapshotRef.current = null;
    lineEditorSectionAnchorRef.current = null;
    setStepError(null);
    setSaveError("");
    setEditingLineId(null);
  };

  /** Cancel/close the editor: discard draft edits; drop a new line that
   * started blank. */
  const closeEditor = () => {
    setStepError(null);
    setSaveError("");
    const id = editingLineId;
    const snapshot = lineEditSnapshotRef.current;
    lineEditSnapshotRef.current = null;
    lineEditorSectionAnchorRef.current = null;
    setEditingLineId(null);
    if (!id) return;
    const isNewLine = newLineIdsRef.current.has(id);
    const baseline = snapshot && snapshot.id === id ? snapshot.line : null;
    if (isNewLine && (!baseline || !baseline.item_name.trim())) {
      newLineIdsRef.current.delete(id);
      setLines((current) => current.filter((item) => item.id !== id));
      return;
    }
    if (baseline) {
      setLines((current) =>
        current.map((item) => (item.id === id ? { ...baseline } : item)),
      );
    }
  };

  const handleWizardNext = () => {
    const result = validateDnWizardStep(step, wizardValidation);
    if (!result.ok) {
      setStepError(result.error);
      if (result.code === "empty-section" || (step === 2 && emptyNamedSections.length > 0)) {
        setSectionWarningAttempted(true);
      }
      if (result.code === "print-mode") setAmountDisplaySubmitAttempted(true);
      if (result.code === "price-review" && pricePendingIds.length > 0) {
        setStepError(`กรุณายืนยันราคาอีก ${pricePendingIds.length} รายการก่อนไปขั้นตอนถัดไป`);
        openLineEditor(pricePendingIds[0]);
      }
      focusValidationIssue(result.code, step);
      return;
    }
    setStepError(null);
    if (step === 2) closeEditor();
    setStep((current) => adjacentDnWizardStep(current, "next"));
  };

  const handleWizardBack = () => {
    if (step === 2) closeEditor();
    setStepError(null);
    setStep((current) => adjacentDnWizardStep(current, "back"));
  };

  /** Jump back from the review summary's แก้ไข buttons. */
  const goToStep = (next: DnWizardStep) => {
    if (step === 2) closeEditor();
    setStepError(null);
    setStep(next);
  };

  /** Open an accordion step; future steps validate every earlier step first. */
  const handleStepOpen = (target: DnWizardStep) => {
    if (target === step) return;
    const result = navigateDnWizardStep(step, target, wizardValidation);
    if (!result.ok) {
      setStepError(result.error);
      if (result.code === "empty-section" || (result.step === 2 && emptyNamedSections.length > 0)) {
        setSectionWarningAttempted(true);
      }
      if (result.code === "print-mode") setAmountDisplaySubmitAttempted(true);
      if (result.code === "price-review" && pricePendingIds.length > 0) {
        setStepError(`กรุณายืนยันราคาอีก ${pricePendingIds.length} รายการก่อนไปขั้นตอนถัดไป`);
        openLineEditor(pricePendingIds[0]);
      }
      if (result.step !== step) {
        if (step === 2) closeEditor();
        setStep(result.step);
      }
      focusValidationIssue(result.code, result.step);
      return;
    }
    setStepError(null);
    if (step === 2 && result.step !== 2) closeEditor();
    setStep(result.step);
  };

  const handleSave = async () => {
    if (!quotation || !userId || selectedLines.length === 0) return;
    setSaveError("");
    setStepError(null);
    if (emptyNamedSections.length > 0) setSectionWarningAttempted(true);
    // No-default date: the officer must pick explicitly.
    if (!issueDate || !isValidIsoDate(issueDate)) {
      setStep(1);
      setStepError("กรุณาเลือกวันที่ส่งของ");
      focusDomId("dn-step-date");
      return;
    }
    // Section markers carry no goods — they still need their header text,
    // and a DN of markers alone is not a delivery.
    if (!selectedLines.some((line) => !line.isSectionMarker)) {
      setStep(2);
      setStepError("กรุณาเพิ่มรายการสินค้าอย่างน้อย 1 รายการ");
      focusDomId("dn-step-error");
      return;
    }
    if (selectedLines.some((line) => line.isSectionMarker && !line.item_name.trim())) {
      const firstEmpty = selectedLines.find(
        (line) => line.isSectionMarker && !line.item_name.trim(),
      );
      setStep(2);
      setStepError("กรุณาระบุเลข SO หรือชื่อหัวข้อให้ครบทุกหัวข้อ");
      if (firstEmpty) openLineEditor(firstEmpty.id);
      return;
    }
    // Named SO headings with zero item lines under them would silently vanish
    // from the saved/printed note — surface the section instead of dropping it.
    if (emptyNamedSections.length > 0) {
      setStep(2);
      setStepError(DN_WIZARD_ERRORS.emptySection(emptyNamedSections[0].name));
      setSectionWarningAttempted(true);
      focusDnSection(emptyNamedSections[0].markerId);
      return;
    }
    // Required print mode — never pre-selected, the officer picks every time.
    if (amountDisplay == null) {
      setAmountDisplaySubmitAttempted(true);
      setStep(3);
      setStepError("กรุณาเลือกรูปแบบใบส่งของก่อนบันทึก");
      focusDomId("dn-step-print");
      return;
    }
    // Mandatory price review (opt-in): block save until every line price
    // is confirmed. Blank-form DNs carry no prices — exempt.
    // Section markers carry no price — exempt.
    if (requirePriceReview) {
      const pending = pendingPriceReviewLines(selectedLines, { namedOnly: false });
      if (pending.length > 0) {
        setStep(2);
        setStepError(`กรุณายืนยันราคาทุกรายการก่อนบันทึกใบส่งของ (เหลือ ${pending.length} รายการ)`);
        // Open the first pending line in the editor so the confirm control is visible.
        openLineEditor(pending[0].id);
        return;
      }
    }
    setSaving(true);
    setSaveError("");

    let createdDocId: string | null = null;

    try {
      const docNumber = await resolveDocNumber(
        userId,
        "delivery_note",
        issueDate,
        docNumberOverride,
        documentId,
      );
      const docPayload = {
        user_id: userId,
        deal_id: quotation.deal_id,
        customer_id: quotation.customer_id,
        doc_type: "delivery_note",
        doc_number: docNumber,
        status: "draft" as DocumentStatus,
        issue_date: issueDate,
        vat_registered: quotation.vat_registered,
        vat_rate: quotation.vat_rate,
        wht_rate: quotation.wht_rate,
        discount_percent: 0,
        discount_amount: tax.discountAmount,
        subtotal: tax.subtotal,
        vat_amount: 0,
        total_amount: tax.total,
        wht_amount: 0,
        net_payable: tax.total,
        note: note || null,
        customer_po_number: customerPo.trim() || null,
        task_name: taskName.trim() || null,
        // Grouping lives on section-marker lines now — always clear the
        // legacy single header (kept in the column for old reprints only).
        dn_so_header: null,
        hide_amounts_on_print: hideAmountsOnPrint,
        is_blank_form: isBlankForm,
        show_full_totals:
          documentId && frozenShowFullTotals.current != null
            ? frozenShowFullTotals.current
            : clientProfile?.delivery_note_show_full_totals === true,
        converted_from_id: quotation.id,
      };

      let deliveryNoteId = documentId || "";
      if (documentId) {
        const { error: docError } = await supabase
          .from("documents")
          .update(docPayload)
          .eq("id", documentId)
          .eq("user_id", userId)
          .eq("status", "draft");

        if (docError) throw docError;
        const { error: deleteLinesError } = await supabase
          .from("document_line_items")
          .delete()
          .eq("document_id", documentId);
        if (deleteLinesError) throw deleteLinesError;
      } else {
        const { data: deliveryNote, error: docError } = await supabase
          .from("documents")
          .insert(docPayload)
          .select("*")
          .single();

        if (docError || !deliveryNote) throw docError || new Error("สร้างใบส่งของไม่สำเร็จ");
        deliveryNoteId = deliveryNote.id;
        createdDocId = deliveryNote.id;
      }

      const lineRecords = selectedLines.map((line, index) => {
        if (line.isSectionMarker) {
          return {
            document_id: deliveryNoteId,
            user_id: userId,
            item_id: null,
            item_name: line.item_name.trim(),
            line_note: DN_SECTION_TAG,
            item_sku: null,
            item_type: "product",
            unit: "",
            unit_price: 0,
            quantity: 0,
            base_quantity: null,
            discount_percent: 0,
            discount_amount: 0,
            qty_carton: null,
            carton_unit: null,
            line_total: 0,
            source_document_id: null,
            source_line_item_id: null,
            source_delivered_qty: null,
            source_unit_price: null,
            hide_amounts_on_print: false,
            sort_order: index,
          };
        }
        const calc = calculateLineAmounts({
          unit_price: line.unit_price,
          quantity: line.quantity,
          discount_percent: line.discount_percent,
        });

        // Carton lines: the paper shows cartons, stock moves in pieces
        // (shared rule — see src/lib/documentLine.ts). The factor lives on the
        // catalog item; `line.qty_carton` is the carton count, not the factor.
        const cartonItem = line.item_id
          ? catalogItems.find((item) => item.id === line.item_id)
          : null;
        const carton =
          cartonItem?.carton_unit && Number(cartonItem.qty_per_carton) > 0
            ? cartonSaveQuantities({
                quantity: line.quantity,
                unit: line.unit,
                cartonUnit: cartonItem.carton_unit,
                qtyPerCarton: Number(cartonItem.qty_per_carton),
              })
            : null;

        return {
          document_id: deliveryNoteId,
          user_id: userId,
          item_id: line.item_id ?? line.source?.item_id ?? null,
          item_name: line.item_name,
          line_note: line.line_note.trim() || null,
          item_sku: line.item_sku,
          item_type: line.item_type,
          unit: line.unit,
          unit_price: line.unit_price,
          quantity: line.quantity,
          base_quantity: carton
            ? carton.baseQuantity
            : line.source
              ? getBaseQuantity(line.source, line.quantity)
              : line.base_quantity,
          discount_percent: line.discount_percent,
          discount_amount: calc.discountAmount,
          qty_carton: carton
            ? carton.qtyCarton
            : line.source
              ? line.source.qty_carton
                ? line.quantity
                : null
              : line.qty_carton,
          carton_unit: carton ? carton.cartonUnit : (line.source?.carton_unit ?? line.carton_unit),
          line_total: calc.lineTotal,
          source_document_id: line.source ? quotation.id : null,
          source_line_item_id: line.source ? line.source.id : null,
          source_delivered_qty: line.source ? Number(line.source.quantity) || 0 : null,
          source_unit_price: line.source ? Number(line.source.unit_price) || 0 : null,
          hide_amounts_on_print: line.hide_amounts_on_print,
          sort_order: index,
        };
      });

      const { error: lineError } = await supabase.from("document_line_items").insert(lineRecords);
      if (lineError) throw lineError;

      toast.success(documentId ? "บันทึกร่างใบส่งของแล้ว" : "สร้างใบส่งของจากใบเสนอราคาแล้ว");
      // New delivery notes ship finalized — pre-warm. Draft edits stay lazy.
      if (!documentId) warmPdfAfterFinalize(deliveryNoteId);
      if (quotation.deal_id) navigate(`/deals/${quotation.deal_id}`);
      else navigate(`/documents/${deliveryNoteId}`);
    } catch (err: any) {
      if (createdDocId) {
        await supabase.from("documents").delete().eq("id", createdDocId);
      }
      if (err?.code === "23505") {
        const message = "มีร่างใบส่งของสำหรับใบเสนอราคานี้อยู่แล้ว";
        setSaveError(message);
        toast.error(message);
        refetchExistingDraft();
        return;
      }
      setSaveError(err.message || "เกิดข้อผิดพลาด");
      toast.error(err.message || "เกิดข้อผิดพลาด");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <AppShell title={isEditing ? "แก้ไขร่างใบส่งของ" : "ออกใบส่งของจากใบเสนอราคา"} showBack>
        <Spinner />
      </AppShell>
    );
  }

  if (error || !quotation) {
    return (
      <AppShell title={isEditing ? "แก้ไขร่างใบส่งของ" : "ออกใบส่งของจากใบเสนอราคา"} showBack>
        <div className="py-12 text-center text-body text-danger-text">
          {error || "ไม่พบใบเสนอราคา"}
        </div>
      </AppShell>
    );
  }

  if (quotationLines.length === 0) {
    return (
      <AppShell title={isEditing ? "แก้ไขร่างใบส่งของ" : "ออกใบส่งของจากใบเสนอราคา"} showBack>
        <EmptyState
          title="ใบเสนอราคานี้ไม่มีรายการสินค้า"
          description="เพิ่มรายการในใบเสนอราคาก่อนสร้างใบส่งของ"
        />
      </AppShell>
    );
  }

  const issueWeekday =
    issueDate && isValidIsoDate(issueDate)
      ? new Date(`${issueDate}T00:00:00`).toLocaleDateString("th-TH", { weekday: "long" })
      : "";
  const headerTitle = isEditing ? "แก้ไขร่างใบส่งของ" : "ออกใบส่งของ";
  const dnPreviewCustomer = quotation.customer ?? null;
  const canOpenDnPreview = Boolean(
    clientProfile &&
      dnPreviewCustomer &&
      amountDisplay &&
      issueDate &&
      isValidIsoDate(issueDate) &&
      itemLineCount > 0,
  );
  const amountDisplayTitle = amountDisplay
    ? DN_AMOUNT_DISPLAY_COPY[amountDisplay].title
    : "ยังไม่ได้เลือก";
  const step1Done = validateDnWizardStep(1, wizardValidation).ok;
  const step2Done = validateDnWizardStep(2, wizardValidation).ok;
  const step3Done = validateDnWizardStep(3, wizardValidation).ok;
  const customerSummaryLabel = quotation.customer?.name || "ยังไม่เลือก";
  const dateSummaryLabel =
    issueDate && isValidIsoDate(issueDate) ? docDate.date(issueDate) : "ยังไม่เลือก";
  const step1Summary = `${customerSummaryLabel} · ${dateSummaryLabel}`;
  const step2Summary = `${itemLineCount} รายการ${
    namedSections.length > 0 ? ` · ${namedSections.length} หัวข้อ SO` : ""
  }`;
  const step3Summary = amountDisplay
    ? DN_AMOUNT_DISPLAY_COPY[amountDisplay].title
    : "ยังไม่เลือก";
  const step4Summary = `${customerSummaryLabel} · ${itemLineCount} รายการ`;

  const sectionMoveFor = (line: DeliveryLine) => ({
    sections: namedSections.map((section) => ({
      markerId: section.markerId,
      name: section.name,
    })),
    currentMarkerId: lineSectionMarkerIds.get(line.id) ?? null,
    onMove: (targetMarkerId: string | null) =>
      moveItemToSection(
        line.id,
        targetMarkerId == null
          ? { kind: "ungrouped" }
          : { kind: "section", markerId: targetMarkerId },
      ),
  });

  const markerRowFields = (line: DeliveryLine) => {
    const index = lines.findIndex((item) => item.id === line.id);
    const markerNumber = lineNumbers.get(line.id);
    return (
      <DnSectionMarkerRow
        value={line.item_name}
        onChange={(value) => handleSectionNameChange(line.id, value)}
        onRemove={() => removeSectionMarker(line.id)}
        onMoveUp={() => moveLine(line.id, "up")}
        onMoveDown={() => moveLine(line.id, "down")}
        canMoveUp={index > 0}
        canMoveDown={index < lines.length - 1}
        warnEmpty={emptySectionIds.has(line.id) && sectionWarningAttempted}
        sectionNumber={markerNumber ?? undefined}
        itemCount={countSectionItems(lines, line.id)}
        onAddItem={() => addItemToSection(line.id)}
      />
    );
  };

  const renderDesktopMarkerRow = (line: DeliveryLine) => (
    <tr key={line.id} id={`dn-line-${line.id}`} tabIndex={-1} className="focus:outline-none">
      <td colSpan={7} className="px-3 py-2">
        {markerRowFields(line)}
      </td>
    </tr>
  );

  const renderDesktopItemRow = (line: DeliveryLine) => {
    const index = lines.findIndex((item) => item.id === line.id);
    const remaining = line.source
      ? round3(line.source.quantity - line.delivered - line.pending)
      : null;
    const fullTarget = remaining != null ? Math.max(0, remaining) : null;
    const over = remaining !== null && line.quantity > Math.max(0, remaining);
    const lineCalc = calculateLineAmounts({
      unit_price: line.unit_price,
      quantity: line.quantity,
      discount_percent: line.discount_percent,
    });
    const done = line.quantity > 0;
    const needsPrice = requirePriceReview && !line.price_confirmed;
    const openEditor = () => openLineEditor(line.id);

    return (
      <tr
        key={line.id}
        id={`dn-line-${line.id}`}
        tabIndex={-1}
        className="focus:outline-none"
      >
        <td className="min-w-0 px-3 py-2 align-top">
          <div className="flex items-start gap-2">
            <span
              className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-label font-semibold leading-none ${
                done
                  ? "border-success-border bg-paid-bg text-paid-text"
                  : "border-primary-border bg-primary-soft text-primary"
              }`}
              title={done ? "ใส่จำนวนแล้ว" : "ยังไม่ได้ใส่จำนวน"}
            >
              {done ? (
                <Check className="h-3 w-3" />
              ) : (
                (lineNumbers.get(line.id) ?? index + 1)
              )}
            </span>
            <div className="min-w-0 flex-1">
              <button
                type="button"
                onClick={openEditor}
                title="แก้ไขรายการ"
                className="block min-w-0 text-left"
              >
                <span className="block text-body font-medium text-ink-900">
                  {line.item_name || (
                    <span className="font-normal text-ink-400">
                      ยังไม่ระบุชื่อ — แตะเพื่อเพิ่ม
                    </span>
                  )}
                </span>
              </button>
              {line.source?.item_sku && (
                <span className="block text-label text-ink-500">
                  SKU: {line.source.item_sku}
                </span>
              )}
              {line.line_note.trim() && (
                <span className="block line-clamp-2 text-label text-ink-500">
                  {line.line_note}
                </span>
              )}
              {over && (
                <button
                  type="button"
                  onClick={openEditor}
                  className="mt-0.5 block text-left text-label font-medium text-warning-text"
                >
                  เกินคงเหลือ{" "}
                  {formatQty(round3(line.quantity - Math.max(0, remaining!)))}{" "}
                  {line.unit} — ตรวจสอบก่อนส่ง
                </button>
              )}
              {needsPrice && (
                <button
                  type="button"
                  onClick={openEditor}
                  className="mt-0.5 block text-left text-label font-medium text-warning-text"
                >
                  รอการยืนยันราคา — แตะเพื่อยืนยัน
                </button>
              )}
              {line.hide_amounts_on_print && (
                <span className="mt-0.5 block text-label text-ink-400">
                  ซ่อนราคาใน PDF
                </span>
              )}
            </div>
          </div>
        </td>
        <td className="px-2 py-2 align-top">
          <div className="flex items-center justify-end gap-1.5">
            <NumericInput
              bare
              ariaLabel={`จำนวนส่ง ${line.item_name || `รายการที่ ${index + 1}`}`}
              value={line.quantity}
              maxFractionDigits={3}
              onValueChange={(next) => updateQuantity(line.id, String(next))}
              className="min-h-11 w-20 rounded-control border border-card-border bg-white px-2 py-1 text-right text-body tabular-nums text-ink-900 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 md:min-h-0"
            />
            {fullTarget != null && fullTarget > 0 && (
              <button
                type="button"
                onClick={() => setQuantityToRemaining(line.id)}
                disabled={line.quantity === fullTarget}
                title={`ใส่คงเหลือทั้งหมด ${formatQty(fullTarget)} ${line.unit}`.trim()}
                className={`rounded-control border px-2 py-1 text-label font-medium transition-colors ${
                  line.quantity === fullTarget
                    ? "cursor-default border-card-border bg-white text-ink-300"
                    : "border-primary-border bg-primary-soft text-primary-deep hover:bg-primary-soft/70"
                }`}
              >
                เต็ม
              </button>
            )}
          </div>
          {remaining != null && (
            <div className="mt-0.5 text-right text-label text-ink-500">
              คงเหลือ {formatQty(Math.max(0, remaining))}
            </div>
          )}
        </td>
        <td className="whitespace-nowrap px-2 py-2 align-top text-ink-600">
          {line.unit || "—"}
        </td>
        <td className="whitespace-nowrap px-2 py-2 text-right align-top tabular-nums text-ink-700">
          ฿{formatCurrency(line.unit_price)}
        </td>
        <td className="whitespace-nowrap px-2 py-2 text-right align-top tabular-nums text-ink-600">
          {line.discount_percent ? `${formatQty(line.discount_percent)}%` : "—"}
        </td>
        <td className="whitespace-nowrap px-2 py-2 text-right align-top font-medium tabular-nums text-ink-900">
          ฿{formatCurrency(lineCalc.lineTotal)}
        </td>
        <td className="px-2 py-2 align-top">
          <div className="flex justify-end">
            <DnLineRowActions
              itemName={line.item_name}
              position={index + 1}
              canMoveUp={index > 0}
              canMoveDown={index < lines.length - 1}
              onEdit={openEditor}
              onPriceHistory={
                line.item_id
                  ? () => setPriceHistoryLineId(line.id)
                  : undefined
              }
              onInsertSectionAbove={() => insertSectionMarkerAbove(line.id)}
              sectionMove={sectionMoveFor(line)}
              onMoveUp={() => moveLine(line.id, "up")}
              onMoveDown={() => moveLine(line.id, "down")}
              onDelete={() => removeLine(line.id)}
            />
          </div>
        </td>
      </tr>
    );
  };

  const renderMobileMarkerRow = (line: DeliveryLine) => (
    <div key={line.id} id={`dn-line-${line.id}`} tabIndex={-1} className="focus:outline-none">
      {markerRowFields(line)}
    </div>
  );

  const renderMobileItemCard = (line: DeliveryLine) => {
    const index = lines.findIndex((item) => item.id === line.id);
    const remaining = line.source
      ? round3(line.source.quantity - line.delivered - line.pending)
      : null;
    const fullTarget = remaining != null ? Math.max(0, remaining) : null;
    const over = remaining !== null && line.quantity > Math.max(0, remaining);
    const lineCalc = calculateLineAmounts({
      unit_price: line.unit_price,
      quantity: line.quantity,
      discount_percent: line.discount_percent,
    });
    const needsPrice = requirePriceReview && !line.price_confirmed;
    const openEditor = () => openLineEditor(line.id);
    return (
      <div
        key={line.id}
        id={`dn-line-${line.id}`}
        tabIndex={-1}
        className="rounded-card border border-card-border bg-white p-3 focus:outline-none"
      >
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <button
              type="button"
              onClick={openEditor}
              className="block min-w-0 text-left"
            >
              <span className="block text-body font-medium text-ink-900">
                {line.item_name || (
                  <span className="font-normal text-ink-400">
                    ยังไม่ระบุชื่อ — แตะเพื่อเพิ่ม
                  </span>
                )}
              </span>
            </button>
            <div className="mt-0.5 text-label text-ink-500">
              {remaining != null
                ? `คงเหลือ ${formatQty(Math.max(0, remaining))} ${line.unit || ""}`.trim()
                : line.unit || "—"}
            </div>
            {line.line_note.trim() && (
              <div className="line-clamp-2 text-label text-ink-500">
                {line.line_note}
              </div>
            )}
          </div>
          <DnLineRowActions
            itemName={line.item_name}
            position={index + 1}
            canMoveUp={index > 0}
            canMoveDown={index < lines.length - 1}
            onEdit={openEditor}
            onPriceHistory={
              line.item_id ? () => setPriceHistoryLineId(line.id) : undefined
            }
            onInsertSectionAbove={() => insertSectionMarkerAbove(line.id)}
            sectionMove={sectionMoveFor(line)}
            onMoveUp={() => moveLine(line.id, "up")}
            onMoveDown={() => moveLine(line.id, "down")}
            onDelete={() => removeLine(line.id)}
          />
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-2">
          <NumericInput
            bare
            ariaLabel={`จำนวนส่ง ${line.item_name || `รายการที่ ${index + 1}`}`}
            value={line.quantity}
            maxFractionDigits={3}
            onValueChange={(next) => updateQuantity(line.id, String(next))}
            className="min-h-11 w-24 rounded-control border border-card-border bg-white px-3 py-2 text-right text-body tabular-nums text-ink-900 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 md:min-h-0"
          />
          <span className="text-label text-ink-500">{line.unit || "—"}</span>
          {fullTarget != null && fullTarget > 0 && (
            <button
              type="button"
              onClick={() => setQuantityToRemaining(line.id)}
              disabled={line.quantity === fullTarget}
              title={`ใส่คงเหลือทั้งหมด ${formatQty(fullTarget)} ${line.unit}`.trim()}
              className={`min-h-11 rounded-control border px-3 py-2 text-label font-medium transition-colors ${
                line.quantity === fullTarget
                  ? "cursor-default border-card-border bg-white text-ink-300"
                  : "border-primary-border bg-primary-soft text-primary-deep hover:bg-primary-soft/70"
              }`}
            >
              เต็ม
            </button>
          )}
          <span className="ml-auto text-right text-label tabular-nums text-ink-600">
            ฿{formatCurrency(line.unit_price)} ·{" "}
            <span className="font-medium text-ink-900">
              ฿{formatCurrency(lineCalc.lineTotal)}
            </span>
          </span>
        </div>

        {over && (
          <button
            type="button"
            onClick={openEditor}
            className="mt-1.5 block text-left text-label font-medium text-warning-text"
          >
            เกินคงเหลือ{" "}
            {formatQty(round3(line.quantity - Math.max(0, remaining!)))}{" "}
            {line.unit} — ตรวจสอบก่อนส่ง
          </button>
        )}
        {needsPrice && (
          <button
            type="button"
            onClick={openEditor}
            className="mt-1 block text-left text-label font-medium text-warning-text"
          >
            รอการยืนยันราคา — แตะเพื่อยืนยัน
          </button>
        )}
        {line.hide_amounts_on_print && (
          <span className="mt-1 block text-label text-ink-400">
            ซ่อนราคาใน PDF
          </span>
        )}
      </div>
    );
  };

  const desktopColumnHeaders = (
    <thead>
      <tr className="border-b border-card-border bg-paper-soft/60 text-left text-label text-ink-500">
        <th scope="col" className="px-3 py-2 font-medium">
          รายการ
        </th>
        <th scope="col" className="w-40 px-2 py-2 text-right font-medium">
          จำนวนส่ง
        </th>
        <th scope="col" className="w-16 px-2 py-2 font-medium">
          หน่วย
        </th>
        <th scope="col" className="w-24 px-2 py-2 text-right font-medium">
          ราคา/หน่วย
        </th>
        <th scope="col" className="w-16 px-2 py-2 text-right font-medium">
          ส่วนลด
        </th>
        <th scope="col" className="w-28 px-2 py-2 text-right font-medium">
          ยอดเงิน
        </th>
        <th scope="col" className="w-12 px-2 py-2">
          <span className="sr-only">จัดการ</span>
        </th>
      </tr>
    </thead>
  );

  const emptyLinesPlaceholder = (
    <div className="rounded-control border border-dashed border-card-border px-4 py-6 text-center text-label text-ink-400">
      ยังไม่มีรายการ — กดปุ่มเพิ่มสินค้าด้านล่าง
    </div>
  );

  const renderSectionCard = (block: DnDisplaySection<DeliveryLine>) => {
    const marker = block.marker;
    const sectionIndex = namedSections.findIndex((section) => section.markerId === marker.id);
    const markerNumber = lineNumbers.get(marker.id);
    // Deliverable lines only (qty > 0), matching the empty-section guard.
    const itemCount = deliverableSectionCounts.get(marker.id) ?? 0;
    const rowCount = countDnSectionRows(lines, marker.id);
    return (
      <DnSectionCard
        key={block.key}
        markerId={marker.id}
        value={marker.item_name}
        onChange={(value) => handleSectionNameChange(marker.id, value)}
        onRemove={() => removeSectionMarker(marker.id)}
        onMoveUp={() => moveSectionBlock(marker.id, "up")}
        onMoveDown={() => moveSectionBlock(marker.id, "down")}
        canMoveUp={sectionIndex > 0}
        canMoveDown={sectionIndex >= 0 && sectionIndex < namedSections.length - 1}
        warnEmpty={emptySectionIds.has(marker.id) && sectionWarningAttempted}
        duplicateName={duplicateSectionNames.get(marker.id) ?? null}
        sectionNumber={markerNumber ?? undefined}
        itemCount={itemCount}
        rowCount={rowCount}
        hasVisibleRows={block.items.length > 0}
        onAddItem={() => addItemToSection(marker.id)}
      >
        {!isMobileViewport ? (
          block.items.length > 0 ? (
            <div className="overflow-x-auto rounded-control border border-card-border bg-white">
              <table
                className="w-full text-body"
                aria-label={`รายการในหัวข้อ SO ${marker.item_name.trim()}`}
              >
                {desktopColumnHeaders}
                <tbody className="divide-y divide-line-faint">
                  {block.items.map(renderDesktopItemRow)}
                </tbody>
              </table>
            </div>
          ) : null
        ) : block.items.length > 0 ? (
          <div className="space-y-2">{block.items.map(renderMobileItemCard)}</div>
        ) : null}
      </DnSectionCard>
    );
  };

  const renderUngroupedBlock = (block: DnDisplayUngrouped<DeliveryLine>) => {
    const mixedWithSections = namedSections.length > 0;
    return (
      <div key={block.key} className="space-y-2">
        {mixedWithSections ? (
          <p className="text-label font-medium text-ink-500">รายการที่ยังไม่จัดกลุ่ม</p>
        ) : null}
        {!isMobileViewport ? (
          <div className="overflow-x-auto rounded-card border border-card-border">
            <table className="w-full text-body">
              {desktopColumnHeaders}
              <tbody className="divide-y divide-line-faint">
                {block.lines.map((line) =>
                  line.isSectionMarker
                    ? renderDesktopMarkerRow(line)
                    : renderDesktopItemRow(line),
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="space-y-2">
            {block.lines.map((line) =>
              line.isSectionMarker
                ? renderMobileMarkerRow(line)
                : renderMobileItemCard(line),
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <AppShell title={headerTitle} showBack>
      <div className="pb-4">
        <DeliveryNoteStepHeader title={headerTitle} step={step} />

        {existingDraft && (
          <div className="mt-4 flex items-start gap-3 rounded-control border border-warning-border bg-warning-soft px-3 py-2.5 text-body text-warning-text">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="font-medium">
                มีร่างใบส่งของที่ยังไม่ได้ส่ง
                {existingDraft.doc_number ? ` (${existingDraft.doc_number})` : ""}
              </p>
              <p className="mt-0.5 text-label leading-5">
                เปิดร่างเดิมเพื่อแก้ไขหรือยืนยันส่งของ ก่อนสร้างร่างใหม่
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => navigate(`/documents/${existingDraft.id}`)}
            >
              เปิดร่าง
            </Button>
          </div>
        )}

        {saveError && (
          <div
            role="alert"
            className="mt-4 rounded-control border border-danger-border bg-danger-soft p-3 text-body text-danger-text"
          >
            {saveError}
          </div>
        )}

        <div className="mt-4 space-y-3">
          {stepError &&
            !(step === 1 && !isValidIsoDate(issueDate)) &&
            !(step === 3 && amountDisplay == null) && (
              <div
                id="dn-step-error"
                role="alert"
                tabIndex={-1}
                className="flex items-start gap-2 rounded-control border border-danger-border bg-danger-soft px-3 py-2 text-label font-medium leading-5 text-danger-text focus:outline-none focus-visible:ring-2 focus-visible:ring-danger-border"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <p>{stepError}</p>
              </div>
            )}

          <DeliveryNoteAccordionStep
            step={1}
            id="dn-step-date"
            active={step === 1}
            done={visitedSteps.has(1) && step1Done}
            summary={step1Summary}
            onOpen={() => handleStepOpen(1)}
          >
            <div className="space-y-4">
              <div className="rounded-control border border-card-border bg-paper-soft p-3">
                <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                  <div className="min-w-0">
                    <div className="text-label text-ink-500">ลูกค้า</div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-body font-medium text-ink-900">
                      <Check className="h-4 w-4 shrink-0 text-success-text" />
                      {quotation.customer?.name || "ลูกค้า"}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-label text-ink-500">อ้างอิงใบเสนอราคา</div>
                    <div className="mt-0.5 text-body font-semibold text-ink-900">
                      {quotation.doc_number || "-"}
                    </div>
                  </div>
                </div>
                <p className="mt-2 text-label leading-5 text-ink-600">
                  เสนอ {formatQty(deliveryProgress.quoted)} · ส่งแล้ว{" "}
                  {formatQty(deliveryProgress.delivered)} · รอบนี้{" "}
                  {formatQty(deliveryProgress.thisRound)}
                </p>
                <p className="mt-0.5 text-label leading-5 text-ink-400">
                  ใบเสนอราคาลงวันที่ {docDate.date(quotation.issue_date)}
                </p>
              </div>

              <DeliveryDateChoice
                value={issueDate}
                today={businessToday}
                onChange={(value) => {
                  setIssueDate(value);
                  setStepError(null);
                  setSaveError("");
                }}
                error={
        stepError && !isValidIsoDate(issueDate) ? stepError : undefined
      }
              />

              {isClassicV2 && (
                <PoTaskFields
                  taskName={taskName}
                  onTaskNameChange={setTaskName}
                  customerPo={customerPo}
                  onCustomerPoChange={setCustomerPo}
                  taskSuggestions={referenceHistory.taskValues}
                  poSuggestions={referenceHistory.poValues}
                  sourceHint={
                    taskName.trim() || customerPo.trim()
                      ? `ใบเสนอราคา ${quotation?.doc_number || ""}`
                      : null
                  }
                />
              )}
            </div>
          </DeliveryNoteAccordionStep>

          <DeliveryNoteAccordionStep
            step={2}
            id="dn-step-lines"
            active={step === 2}
            done={visitedSteps.has(2) && step2Done}
            summary={step2Summary}
            onOpen={() => handleStepOpen(2)}
          >
            <div className="space-y-3">
              {overDeliveryLines.length > 0 && (
                <div className="flex items-start gap-2 rounded-control border border-warning-border bg-warning-soft/60 px-3 py-2 text-label leading-5 text-warning-text">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <p>
                    <span className="font-medium">มีรายการที่เกินจำนวนคงเหลือจากใบเสนอราคา</span>{" "}
                    — บันทึกได้ แต่ควรตรวจสอบกับลูกค้าก่อนส่งของ
                  </p>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" size="sm" onClick={fillAllRemaining}>
                  ใส่คงเหลือทั้งหมด
                </Button>
                {zeroQtyLineCount > 0 && (
                  <Button variant="secondary" size="sm" onClick={clearZeroLines}>
                    ลบรายการ 0 ออก
                  </Button>
                )}
                {completedLineCount > 0 && (
                  <label className="ml-auto inline-flex min-h-11 cursor-pointer items-center gap-2 text-label text-ink-500 md:min-h-0">
                    <input
                      type="checkbox"
                      checked={hideCompleted}
                      onChange={(event) => setHideCompleted(event.target.checked)}
                      className="h-4 w-4 accent-primary"
                    />
                    ซ่อนรายการที่ครบแล้ว
                    {hiddenCompletedCount > 0 ? ` (${hiddenCompletedCount})` : ""}
                  </label>
                )}
              </div>

              {amountDisplay !== null && amountDisplay !== "full" && (
                <p className="text-label leading-5 text-ink-500">
                  {DN_AMOUNT_DISPLAY_COPY[amountDisplay].description} — ตัวเลขในหน้านี้เก็บไว้สำหรับออกบิลต่อ
                </p>
              )}
              {legacyHeaderConverted && (
                <p className="text-label leading-5 text-ink-500">
                  แปลงหัวข้อ SO เดิมเป็นหัวข้อ SO นี้แล้ว — ตรวจสอบก่อนบันทึก
                </p>
              )}

              {namedSections.length > 1 && (
                <div className="rounded-control border border-card-border bg-paper-soft/60 px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-label font-medium text-ink-600">
                      {namedSections.length} หัวข้อ SO · {itemLineCount} รายการ
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {namedSections.map((section) => (
                        <button
                          key={section.markerId}
                          type="button"
                          onClick={() => focusDnSection(section.markerId)}
                          className="inline-flex min-h-11 max-w-full items-center gap-1 rounded-full border border-card-border bg-white px-2.5 py-1 text-label font-medium text-ink-700 transition-colors hover:border-primary hover:text-primary md:min-h-0"
                        >
                          <span className="text-ink-400">
                            {lineNumbers.get(section.markerId) ?? "•"}
                          </span>
                          <span className="truncate">{section.name}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {visibleLines.length === 0 ? (
                emptyLinesPlaceholder
              ) : (
                <div className="space-y-3">
                  {displayBlocks.map((block) =>
                    block.kind === "section"
                      ? renderSectionCard(block)
                      : renderUngroupedBlock(block),
                  )}
                </div>
              )}

              <div className="flex flex-col gap-2 sm:flex-row">
                <Button
                  variant="secondary"
                  className="w-full justify-center sm:w-auto"
                  onClick={() => openLineEditor(addCustomLine())}
                >
                  <Plus className="mr-1.5 h-4 w-4" />
                  เพิ่มสินค้าหรือบริการ
                </Button>
                <Button
                  variant="secondary"
                  className="w-full justify-center sm:w-auto"
                  onClick={addSectionMarker}
                >
                  <Plus className="mr-1.5 h-4 w-4" />
                  เพิ่มหัวข้อ SO
                </Button>
              </div>

              <LineItemEditorModal
                dnMode
                open={editingLine != null}
                line={editingLine}
                isNew={editingLine != null && newLineIdsRef.current.has(editingLine.id)}
                priceWarnPct={isBlankForm ? 0 : priceWarnPct}
                remaining={editingRemaining}
                over={editingOver}
                requirePriceReview={requirePriceReview}
                pricesInternalOnly={amountDisplay !== null && amountDisplay !== "full"}
                onClose={closeEditor}
                onSave={handleEditorSave}
                onPatch={(patch) => {
                  if (editingLine) updateLine(editingLine.id, patch);
                }}
                onQuantity={(value) => {
                  if (editingLine) updateQuantity(editingLine.id, value);
                }}
                onSetRemaining={() => {
                  if (editingLine) setQuantityToRemaining(editingLine.id);
                }}
                onDelete={() => {
                  if (editingLine) removeLine(editingLine.id);
                }}
                onSaveAndAddAnother={handleSaveAndAddAnother}
                items={catalogItems}
                onNameChange={(value) => {
                  if (editingLine) handleLineNameChange(editingLine.id, value);
                }}
                onPickCatalogItem={(item) => {
                  if (editingLine) applyCatalogItem(editingLine.id, item);
                }}
                canCreateCatalogItem={permissions.canManageCatalog}
                allowDiscount={isDiscountEnabled(clientProfile)}
                onCreateCatalogItem={async (input) => {
                  if (!editingLine)
                    throw new Error(
                      "\u0e44\u0e21\u0e48\u0e21\u0e35\u0e23\u0e32\u0e22\u0e01\u0e32\u0e23\u0e17\u0e35\u0e48\u0e01\u0e33\u0e25\u0e31\u0e07\u0e41\u0e01\u0e49\u0e44\u0e02",
                    );
                  return createCatalogItem(editingLine.id, input);
                }}
                sourceSummary={
                  editingLine?.source
                    ? {
                        quoted: Number(editingLine.source.quantity) || 0,
                        delivered: editingLine.delivered,
                        pending: editingLine.pending,
                        unit: editingLine.source.unit || editingLine.unit,
                      }
                    : null
                }
                onOpenPriceHistory={
                  editingLine?.item_id ? () => setPriceHistoryLineId(editingLine.id) : undefined
                }
                priceHint={editingLine ? renderPriceHint(editingLine) : null}
              />
            </div>
          </DeliveryNoteAccordionStep>

          <DeliveryNoteAccordionStep
            step={3}
            id="dn-step-print"
            active={step === 3}
            done={visitedSteps.has(3) && step3Done}
            summary={step3Summary}
            onOpen={() => handleStepOpen(3)}
          >
            <div className="space-y-3">
              <p className="text-label text-ink-500">เลือกว่า PDF จะแสดงราคาอย่างไร</p>
              <DnAmountDisplayPicker
                value={amountDisplay}
                showError={amountDisplaySubmitAttempted}
                hintValue={amountHint}
                lockedTo={isTomorrowDelivery ? "blank" : null}
                lockNote={isTomorrowDelivery ? DN_AMOUNT_TOMORROW_LOCK_NOTE : undefined}
                onChange={(value) => {
                  if (isTomorrowDelivery) return;
                  setStepError(null);
                  setSaveError("");
                  if (amountDisplay === "hidden" && value === "full") {
                    setPendingAmount(value);
                    return;
                  }
                  applyAmountDisplay(value);
                }}
              />
              <Input
                label="หมายเหตุบนใบส่งของ"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="เช่น ส่งบางส่วนจากใบเสนอราคา"
              />
              <DnOptionalDetails
                open={advancedOpen}
                onToggle={() => setAdvancedOpen((v) => !v)}
                title="ตัวเลือกเลขที่เอกสาร (ขั้นสูง)"
              >
                <EditableDocNumber
                  forceEnabled
                  quiet
                  ariaLabel="เลขที่ใบส่งของ"
                  value={docNumberOverride}
                  onChange={setDocNumberOverride}
                  placeholder="เลขที่ใบส่งของ (เว้นว่าง = สร้างอัตโนมัติ)"
                  autoGenerate={async () =>
                    userId
                      ? await resolveDocNumber(
                          userId,
                          "delivery_note",
                          issueDate,
                          undefined,
                          documentId,
                        )
                      : ""
                  }
                />
              </DnOptionalDetails>
            </div>
          </DeliveryNoteAccordionStep>

          <DeliveryNoteAccordionStep
            step={4}
            id="dn-step-review"
            active={step === 4}
            done={visitedSteps.has(4) && allRequiredStepsValid}
            summary={step4Summary}
            onOpen={() => handleStepOpen(4)}
          >
            <div className="space-y-3">
              <div className="rounded-control border border-primary-border bg-primary-soft/40 p-3">
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="text-body font-medium text-ink-900">
                      ตรวจสอบเอกสารก่อนบันทึก
                    </p>
                    <p className="mt-0.5 text-label leading-5 text-ink-500">
                      เปิดตัวอย่างใบส่งของที่เรนเดอร์ด้วยแบบฟอร์มเดียวกับตอนพิมพ์จริง
                    </p>
                  </div>
                  <Button
                    variant="secondary"
                    tone="blue"
                    className="w-full shrink-0 justify-center sm:w-auto"
                    onClick={() => setDnPreviewOpen(true)}
                    disabled={!canOpenDnPreview || saving}
                  >
                    <Eye className="mr-1.5 h-4 w-4" />
                    ดูตัวอย่างใบส่งของ
                  </Button>
                </div>
              </div>

              {overDeliveryLines.length > 0 && (
                <div className="flex items-start gap-2 rounded-control border border-warning-border bg-warning-soft/60 px-3 py-2 text-label leading-5 text-warning-text">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <p>
                    <span className="font-medium">มีรายการที่เกินจำนวนคงเหลือจากใบเสนอราคา</span>{" "}
                    — บันทึกได้ แต่ควรตรวจสอบกับลูกค้าก่อนส่งของ
                  </p>
                </div>
              )}

              <div className="divide-y divide-line-faint rounded-control border border-card-border bg-paper-soft/60">
                <div className="flex items-start justify-between gap-3 px-3 py-2.5">
                  <div className="min-w-0">
                    <div className="text-label text-ink-500">ลูกค้า</div>
                    <div className="mt-0.5 text-body font-medium text-ink-900">
                      {quotation.customer?.name || "ลูกค้า"}
                    </div>
                  </div>
                </div>
                <div className="flex items-start justify-between gap-3 px-3 py-2.5">
                  <div className="min-w-0">
                    <div className="text-label text-ink-500">อ้างอิงใบเสนอราคา</div>
                    <div className="mt-0.5 text-body font-medium text-ink-900">
                      {quotation.doc_number || "-"}
                    </div>
                  </div>
                </div>
                <div className="flex items-start justify-between gap-3 px-3 py-2.5">
                  <div className="min-w-0">
                    <div className="text-label text-ink-500">วันที่ส่งของ</div>
                    <div className="mt-0.5 text-body font-medium text-ink-900">
                      {issueDate ? (
                        <>
                          {docDate.date(issueDate)}
                          {issueWeekday ? (
                            <span className="ml-2 font-normal text-ink-500">{issueWeekday}</span>
                          ) : null}
                        </>
                      ) : (
                        <span className="font-normal text-danger-text">ยังไม่ได้เลือก</span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => goToStep(1)}
                    aria-label="แก้ไขวันที่ส่งของ"
                    className="min-h-11 rounded-control px-2 py-1 text-label font-medium text-primary-deep hover:bg-primary-soft md:min-h-0"
                  >
                    แก้ไข
                  </button>
                </div>
                <div className="flex items-start justify-between gap-3 px-3 py-2.5">
                  <div className="min-w-0">
                    <div className="text-label text-ink-500">รายการที่จะส่ง</div>
                    <div className="mt-0.5 text-body font-medium text-ink-900">
                      {itemLineCount} รายการ
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => goToStep(2)}
                    aria-label="แก้ไขรายการที่จะส่ง"
                    className="min-h-11 rounded-control px-2 py-1 text-label font-medium text-primary-deep hover:bg-primary-soft md:min-h-0"
                  >
                    แก้ไข
                  </button>
                </div>
                <div className="flex items-start justify-between gap-3 px-3 py-2.5">
                  <div className="min-w-0">
                    <div className="text-label text-ink-500">การพิมพ์ใบส่งของ</div>
                    <div className="mt-0.5 text-body font-medium text-ink-900">
                      {amountDisplay ? (
                        amountDisplayTitle
                      ) : (
                        <span className="font-normal text-danger-text">ยังไม่ได้เลือก</span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => goToStep(3)}
                    aria-label="แก้ไขการพิมพ์ใบส่งของ"
                    className="min-h-11 rounded-control px-2 py-1 text-label font-medium text-primary-deep hover:bg-primary-soft md:min-h-0"
                  >
                    แก้ไข
                  </button>
                </div>
                <div className="flex items-start justify-between gap-3 px-3 py-2.5">
                  <div className="min-w-0">
                    <div className="text-label text-ink-500">เลขที่เอกสาร</div>
                    <div className="mt-0.5 text-body font-medium text-ink-900">
                      {docNumberOverride.trim() || "สร้างอัตโนมัติ"}
                    </div>
                  </div>
                </div>
                <div className="flex items-start justify-between gap-3 px-3 py-2.5">
                  <div className="min-w-0">
                    <div className="text-label text-ink-500">ยอดรวมในระบบ</div>
                    <div className="mt-0.5 text-body font-medium tabular-nums text-ink-900">
                      ฿{formatCurrency(tax.total)}
                    </div>
                  </div>
                </div>
              </div>

              {namedSections.length > 0 && (
                <div className="rounded-control border border-card-border bg-paper-soft/60 px-3 py-2.5">
                  <div className="text-label text-ink-500">
                    หัวข้อ SO ({namedSections.length})
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {namedSections.map((section) => (
                      <span
                        key={section.markerId}
                        className="inline-flex max-w-full items-center gap-1 rounded-full border border-card-border bg-white px-2 py-0.5 text-label font-medium text-ink-700"
                      >
                        <span className="text-ink-400">
                          {lineNumbers.get(section.markerId) ?? "•"}
                        </span>
                        <span className="truncate">{section.name}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="rounded-control border border-card-border bg-paper-soft/60 px-3 py-2.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="text-label text-ink-500">ข้อมูลเพิ่มเติม</div>
                  <button
                    type="button"
                    onClick={() => goToStep(3)}
                    aria-label="แก้ไขข้อมูลเพิ่มเติม"
                    className="min-h-11 rounded-control px-2 py-1 text-label font-medium text-primary-deep hover:bg-primary-soft md:min-h-0"
                  >
                    แก้ไข
                  </button>
                </div>
                <div className="mt-2 grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
                  {shouldShowDnReferenceField(isClassicV2, taskName) && (
                    <div className="flex justify-between gap-2 text-label">
                      <span className="text-ink-500">ชื่อโครงการ</span>
                      <span className="text-right font-medium text-ink-900">
                        {taskName.trim() || "ไม่มี"}
                      </span>
                    </div>
                  )}
                  {shouldShowDnReferenceField(isClassicV2, customerPo) && (
                    <div className="flex justify-between gap-2 text-label">
                      <span className="text-ink-500">เลขที่ใบสั่งซื้อ (PO)</span>
                      <span className="text-right font-medium text-ink-900">
                        {customerPo.trim() || "ไม่มี"}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between gap-2 text-label">
                    <span className="text-ink-500">VAT</span>
                    <span className="text-right font-medium text-ink-900">
                      {quotation.vat_registered ? `${quotation.vat_rate}%` : "ไม่มี"}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2 text-label">
                    <span className="text-ink-500">หัก ณ ที่จ่าย</span>
                    <span className="text-right font-medium text-ink-900">
                      {Number(quotation.wht_rate) > 0 ? `${quotation.wht_rate}%` : "ไม่มี"}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2 text-label sm:col-span-2">
                    <span className="shrink-0 text-ink-500">หมายเหตุ</span>
                    <span className="line-clamp-2 whitespace-pre-line text-right font-medium text-ink-900">
                      {note.trim() || "ไม่มี"}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </DeliveryNoteAccordionStep>
        </div>

        <DeliveryNoteWizardFooter
          step={step}
          onBack={handleWizardBack}
          onNext={handleWizardNext}
          saving={saving}
          context={
            step === 4
              ? `${quotation.customer?.name || "ลูกค้า"} · ${itemLineCount} รายการ · ${amountDisplayTitle}`
              : `${quotation.customer?.name || "ลูกค้า"} · ส่ง ${itemLineCount} รายการ`
          }
          finalAction={{
            label: isEditing ? "บันทึกร่างใบส่งของ" : "สร้างใบส่งของฉบับร่าง",
            onClick: handleSave,
            loading: saving,
            disabled: saving || !allRequiredStepsValid,
          }}
        />
      </div>

      {dnPreviewOpen &&
        canOpenDnPreview &&
        clientProfile &&
        dnPreviewCustomer &&
        amountDisplay && (
          <DnPrintPreviewModal
            open
            onClose={() => setDnPreviewOpen(false)}
            data={buildDnPrintPreviewData({
              clientProfile,
              customer: dnPreviewCustomer,
              formKind: "quotation",
              referenceQuotation: {
                id: quotation.id,
                doc_number: quotation.doc_number,
                issue_date: quotation.issue_date,
                deal_id: quotation.deal_id,
                customer_id: quotation.customer_id,
                status: quotation.status,
                dn_so_header: quotation.dn_so_header,
              },
              docNumberOverride,
              issueDate,
              vatRegistered: quotation.vat_registered,
              vatRate: quotation.vat_rate,
              whtRate: Number(quotation.wht_rate) || 0,
              amountDisplay,
              showFullTotals:
                documentId && frozenShowFullTotals.current != null
                  ? frozenShowFullTotals.current
                  : clientProfile.delivery_note_show_full_totals === true,
              customerPoNumber: customerPo,
              taskName,
              note,
              lines: mapQuotationDnPreviewLines(selectedLines, quotation.id),
              taxLines: mapQuotationDnPreviewLines(selectedLines, quotation.id),
              documentId,
              userId,
              dealId: quotation.deal_id,
            })}
          />
        )}

      <Modal
        open={pendingAmount != null}
        onClose={() => setPendingAmount(null)}
        title="แสดงราคาใน PDF?"
      >
        <p className="text-body text-ink-700">
          PDF ใบส่งของจะแสดงราคาและยอดรวมให้ผู้รับเห็น คุณแน่ใจหรือไม่?
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setPendingAmount(null)}>
            ยกเลิก
          </Button>
          <Button
            onClick={() => {
              if (pendingAmount != null && !isTomorrowDelivery) {
                applyAmountDisplay(pendingAmount);
              }
              setPendingAmount(null);
            }}
          >
            แสดงราคา
          </Button>
        </div>
      </Modal>
      <DnSectionHeadingModal
        open={sectionHeadingPanel != null}
        onClose={() => setSectionHeadingPanel(null)}
        onConfirm={confirmSectionHeading}
      />
      {(() => {
        const target = lines.find((line) => line.id === priceHistoryLineId) || null;
        const targetItem = target?.item_id
          ? catalogItems.find((item) => item.id === target.item_id)
          : null;
        if (!target || !targetItem || !userId) return null;
        return (
          <PriceHistorySheet
            open
            onClose={() => setPriceHistoryLineId(null)}
            userId={userId}
            itemId={targetItem.id}
            itemName={targetItem.name}
            customerId={quotation?.customer_id ?? null}
            customerName={quotation?.customer?.name ?? null}
            excludeDocumentId={documentId || null}
            currentPrice={target.unit_price}
            onApply={(price) => {
              updateLine(target.id, { unit_price: price, price_confirmed: true });
              setPriceHistoryLineId(null);
            }}
          />
        );
      })()}
    </AppShell>
  );
}
