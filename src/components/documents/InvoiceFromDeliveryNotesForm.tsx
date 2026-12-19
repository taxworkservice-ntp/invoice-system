import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, Check, ChevronDown, FileStack, Trash2 } from "lucide-react";
import { AppShell } from "../layout/AppShell";
import { Button } from "../ui/Button";
import { Input, Select } from "../ui/Input";
import { DateInput } from "../ui/DateInput";
import { DocumentOptionRow } from "./DocumentOptions";
import { InvoiceCreateConfirmModal, type InvoiceConfirmWarning } from "./InvoiceCreateConfirmModal";
import { FormStepHeader } from "./FormStepHeader";
import { FormAccordionStep } from "./FormAccordionStep";
import { FormWizardFooter } from "./FormWizardFooter";
import { LineGridHeaderRow, numericInputClass } from "./lineGrid";
import { NumericInput } from "../ui/NumericInput";
import { useWorkspaceFeatures } from "../../hooks/useAuth";
import { Spinner } from "../ui/Spinner";
import { EmptyState } from "../ui/EmptyState";
import { CustomerPickerModal } from "../customers/CustomerPickerModal";
import { useAuth, useClientProfile } from "../../hooks/useAuth";
import { useCustomers } from "../../hooks/useCustomers";
import { useCustomerReferenceHistory } from "../../hooks/useCustomerReferenceHistory";
import { useToast } from "../../hooks/useToast";
import { supabase } from "../../lib/supabase";
import { warmPdfAfterFinalize } from "../../lib/pdfWarm";
import { resolveDocNumber } from "../../lib/docNumber";
import { defaultInvoicePrintTitleVariant, readLastPrintTitleVariant } from "../../lib/docLabels";
import { businessTodayString, localTodayString } from "../../lib/devDate";
import { calculateTax } from "../../lib/tax";
import { getDnLineSectionMap, getDnSectionHeaders, joinDnSectionHeaders } from "../../lib/dnGroups";
import { useDocDate } from "../YearEraProvider";
import { formatCurrency } from "../../lib/format";
import {
  buildInvoiceLineRecords,
  buildInvoicePreview,
  checkReferenceModeEligibility,
  invoiceLineNet,
  type InvoiceInputLine,
  type InvoicePresentationMode,
  type InvoiceSource,
} from "../../lib/invoiceFromSources";
import { computeSourceCoverage, type SourceCoverageInvoiceLine } from "../../lib/sourceCoverage";
import { WHT_RATE_OPTIONS, VAT_DEFAULT } from "../../constants";
import type { Document, DocumentLineItem, WhtRate } from "../../types";
import { EditableDocNumber } from "./EditableDocNumber";
import { PoTaskFields } from "./PoTaskFields";
import {
  INVOICE_FROM_DELIVERY_NOTES_WIZARD_ERRORS,
  INVOICE_FROM_DELIVERY_NOTES_WIZARD_STEPS,
  INVOICE_FROM_DELIVERY_NOTES_WIZARD_TOTAL_STEPS,
  adjacentInvoiceFromDeliveryNotesWizardStep,
  invoiceFromDeliveryNotesItemsSummary,
  invoiceFromDeliveryNotesOptionsSummary,
  invoiceFromDeliveryNotesSourcesSummary,
  invoiceFromDeliveryNotesStep1Summary,
  invoiceFromDeliveryNotesSummaryStepSummary,
  invoiceFromDeliveryNotesWizardStepName,
  navigateInvoiceFromDeliveryNotesWizardStep,
  validateInvoiceFromDeliveryNotesWizardStep,
  type InvoiceFromDeliveryNotesWizardStep,
} from "../../lib/invoiceFromDeliveryNotesWizard";
import { focusFormAlert } from "../../lib/formWizardDom";

const EPS = 1e-9;
const MANUAL_MAX = 1e9;

type DnLineWithRemaining = DocumentLineItem & {
  deliveredQty: number;
  billedQty: number;
  remaining: number;
};

type DeliveryNoteOption = Omit<Document, "line_items"> & {
  line_items: DnLineWithRemaining[];
  hasBillable: boolean;
};

type EditableInvoiceLine = {
  key: string;
  source_document_id: string;
  source_line_item_id: string;
  dnDocNumber: string;
  item_name: string;
  unit: string;
  unit_price: number;
  quantity: number;
  line_note: string;
  item_sku: string | null;
  item_type: string;
  discount_percent: number;
  discount_amount: number;
  qty_carton: number | null;
  carton_unit: string | null;
  base_quantity: number | null;
  deliveredQty: number;
  billedQty: number;
  maxQty: number;
  dnUnitPrice: number;
};

function defaultDeliveryNoteStartString(today = localTodayString()) {
  const [year, month, day] = today.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  date.setDate(date.getDate() - 90);
  return localTodayString(date);
}

type DeliveryDatePreset = "thisMonth" | "previousMonth" | "last90Days" | "all" | "custom";

function monthRange(today: string, offset: number) {
  const [year, month] = today.split("-").map(Number);
  const start = new Date(year, month - 1 + offset, 1);
  const end = new Date(year, month + offset, 0);
  return { from: localTodayString(start), to: localTodayString(end) };
}

function buildItemSummary(items: DocumentLineItem[]) {
  if (!items.length) return "ไม่มีรายการ";
  const summary = items
    .slice(0, 2)
    .map((item) => `${item.item_name} × ${item.quantity}`)
    .join(", ");
  return items.length > 2 ? `${summary} และอีก ${items.length - 2} รายการ` : summary;
}

function trimQty(value: number) {
  return String(Number((Number(value) || 0).toFixed(3)));
}

type InvoiceLineGroup = {
  key: string;
  kind: "dn" | "manual";
  title: string;
  dateLabel: string;
  deliveredTotal: number;
  remainingTotal: number;
  lines: EditableInvoiceLine[];
};

export function InvoiceFromDeliveryNotesForm() {
  const navigate = useNavigate();
  const docDate = useDocDate();
  const [searchParams] = useSearchParams();
  // One or many delivery notes to preselect. The deal page hands over every
  // billable note of the deal ("N ใบ"), so the ids arrive comma-separated;
  // the single "dnId" (one note picked from the document list) keeps working.
  const preselectedDnIds = useMemo(() => {
    const ids = (searchParams.get("dnIds") || "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    const single = searchParams.get("dnId");
    if (single && !ids.includes(single)) ids.push(single);
    return ids;
  }, [searchParams]);
  const preselectedDnKey = preselectedDnIds.join(",");
  const { profile } = useAuth();
  const userId = profile?.id;
  const { clientProfile } = useClientProfile(userId);
  const businessToday = businessTodayString(clientProfile);
  const { hasFeature } = useWorkspaceFeatures(userId);
  const dnAppendixEnabled = hasFeature("dn_appendix");
  const { customers, loading: customersLoading, addCustomer } = useCustomers(userId);
  const toast = useToast();

  const [selectedCustomerId, setSelectedCustomerId] = useState("");
  // Mirrors the selected customer id synchronously so async lookups and the
  // picker can detect a no-op re-select and never leave a loading flag stuck.
  const selectedCustomerIdRef = useRef("");
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [datePreset, setDatePreset] = useState<DeliveryDatePreset>("all");
  const [dateExpanded, setDateExpanded] = useState(false);
  const [issueDate, setIssueDate] = useState(() => businessTodayString(clientProfile));
  const [whtRate, setWhtRate] = useState<WhtRate>("0");
  const [note, setNote] = useState("");
  // Optional PO reference + task name, printed on the invoice. Flow-down:
  // pre-filled from the selected DNs — first non-empty value wins; DNs that
  // disagree are flagged inline (PoTaskFields conflicts) instead of blanking.
  const [customerPo, setCustomerPo] = useState("");
  const [taskName, setTaskName] = useState("");
  // Tracks the last derived value so manual edits survive selection changes.
  const derivedPoTaskRef = useRef({ po: "", task: "" });

  const [deliveryNotes, setDeliveryNotes] = useState<DeliveryNoteOption[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const referenceHistory = useCustomerReferenceHistory(selectedCustomerId || null);
  const [invoiceLines, setInvoiceLines] = useState<EditableInvoiceLine[]>([]);
  const [loadingDns, setLoadingDns] = useState(false);
  const [saving, setSaving] = useState(false);
  const [docNumberOverride, setDocNumberOverride] = useState("");
  const [showDnVariance, setShowDnVariance] = useState(false);
  // One-page five-step accordion: all steps stacked, only the active one
  // expanded. Back/Next validates on Next; future steps validate earlier ones.
  const [step, setStep] = useState<InvoiceFromDeliveryNotesWizardStep>(1);
  const [stepError, setStepError] = useState<string | null>(null);
  const [visitedSteps, setVisitedSteps] = useState<Set<InvoiceFromDeliveryNotesWizardStep>>(
    () => new Set<InvoiceFromDeliveryNotesWizardStep>([1]),
  );
  const stepMountedRef = useRef(false);
  // Preselected delivery notes load the customer asynchronously; keep Next
  // disabled until that lookup has settled so an eager click cannot fail early.
  const [preselectedDnSettled, setPreselectedDnSettled] = useState(preselectedDnKey === "");
  // Tax-invoice printed-header title preset ("" = standard "ใบกำกับภาษี").
  // Defaults to the last selection (per browser).
  // The printed title is chosen in the print preview (the one place that owns
  // it) and remembered per browser; a new invoice inherits the last choice.
  const [printTitleVariant, setPrintTitleVariant] = useState(
    () => defaultInvoicePrintTitleVariant(clientProfile) || readLastPrintTitleVariant(),
  );
  const [error, setError] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pendingMode, setPendingMode] = useState<InvoicePresentationMode>("detail");

  // Appendix: attach per-DN delivered-vs-billed breakdown after the invoice pages.
  const [dnAppendix, setDnAppendix] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem("invoice-system.dnAppendix") === "true";
  });

  useEffect(() => {
    window.localStorage.setItem("invoice-system.dnAppendix", String(dnAppendix));
  }, [dnAppendix]);

  useEffect(() => {
    if (clientProfile) {
      setWhtRate(clientProfile.default_wht_rate);
    }
  }, [clientProfile]);

  useEffect(() => {
    setPrintTitleVariant(
      defaultInvoicePrintTitleVariant(clientProfile) || readLastPrintTitleVariant(),
    );
  }, [clientProfile]);

  useEffect(() => {
    const realToday = businessTodayString(null);
    if (dateTo === realToday) setDateTo(businessToday);
    if (issueDate === realToday) setIssueDate(businessToday);
    if (dateFrom === defaultDeliveryNoteStartString(realToday)) {
      setDateFrom(defaultDeliveryNoteStartString(businessToday));
    }
  }, [businessToday, dateFrom, dateTo, issueDate]);

  useEffect(() => {
    const preselectedIds = preselectedDnKey ? preselectedDnKey.split(",") : [];
    if (preselectedIds.length === 0 || !userId) return;

    let cancelled = false;
    async function loadPreselectedDeliveryNote() {
      try {
        const { data: dns } = await supabase
          .from("documents")
          .select("id, customer_id")
          .in("id", preselectedIds)
          .eq("user_id", userId)
          .eq("doc_type", "delivery_note")
          .eq("status", "sent");

        const customerId = dns?.[0]?.customer_id;
        if (!cancelled && customerId && customerId !== selectedCustomerIdRef.current) {
          selectedCustomerIdRef.current = customerId;
          setLoadingDns(true);
          setSelectedCustomerId(customerId);
        }
      } finally {
        if (!cancelled) setPreselectedDnSettled(true);
      }
    }

    loadPreselectedDeliveryNote();
    return () => {
      cancelled = true;
    };
  }, [preselectedDnKey, userId]);

  // Scroll/focus the new step on step changes (skip the initial mount).
  useEffect(() => {
    if (!stepMountedRef.current) {
      stepMountedRef.current = true;
      return;
    }
    const anchorId = (
      {
        1: "invoicedn-step-customer",
        2: "invoicedn-step-dns",
        3: "invoicedn-step-lines",
        4: "invoicedn-step-options",
        5: "invoicedn-step-summary",
      } as const
    )[step];
    const anchor = document.getElementById(anchorId);
    if (!anchor) return;
    anchor.scrollIntoView({ behavior: "smooth", block: "start" });
    anchor.focus({ preventScroll: true });
  }, [step]);

  useEffect(() => {
    setVisitedSteps((previous) => (previous.has(step) ? previous : new Set(previous).add(step)));
  }, [step]);

  const selectedCustomer = useMemo(
    () => customers.find((customer) => customer.id === selectedCustomerId) || null,
    [customers, selectedCustomerId],
  );

  const dateRangeSummary = (() => {
    if (datePreset === "all") return "ทั้งหมด (แสดงทุกใบส่งของ)";
    if (datePreset === "custom") return `ตั้งแต่ ${dateFrom || "-"} ถึง ${dateTo || "-"}`;
    const presetLabels: Record<Exclude<DeliveryDatePreset, "all" | "custom">, string> = {
      thisMonth: "เดือนนี้",
      previousMonth: "เดือนก่อน",
      last90Days: "ย้อนหลัง 90 วัน",
    };
    return presetLabels[datePreset];
  })();

  useEffect(() => {
    if (!selectedCustomerId || !userId) {
      setDeliveryNotes([]);
      setSelectedIds(new Set());
      return;
    }

    let cancelled = false;
    async function loadDeliveryNotes() {
      setLoadingDns(true);
      setError("");

      let query = supabase
        .from("documents")
        .select("*")
        .eq("user_id", userId)
        .eq("customer_id", selectedCustomerId)
        .eq("doc_type", "delivery_note")
        .eq("status", "sent")
        // Oldest first, and the DN number breaks the tie: the invoice then
        // bills the deliveries in the order the office made them (and the
        // order the customer checks them against), not in an arbitrary one.
        .order("issue_date", { ascending: true })
        .order("doc_number", { ascending: true });

      if (dateFrom) query = query.gte("issue_date", dateFrom);
      if (dateTo) query = query.lte("issue_date", dateTo);

      const { data: docs, error: docsError } = await query;

      if (docsError) {
        if (!cancelled) setError(docsError.message);
        if (!cancelled) setLoadingDns(false);
        return;
      }

      let docList = (docs || []) as DeliveryNoteOption[];
      const preselectedIds = preselectedDnKey ? preselectedDnKey.split(",") : [];
      const missingPreselected = preselectedIds.filter(
        (id) => !docList.some((doc) => doc.id === id),
      );
      if (missingPreselected.length) {
        const { data: preselectedDocs } = await supabase
          .from("documents")
          .select("*")
          .in("id", missingPreselected)
          .eq("user_id", userId)
          .eq("customer_id", selectedCustomerId)
          .eq("doc_type", "delivery_note")
          .eq("status", "sent");
        if (preselectedDocs?.length) {
          docList = [...docList, ...(preselectedDocs as DeliveryNoteOption[])].sort(
            (a, b) =>
              (a.issue_date || "").localeCompare(b.issue_date || "") ||
              (a.doc_number || "").localeCompare(b.doc_number || ""),
          );
        }
      }
      const docIds = docList.map((doc) => doc.id);

      const [{ data: lineItems }, { data: activeLinks }] = await Promise.all([
        docIds.length
          ? supabase
              .from("document_line_items")
              .select("*")
              .in("document_id", docIds)
              .order("sort_order", { ascending: true })
          : Promise.resolve({ data: [] as DocumentLineItem[] }),
        docIds.length
          ? supabase
              .from("invoice_delivery_notes")
              .select("delivery_note_id, invoice_id")
              .in("delivery_note_id", docIds)
              .is("released_at", null)
          : Promise.resolve({ data: [] as { delivery_note_id: string; invoice_id: string }[] }),
      ]);

      if (cancelled) return;

      // Delivered vs already-billed per delivery-note line (keyed by dn::line).
      const linesByDoc = new Map<string, DocumentLineItem[]>();
      ((lineItems || []) as DocumentLineItem[]).forEach((line) => {
        const current = linesByDoc.get(line.document_id) || [];
        current.push(line);
        linesByDoc.set(line.document_id, current);
      });

      // Billed quantity = sum of active invoice detail line items that
      // reference each DN line, excluding voided/draft invoices. A source
      // with an active positive reference-mode row (null source_line_item_id,
      // qty > 0) is fully covered; zero-qty detail group markers are ignored.
      const sourceDocIds = docIds;
      let activeInvoiceIds = new Set<string>();
      let coverageInvoiceLines: SourceCoverageInvoiceLine[] = [];
      if (sourceDocIds.length) {
        const { data: invLines } = await supabase
          .from("document_line_items")
          .select("document_id, source_document_id, source_line_item_id, quantity")
          .in("source_document_id", sourceDocIds);
        const invIds = Array.from(
          new Set(((invLines || []) as any[]).map((r) => r.document_id).filter(Boolean)),
        );
        if (invIds.length) {
          const { data: invDocs } = await supabase
            .from("documents")
            .select("id, doc_type, status")
            .in("id", invIds);
          activeInvoiceIds = new Set(
            ((invDocs || []) as { id: string; doc_type: string; status: string }[])
              .filter(
                (d) => d.doc_type === "invoice" && d.status !== "voided" && d.status !== "draft",
              )
              .map((d) => d.id),
          );
        }
        coverageInvoiceLines = ((invLines || []) as any[]).map((r) => ({
          document_id: r.document_id,
          source_document_id: r.source_document_id,
          source_line_item_id: r.source_line_item_id,
          quantity: Number(r.quantity || 0),
        }));
      }

      void activeLinks;

      const options = docList
        .map((doc) => {
          const sourceLines = linesByDoc.get(doc.id) || [];
          const coverage = computeSourceCoverage(
            doc.id,
            sourceLines,
            coverageInvoiceLines,
            activeInvoiceIds,
          );
          const lines = sourceLines.map((line) => {
            const covered = coverage.byLineId.get(line.id);
            return {
              ...line,
              deliveredQty: Number(line.quantity) || 0,
              billedQty: covered?.billedQty ?? 0,
              remaining: covered?.remaining ?? Math.max(0, Number(line.quantity) || 0),
            };
          });
          return {
            ...doc,
            line_items: lines,
            hasBillable: coverage.hasBillable,
          } as DeliveryNoteOption;
        })
        .filter((doc) => doc.hasBillable);

      if (cancelled) return;

      setDeliveryNotes(options);
      // The notes the caller asked for win; the ones already fully billed are
      // not in the options and cannot be billed again.
      const preselectedInOptions = preselectedIds.filter((id) =>
        options.some((doc) => doc.id === id),
      );
      setSelectedIds(
        preselectedInOptions.length > 0
          ? new Set(preselectedInOptions)
          : new Set(options.map((doc) => doc.id)),
      );
      setLoadingDns(false);
    }

    loadDeliveryNotes();
    return () => {
      cancelled = true;
    };
  }, [dateFrom, dateTo, preselectedDnKey, selectedCustomerId, userId]);

  const selectedDeliveryNotes = useMemo(
    () => deliveryNotes.filter((doc) => selectedIds.has(doc.id)),
    [deliveryNotes, selectedIds],
  );

  // A completed delivery-note load clears the transient "no sources" error
  // that a quick future-step click may have produced while the list was loading.
  useEffect(() => {
    if (loadingDns) return;
    setStepError((current) =>
      current === INVOICE_FROM_DELIVERY_NOTES_WIZARD_ERRORS.noSources &&
      selectedDeliveryNotes.length > 0
        ? null
        : current,
    );
  }, [loadingDns, selectedDeliveryNotes.length]);

  // Flow-down derivation: first non-empty value among the selected DNs wins
  // (a scratch DN left blank no longer blanks the whole invoice); DNs that
  // disagree with the chosen value are flagged for the inline amber warning.
  const poTaskDerivation = useMemo(() => {
    const withPo = selectedDeliveryNotes.filter((dn) => (dn.customer_po_number || "").trim());
    const chosenPo = withPo[0]?.customer_po_number?.trim() || "";
    const poConflicts = chosenPo
      ? selectedDeliveryNotes
          .filter(
            (dn) =>
              (dn.customer_po_number || "").trim() &&
              (dn.customer_po_number || "").trim() !== chosenPo,
          )
          .map((dn) => dn.doc_number || dn.id.slice(0, 8))
      : [];
    const withTask = selectedDeliveryNotes.filter((dn) => (dn.task_name || "").trim());
    const chosenTask = withTask[0]?.task_name?.trim() || "";
    const taskConflicts = chosenTask
      ? selectedDeliveryNotes
          .filter((dn) => (dn.task_name || "").trim() && (dn.task_name || "").trim() !== chosenTask)
          .map((dn) => dn.doc_number || dn.id.slice(0, 8))
      : [];
    const source = withPo[0] || withTask[0];
    return {
      chosenPo,
      chosenTask,
      poConflicts,
      taskConflicts,
      sourceHint: source ? `ใบส่งของ ${source.doc_number || source.id.slice(0, 8)}` : null,
    };
  }, [selectedDeliveryNotes]);

  // Follow the derived values (until the user edits the field manually).
  const selectedDnIdsKey = selectedDeliveryNotes.map((dn) => dn.id).join(",");
  useEffect(() => {
    setCustomerPo((current) =>
      current === derivedPoTaskRef.current.po || current === ""
        ? poTaskDerivation.chosenPo
        : current,
    );
    setTaskName((current) =>
      current === derivedPoTaskRef.current.task || current === ""
        ? poTaskDerivation.chosenTask
        : current,
    );
    derivedPoTaskRef.current = { po: poTaskDerivation.chosenPo, task: poTaskDerivation.chosenTask };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDnIdsKey]);

  // Rebuild editable invoice lines from the selected delivery notes, preserving
  // any manual edits the user already made to lines that are still present.
  useEffect(() => {
    setInvoiceLines((prev) => {
      // Keep any manually-added lines (not linked to a delivery note) untouched.
      const manualLines = prev.filter((l) => !l.source_document_id);
      const prevByKey = new Map(
        prev
          .filter((l) => l.source_document_id)
          .map((l) => [`${l.source_document_id}::${l.source_line_item_id}`, l]),
      );
      const next: EditableInvoiceLine[] = [...manualLines];
      for (const dn of selectedDeliveryNotes) {
        for (const l of dn.line_items) {
          if (l.remaining <= EPS) continue;
          const key = `${dn.id}::${l.id}`;
          const existing = prevByKey.get(key);
          if (existing) {
            next.push({
              ...existing,
              maxQty: l.remaining,
              quantity: Math.min(existing.quantity, l.remaining),
            });
          } else {
            next.push({
              key,
              source_document_id: dn.id,
              source_line_item_id: l.id || "",
              dnDocNumber: dn.doc_number || dn.id.slice(0, 8),
              item_name: l.item_name,
              unit: l.unit || "ชิ้น",
              unit_price: Number(l.unit_price) || 0,
              quantity: l.remaining,
              line_note: l.line_note || "",
              item_sku: l.item_sku || null,
              item_type: l.item_type || "product",
              discount_percent: Number(l.discount_percent) || 0,
              discount_amount: Number(l.discount_amount) || 0,
              qty_carton: l.qty_carton ? Number(l.qty_carton) : null,
              carton_unit: l.carton_unit || null,
              base_quantity: l.base_quantity ? Number(l.base_quantity) : null,
              deliveredQty: l.deliveredQty,
              billedQty: l.billedQty,
              maxQty: l.remaining,
              dnUnitPrice: Number(l.unit_price) || 0,
            });
          }
        }
      }
      return next;
    });
  }, [selectedDeliveryNotes]);

  const selectedDealId = useMemo(() => {
    const dealIds = Array.from(
      new Set(selectedDeliveryNotes.map((doc) => doc.deal_id).filter(Boolean)),
    );
    return dealIds.length === 1 ? dealIds[0] : null;
  }, [selectedDeliveryNotes]);

  const selectedDealIds = useMemo(
    () => Array.from(new Set(selectedDeliveryNotes.map((doc) => doc.deal_id).filter(Boolean))),
    [selectedDeliveryNotes],
  );

  const hasMixedDeals = selectedDealIds.length > 1;

  const taxSnapshot = useMemo(() => {
    if (selectedDeliveryNotes.length === 0) {
      return {
        vatRegistered: clientProfile?.vat_registered ?? false,
        vatRate: clientProfile?.vat_rate ?? VAT_DEFAULT,
        mixed: false,
      };
    }

    const first = selectedDeliveryNotes[0];
    const mixed = selectedDeliveryNotes.some(
      (doc) =>
        doc.vat_registered !== first.vat_registered ||
        Number(doc.vat_rate) !== Number(first.vat_rate),
    );

    return {
      vatRegistered: first.vat_registered,
      vatRate: first.vat_rate ?? VAT_DEFAULT,
      mixed,
    };
  }, [clientProfile?.vat_rate, clientProfile?.vat_registered, selectedDeliveryNotes]);

  const billableLines = useMemo(() => invoiceLines.filter((l) => l.quantity > EPS), [invoiceLines]);

  // Group editable lines under their source delivery note (manual lines last).
  const lineGroups = useMemo<InvoiceLineGroup[]>(() => {
    const dnById = new Map(selectedDeliveryNotes.map((dn) => [dn.id, dn] as const));
    const dnGroups: InvoiceLineGroup[] = [];
    let manualGroup: InvoiceLineGroup | null = null;

    for (const l of invoiceLines) {
      if (!l.source_document_id) {
        if (!manualGroup) {
          manualGroup = {
            key: "manual",
            kind: "manual",
            title: "รายการเพิ่มเติม",
            dateLabel: "",
            deliveredTotal: 0,
            remainingTotal: 0,
            lines: [],
          };
        }
        manualGroup.lines.push(l);
        continue;
      }
      let group = dnGroups.find((g) => g.key === l.source_document_id);
      if (!group) {
        const dn = dnById.get(l.source_document_id);
        group = {
          key: l.source_document_id,
          kind: "dn",
          title: `ใบส่งของ ${l.dnDocNumber}`,
          dateLabel: dn?.issue_date ? docDate.date(dn.issue_date) : "",
          deliveredTotal: (dn?.line_items || []).reduce((sum, li) => sum + li.deliveredQty, 0),
          remainingTotal: (dn?.line_items || []).reduce(
            (sum, li) => sum + Math.max(0, li.remaining),
            0,
          ),
          lines: [],
        };
        dnGroups.push(group);
      }
      group.lines.push(l);
    }

    const filledDnGroups = dnGroups.filter((g) => g.lines.length > 0);
    return manualGroup && manualGroup.lines.length > 0
      ? [...filledDnGroups, manualGroup]
      : filledDnGroups;
  }, [invoiceLines, selectedDeliveryNotes, docDate]);

  const tax = useMemo(() => {
    return calculateTax(
      billableLines.map((l) => ({
        unit_price: l.unit_price,
        quantity: l.quantity,
        discount_percent: l.discount_percent,
        discount_amount: l.discount_amount,
      })),
      taxSnapshot.vatRegistered,
      taxSnapshot.vatRate,
      parseFloat(whtRate),
    );
  }, [billableLines, taxSnapshot.vatRate, taxSnapshot.vatRegistered, whtRate]);

  const invoiceSources = useMemo<InvoiceSource[]>(
    () =>
      selectedDeliveryNotes.map((dn) => {
        const dnLabel = dn.doc_number || dn.id.slice(0, 8);
        const dateLabel = dn.issue_date ? docDate.date(dn.issue_date) : "";
        return {
          id: dn.id,
          refItemName: `ใบส่งของ ${dnLabel}`,
          refLineNote: null,
          detailHeaderName: `ใบส่งของ ${dnLabel}`,
          detailHeaderNote: dn.issue_date ? `วันที่ส่งของ: ${dateLabel}` : null,
          lines: invoiceLines
            .filter((line) => line.source_document_id === dn.id)
            .map<InvoiceInputLine>((line) => ({
              source_line_item_id: line.source_line_item_id,
              item_name: line.item_name,
              line_note: line.line_note,
              item_sku: line.item_sku,
              item_type: line.item_type,
              unit: line.unit,
              unit_price: line.unit_price,
              quantity: line.quantity,
              base_quantity: line.base_quantity,
              discount_percent: line.discount_percent,
              discount_amount: line.discount_amount,
              qty_carton: line.qty_carton,
              carton_unit: line.carton_unit,
              source_delivered_qty: line.deliveredQty,
              source_unit_price: line.dnUnitPrice,
            })),
        };
      }),
    [selectedDeliveryNotes, invoiceLines, docDate],
  );

  const referenceEligibility = useMemo(() => {
    const editedQtyByKey = new Map<string, number>();
    for (const line of invoiceLines) {
      if (!line.source_document_id || !line.source_line_item_id) continue;
      const key = `${line.source_document_id}::${line.source_line_item_id}`;
      editedQtyByKey.set(key, (editedQtyByKey.get(key) || 0) + (Number(line.quantity) || 0));
    }
    return checkReferenceModeEligibility(
      selectedDeliveryNotes.map((dn) => ({
        id: dn.id,
        label: dn.doc_number || dn.id.slice(0, 8),
        lines: dn.line_items.map((line) => ({
          source_line_item_id: line.id,
          source_quantity: line.deliveredQty,
          already_billed_quantity: line.billedQty,
          invoice_quantity: editedQtyByKey.get(`${dn.id}::${line.id}`) || 0,
        })),
      })),
    );
  }, [selectedDeliveryNotes, invoiceLines]);

  useEffect(() => {
    if (!referenceEligibility.allowed && pendingMode === "reference") {
      setPendingMode("detail");
    }
  }, [referenceEligibility.allowed, pendingMode]);

  const handleModeChange = (mode: InvoicePresentationMode) => {
    if (mode === "reference" && !referenceEligibility.allowed) return;
    setPendingMode(mode);
  };

  const manualInvoiceLines = useMemo<InvoiceInputLine[]>(
    () =>
      invoiceLines
        .filter((line) => !line.source_document_id)
        .map((line) => ({
          item_name: line.item_name,
          line_note: line.line_note,
          item_sku: line.item_sku,
          item_type: line.item_type,
          unit: line.unit,
          unit_price: line.unit_price,
          quantity: line.quantity,
          base_quantity: line.base_quantity,
          discount_percent: line.discount_percent,
          discount_amount: line.discount_amount,
          qty_carton: line.qty_carton,
          carton_unit: line.carton_unit,
        })),
    [invoiceLines],
  );

  const detailRecords = useMemo(
    () =>
      buildInvoiceLineRecords({
        mode: "detail",
        sources: invoiceSources,
        manualLines: manualInvoiceLines,
      }),
    [invoiceSources, manualInvoiceLines],
  );
  const referenceRecords = useMemo(
    () =>
      buildInvoiceLineRecords({
        mode: "reference",
        sources: invoiceSources,
        manualLines: manualInvoiceLines,
      }),
    [invoiceSources, manualInvoiceLines],
  );
  const detailPreview = useMemo(
    () => buildInvoicePreview(detailRecords, "detail"),
    [detailRecords],
  );
  const referencePreview = useMemo(
    () =>
      buildInvoicePreview(
        referenceRecords,
        "reference",
        new Map(
          selectedDeliveryNotes.map((dn) => [
            dn.id,
            dn.issue_date ? docDate.date(dn.issue_date) : null,
          ]),
        ),
      ),
    [referenceRecords, selectedDeliveryNotes, docDate],
  );
  const billableSourceCount = useMemo(
    () =>
      invoiceSources.filter((source) => source.lines.some((line) => line.quantity > EPS)).length,
    [invoiceSources],
  );

  const clearStepMessages = () => {
    setStepError(null);
    setError("");
  };

  const toggleDn = (id: string) => {
    clearStepMessages();
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const updateLine = (key: string, patch: Partial<EditableInvoiceLine>) => {
    clearStepMessages();
    setInvoiceLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  const addManualLine = () => {
    clearStepMessages();
    setInvoiceLines((prev) => [
      ...prev,
      {
        key: `manual-${Date.now()}-${prev.length}`,
        source_document_id: "",
        source_line_item_id: "",
        dnDocNumber: "รายการเพิ่มเติม",
        item_name: "",
        unit: "ชิ้น",
        unit_price: 0,
        quantity: 1,
        line_note: "",
        item_sku: null,
        item_type: "product",
        discount_percent: 0,
        discount_amount: 0,
        qty_carton: null,
        carton_unit: null,
        base_quantity: null,
        deliveredQty: 0,
        billedQty: 0,
        maxQty: MANUAL_MAX,
        dnUnitPrice: 0,
      },
    ]);
  };

  const removeLine = (key: string) => {
    clearStepMessages();
    setInvoiceLines((prev) => prev.filter((l) => l.key !== key));
  };

  const handleSave = async (mode: InvoicePresentationMode) => {
    if (!userId || !selectedCustomer || selectedDeliveryNotes.length === 0) return;
    if (billableLines.length === 0) {
      setError("ยังไม่มีรายการที่จะออกบิล (ระบุจำนวนที่มากกว่า 0)");
      focusFormAlert("invoicedn-step-error");
      return;
    }
    if (mode === "reference" && !referenceEligibility.allowed) {
      setError(
        referenceEligibility.reason || "โหมดอ้างอิงใช้ได้เฉพาะเมื่อออกบิลเต็มจำนวนเอกสารต้นทาง",
      );
      return;
    }

    // Guardrail: never bill more than the remaining (delivered - already billed) qty.
    for (const l of billableLines) {
      if (l.quantity > l.maxQty + EPS) {
        setError(`จำนวนที่จะออกบิลของ "${l.item_name}" มากกว่ายอดคงเหลือ (${l.maxQty})`);
        return;
      }
    }

    setSaving(true);
    setError("");

    try {
      // The preview and the payload share one builder, so they can never drift.
      const lineRecords = mode === "detail" ? detailRecords : referenceRecords;
      // Frozen section membership per DN (billing-time snapshot): the invoice
      // prints one group per marker-led section. Computed from the DN's own
      // lines here; persisted onto the invoice lines after creation.
      const sectionByDn = new Map(
        selectedDeliveryNotes.map((dn) => [dn.id, getDnLineSectionMap(dn.line_items || [])]),
      );

      // Transactional path: invoice + lines + DN links + source status flips +
      // stock all commit together or not at all (see create_invoice_from_sources).
      const { data: created, error: createError } = await supabase.rpc(
        "create_invoice_from_sources",
        {
          p_user_id: userId,
          p_document: {
            doc_type: "invoice",
            status: "sent",
            customer_id: selectedCustomer.id,
            deal_id: selectedDealId || null,
            doc_number: docNumberOverride || null,
            issue_date: issueDate,
            vat_registered: taxSnapshot.vatRegistered,
            vat_rate: taxSnapshot.vatRate,
            wht_rate: parseFloat(whtRate),
            discount_percent: 0,
            discount_amount: tax.discountAmount,
            subtotal: tax.subtotal,
            vat_amount: tax.vatAmount,
            total_amount: tax.total,
            wht_amount: tax.whtAmount,
            net_payable: tax.netPayable,
            note: note || null,
            customer_po_number: customerPo.trim() || null,
            task_name: taskName.trim() || null,
            dn_appendix: dnAppendix,
            show_dn_variance: mode === "detail" && showDnVariance,
            // Explicit attestation required by the server for any positive
            // reference-mode row (only reachable when referenceEligibility
            // confirms every selected source is billed in full).
            ...(mode === "reference" ? { reference_full_coverage: true } : {}),
            title: `ออกบิลรวม ${selectedCustomer.name}`,
            // Print-only tax-invoice title preset; null when not VAT-registered.
            print_title_variant: taxSnapshot.vatRegistered ? printTitleVariant || null : null,
          },
          p_lines: lineRecords,
          p_source_ids: selectedDeliveryNotes.map((dn) => dn.id),
        },
      );
      const record = Array.isArray(created) ? created[0] : created;
      if (createError || !record?.document_id)
        throw createError || new Error("ไม่สามารถสร้างใบแจ้งหนี้ได้");

      const warnings = (record as any).warnings as any[] | null;
      (warnings || []).forEach((w) =>
        toast.info(
          `${w.itemName} สต็อกไม่พอ (มี ${w.available} ${w.unit} แต่ใช้ ${w.requested} ${w.unit})`,
        ),
      );

      // Freeze multi-section headers: the RPC snapshots the legacy single
      // dn_so_header onto the fresh link; DNs grouped with section-marker
      // lines carry their headers on markers instead — persist the
      // newline-joined value so the invoice prints one line per section.
      // Later DN edits still can't change the frozen value.
      for (const dn of selectedDeliveryNotes) {
        if (((dn as { dn_so_header?: string | null }).dn_so_header || "").trim()) continue;
        const sections = getDnSectionHeaders(dn.line_items || []);
        if (sections.length === 0) continue;
        const { data: link } = await supabase
          .from("invoice_delivery_notes")
          .select("id, so_header")
          .eq("invoice_id", record.document_id)
          .eq("delivery_note_id", dn.id)
          .maybeSingle();
        if (!link || ((link as { so_header?: string | null }).so_header || "").trim()) continue;
        const { error: freezeError } = await supabase
          .from("invoice_delivery_notes")
          .update({ so_header: joinDnSectionHeaders(sections) })
          .eq("id", (link as { id: string }).id);
        if (freezeError) {
          toast.error(
            `บันทึกหัวข้อกลุ่มของ ${dn.doc_number || ""} ไม่สำเร็จ: ${freezeError.message}`,
          );
        }
      }

      // Freeze section membership: one printed group per DN section.
      // Post-create updates (RLS allows; the RPC stays untouched). Any
      // failure degrades to the legacy single group — never blocks billing.
      for (const dn of selectedDeliveryNotes) {
        const secMap = sectionByDn.get(dn.id);
        if (!secMap) continue;
        const bySection = new Map<number, string[]>();
        for (const l of billableLines) {
          if (l.source_document_id !== dn.id || !l.source_line_item_id) continue;
          const s = secMap.get(l.source_line_item_id);
          if (s == null) continue;
          const ids = bySection.get(s) || [];
          ids.push(l.source_line_item_id);
          bySection.set(s, ids);
        }
        for (const [s, ids] of bySection) {
          const { error: sectionError } = await supabase
            .from("document_line_items")
            .update({ source_section: s })
            .eq("document_id", record.document_id)
            .in("source_line_item_id", ids);
          if (sectionError) {
            toast.error(
              sectionError.message.includes("source_section")
                ? "บันทึกกลุ่มหัวข้อของใบแจ้งหนี้ยังไม่มีผล — กรุณารัน migration add_line_items_source_section.sql"
                : `บันทึกกลุ่มหัวข้อของ ${dn.doc_number || ""} ไม่สำเร็จ: ${sectionError.message}`,
            );
          }
        }
      }

      toast.success("สร้างใบแจ้งหนี้จากใบส่งของแล้ว");
      warmPdfAfterFinalize(record.document_id);
      navigate(`/deals/${record.deal_id}`);
    } catch (err: any) {
      setError(err.message || "เกิดข้อผิดพลาดในการสร้างใบแจ้งหนี้");
      toast.error(err.message || "เกิดข้อผิดพลาด");
    } finally {
      setSaving(false);
    }
  };

  const canSave = Boolean(
    selectedCustomer && selectedDeliveryNotes.length > 0 && billableLines.length > 0,
  );

  const confirmWarnings: InvoiceConfirmWarning[] = [];
  if (taxSnapshot.mixed) {
    confirmWarnings.push({
      tone: "warning",
      title: "ใบส่งของที่เลือกมีการตั้งค่าภาษีไม่ตรงกัน",
      description: "ระบบจะใช้การตั้งค่าภาษีจากใบส่งของใบแรกในรายการ",
    });
  }
  if (hasMixedDeals) {
    confirmWarnings.push({
      tone: "info",
      title: "ใบส่งของที่เลือกมาจากหลายงานขาย",
      description: "ระบบจะรวมเป็นใบแจ้งหนี้เดียวในงานขายใหม่ และเก็บใบส่งของไว้กับงานขายเดิม",
    });
  }

  const openConfirm = () => {
    if (!canSave || saving) return;
    setError("");
    setPendingMode("detail");
    setConfirmOpen(true);
  };

  const wizardValidation = useMemo(
    () => ({
      customerId: selectedCustomer?.id ?? selectedCustomerId ?? null,
      issueDate,
      selectedSourceCount: selectedDeliveryNotes.length,
      billableItemCount: billableLines.length,
    }),
    [
      billableLines.length,
      issueDate,
      selectedCustomer?.id,
      selectedCustomerId,
      selectedDeliveryNotes.length,
    ],
  );
  const step1Done = validateInvoiceFromDeliveryNotesWizardStep(1, wizardValidation).ok;
  const step2Done = validateInvoiceFromDeliveryNotesWizardStep(2, wizardValidation).ok;
  const step3Done = validateInvoiceFromDeliveryNotesWizardStep(3, wizardValidation).ok;
  const step4Done = validateInvoiceFromDeliveryNotesWizardStep(4, wizardValidation).ok;
  const wizardLoading = customersLoading || loadingDns || !preselectedDnSettled;
  const bannerMessage = stepError || error;

  const step1Summary = invoiceFromDeliveryNotesStep1Summary({
    customerName: selectedCustomer?.name,
    issueDateLabel: issueDate ? docDate.date(issueDate) : "",
  });
  const step2Summary = invoiceFromDeliveryNotesSourcesSummary({
    selectedCount: selectedDeliveryNotes.length,
    documentNumbers: selectedDeliveryNotes.map((dn) => dn.doc_number || dn.id.slice(0, 8)),
  });
  const step3Summary = invoiceFromDeliveryNotesItemsSummary(
    billableLines.length,
    formatCurrency(tax.total),
  );
  const step4Summary = invoiceFromDeliveryNotesOptionsSummary({
    appendixSelected: dnAppendixEnabled && selectedDeliveryNotes.length > 0 && dnAppendix,
  });
  const step5Summary = invoiceFromDeliveryNotesSummaryStepSummary(
    billableLines.length,
    formatCurrency(tax.netPayable),
  );

  const handleWizardNext = () => {
    const result = validateInvoiceFromDeliveryNotesWizardStep(step, wizardValidation);
    if (!result.ok) {
      setStepError(result.error);
      focusFormAlert("invoicedn-step-error");
      return;
    }
    clearStepMessages();
    setStep((current) => adjacentInvoiceFromDeliveryNotesWizardStep(current, "next"));
  };

  const handleWizardBack = () => {
    clearStepMessages();
    setStep((current) => adjacentInvoiceFromDeliveryNotesWizardStep(current, "back"));
  };

  /** Open an accordion step; future steps validate every earlier step first. */
  const handleStepOpen = (target: InvoiceFromDeliveryNotesWizardStep) => {
    if (target === step) return;
    if (target < step) {
      clearStepMessages();
      setStep(target);
      return;
    }
    const result = navigateInvoiceFromDeliveryNotesWizardStep(step, target, wizardValidation);
    if (!result.ok) {
      setStepError(result.error);
      if (result.step !== step) setStep(result.step);
      focusFormAlert("invoicedn-step-error");
      return;
    }
    clearStepMessages();
    setStep(result.step);
  };

  return (
    <>
      <AppShell title="ออกใบแจ้งหนี้จากใบส่งของ" showBack>
        <div className="pb-4">
          <FormStepHeader
            title="ออกใบแจ้งหนี้จากใบส่งของ"
            steps={INVOICE_FROM_DELIVERY_NOTES_WIZARD_STEPS}
            step={step}
            progressLabel="ขั้นตอนออกใบแจ้งหนี้จากใบส่งของ"
          />

          <div className="mt-4 space-y-3">
            {bannerMessage && (
              <div
                id="invoicedn-step-error"
                role="alert"
                tabIndex={-1}
                className="flex items-start gap-2 rounded-control border border-danger-border bg-danger-soft px-3 py-2 text-label font-medium leading-5 text-danger-text focus:outline-none focus-visible:ring-2 focus-visible:ring-danger-border"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <p>{bannerMessage}</p>
              </div>
            )}

            {clientProfile?.vat_registered && (
              <div className="flex items-start gap-3 rounded-control border border-warning-border bg-warning-soft p-3 text-body text-warning-text">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p className="font-medium">โปรดยืนยันเวลาการออกใบกำกับภาษีกับบัญชีของคุณ</p>
                  <p className="mt-0.5 text-label leading-5">
                    ระบบรองรับการรวมใบส่งของหลายใบเพื่อออกใบกำกับภาษีภายหลัง แต่กิจการ VAT
                    ควรตรวจสอบจุดรับรู้ภาษีให้ถูกต้อง
                  </p>
                </div>
              </div>
            )}

            {taxSnapshot.mixed && (
              <div className="flex items-start gap-3 rounded-control border border-warning-border bg-warning-soft p-3 text-body text-warning-text">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p className="font-medium">ใบส่งของที่เลือกมีการตั้งค่าภาษีไม่ตรงกัน</p>
                  <p className="mt-0.5 text-label leading-5">
                    ระบบจะใช้การตั้งค่าภาษีจากใบส่งของใบแรกในรายการ โปรดตรวจสอบก่อนสร้างใบแจ้งหนี้
                  </p>
                </div>
              </div>
            )}

            {hasMixedDeals && (
              <div className="flex items-start gap-3 rounded-control border border-primary-border bg-primary-soft p-3 text-body text-primary-deep">
                <FileStack className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p className="font-medium">ใบส่งของที่เลือกมาจากหลายงานขาย</p>
                  <p className="mt-0.5 text-label leading-5">
                    ระบบจะรวมออกเป็นใบแจ้งหนี้เดียวในงานขายใหม่
                    ใบส่งของทุกใบยังคงอยู่กับงานขายเดิมของตัวเอง
                    และสามารถแยกออกจากใบแจ้งหนี้ย้อนหลังได้
                  </p>
                </div>
              </div>
            )}

            <FormAccordionStep
              step={1}
              id="invoicedn-step-customer"
              title={invoiceFromDeliveryNotesWizardStepName(1)}
              active={step === 1}
              done={visitedSteps.has(1) && step1Done}
              summary={step1Summary}
              onOpen={() => handleStepOpen(1)}
            >
              {customersLoading ? (
                <Spinner />
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-label font-medium text-ink-600">ลูกค้า</label>
                    {selectedCustomer ? (
                      <div className="flex items-start justify-between gap-3 rounded-card border border-card-border bg-paper-soft p-3">
                        <div className="min-w-0">
                          <div className="text-body font-medium text-ink-900">
                            {selectedCustomer.name}
                          </div>
                          {selectedCustomer.tax_id && (
                            <div className="mt-1 text-label text-ink-500">
                              เลขผู้เสียภาษี: {selectedCustomer.tax_id}
                            </div>
                          )}
                          {selectedCustomer.address && (
                            <div className="mt-1 line-clamp-2 text-label text-ink-500">
                              {selectedCustomer.address}
                            </div>
                          )}
                          {(!selectedCustomer.tax_id || !selectedCustomer.address) && (
                            <div className="mt-1 text-label text-warning-text">
                              ข้อมูลลูกค้ายังไม่ครบสำหรับเอกสารภาษี
                            </div>
                          )}
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setCustomerPickerOpen(true)}
                        >
                          เปลี่ยน
                        </Button>
                      </div>
                    ) : (
                      <Button
                        variant="secondary"
                        className="w-full justify-center"
                        onClick={() => setCustomerPickerOpen(true)}
                      >
                        เลือกลูกค้า
                      </Button>
                    )}
                    <CustomerPickerModal
                      open={customerPickerOpen}
                      customers={customers}
                      selectedCustomerId={selectedCustomerId}
                      taxSensitive
                      onClose={() => setCustomerPickerOpen(false)}
                      onSelect={(customer) => {
                        clearStepMessages();
                        if (customer.id === selectedCustomerIdRef.current) return;
                        selectedCustomerIdRef.current = customer.id;
                        setLoadingDns(true);
                        setSelectedCustomerId(customer.id);
                      }}
                      onCreate={async (customer) => addCustomer(customer)}
                    />
                  </div>
                  <div className="sm:col-span-2 rounded-card border border-card-border bg-white p-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-body font-medium text-ink-900">
                            วันที่ใบแจ้งหนี้ <span className="text-danger">*</span>
                          </span>
                          {issueDate ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-paid-bg px-2 py-0.5 text-label font-medium text-paid-text">
                              <Check className="h-3 w-3" />
                              เลือกแล้ว
                            </span>
                          ) : (
                            <span className="rounded-full bg-pending-bg px-2 py-0.5 text-label font-medium text-pending-text">
                              จำเป็น — ยังไม่เลือก
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-label leading-5 text-ink-500">
                          {issueDate ? (
                            <>
                              {docDate.date(issueDate)} ·{" "}
                              {new Date(`${issueDate}T00:00:00`).toLocaleDateString("th-TH", {
                                weekday: "long",
                              })}
                            </>
                          ) : (
                            "แตะปฏิทินเพื่อเลือกวันที่ออกใบแจ้งหนี้ — ต้องเลือกก่อนบันทึก"
                          )}
                        </div>
                        <p className="mt-1 text-label leading-4 text-ink-400">
                          ใช้เป็นวันที่ออกใบแจ้งหนี้/ใบกำกับภาษี และวันที่ในเลขที่เอกสาร
                        </p>
                      </div>
                      <div className="w-full sm:w-56">
                        <DateInput
                          id="invoice-issue-date"
                          value={issueDate}
                          onChange={(event) => {
                            clearStepMessages();
                            setIssueDate(event.target.value);
                          }}
                          aria-label="วันที่ใบแจ้งหนี้"
                        />
                      </div>
                    </div>
                  </div>
                  <div className="sm:col-span-2 overflow-hidden rounded-card border border-card-border bg-paper-soft">
                    <button
                      type="button"
                      onClick={() => setDateExpanded((prev) => !prev)}
                      className="flex w-full items-center justify-between gap-3 p-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                    >
                      <div>
                        <div className="text-label font-medium text-ink-700">ช่วงวันที่ส่งของ</div>
                        <div className="mt-0.5 text-label text-ink-500">{dateRangeSummary}</div>
                      </div>
                      <ChevronDown
                        className={`h-4 w-4 shrink-0 text-ink-400 transition-transform ${dateExpanded ? "rotate-180" : ""}`}
                      />
                    </button>
                    {dateExpanded && (
                      <div className="border-t border-card-border p-3">
                        <div className="mb-2 text-label text-ink-500">
                          ใช้กรองใบส่งของที่พร้อมนำมาออกใบแจ้งหนี้
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {(
                            [
                              ["thisMonth", "เดือนนี้"],
                              ["previousMonth", "เดือนก่อน"],
                              ["last90Days", "ย้อนหลัง 90 วัน"],
                              ["all", "ทั้งหมด"],
                            ] as const
                          ).map(([preset, label]) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => {
                                clearStepMessages();
                                setDatePreset(preset);
                                if (preset === "all") {
                                  setDateFrom("");
                                  setDateTo("");
                                } else if (preset === "last90Days") {
                                  setDateFrom(defaultDeliveryNoteStartString(businessToday));
                                  setDateTo(businessToday);
                                } else {
                                  const range = monthRange(
                                    businessToday,
                                    preset === "previousMonth" ? -1 : 0,
                                  );
                                  setDateFrom(range.from);
                                  setDateTo(preset === "thisMonth" ? businessToday : range.to);
                                }
                              }}
                              className={`rounded-full border px-2.5 py-1 text-label font-medium transition-colors ${datePreset === preset ? "border-primary bg-primary text-white" : "border-line bg-white text-ink-600 hover:border-primary/40"}`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        <div className="mt-3 grid gap-3 sm:grid-cols-2">
                          <div>
                            <label className="mb-1 block text-label font-medium text-ink-600">
                              ตั้งแต่วันที่
                            </label>
                            <DateInput
                              value={dateFrom}
                              onChange={(event) => {
                                clearStepMessages();
                                setDatePreset("custom");
                                setDateFrom(event.target.value);
                              }}
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-label font-medium text-ink-600">
                              ถึงวันที่
                            </label>
                            <DateInput
                              value={dateTo}
                              onChange={(event) => {
                                clearStepMessages();
                                setDatePreset("custom");
                                setDateTo(event.target.value);
                              }}
                            />
                          </div>
                        </div>
                        {datePreset === "all" ? (
                          <div className="mt-2 text-label text-ink-500">
                            แสดงใบส่งของที่พร้อมออกใบแจ้งหนี้ทั้งหมด
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>
                  <p className="text-label leading-5 text-ink-500 sm:col-span-2">
                    ระบบแสดงเฉพาะรายการที่ยังไม่ถูกออกใบแจ้งหนี้ (คงเหลือหลังหักยอดที่ออกไปแล้ว)
                    สามารถออกบิลทีละส่วนได้
                  </p>
                </div>
              )}
            </FormAccordionStep>

            <FormAccordionStep
              step={2}
              id="invoicedn-step-dns"
              title={invoiceFromDeliveryNotesWizardStepName(2)}
              active={step === 2}
              done={visitedSteps.has(2) && step2Done}
              summary={step2Summary}
              onOpen={() => handleStepOpen(2)}
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-label leading-5 text-ink-500">
                  เลือกใบส่งของที่ต้องการออกบิล ระบบรองรับการออกบิลทีละส่วน (Partial)
                </p>
                {deliveryNotes.length > 0 ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      clearStepMessages();
                      if (selectedIds.size === deliveryNotes.length) setSelectedIds(new Set());
                      else setSelectedIds(new Set(deliveryNotes.map((dn) => dn.id)));
                    }}
                  >
                    {selectedIds.size === deliveryNotes.length ? "ล้างที่เลือก" : "เลือกทั้งหมด"}
                  </Button>
                ) : null}
              </div>
              {selectedCustomerId ? (
                <div className="mb-3">
                  <div className="overflow-hidden rounded-card border border-card-border bg-paper-soft">
                    <button
                      type="button"
                      onClick={() => setDateExpanded((prev) => !prev)}
                      className="flex w-full items-center justify-between gap-3 p-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                    >
                      <div>
                        <div className="text-label font-medium text-ink-700">ช่วงวันที่ส่งของ</div>
                        <div className="mt-0.5 text-label text-ink-500">{dateRangeSummary}</div>
                      </div>
                      <ChevronDown
                        className={`h-4 w-4 shrink-0 text-ink-400 transition-transform ${dateExpanded ? "rotate-180" : ""}`}
                      />
                    </button>
                    {dateExpanded && (
                      <div className="border-t border-card-border p-3">
                        <div className="mb-2 text-label text-ink-500">
                          ใช้กรองใบส่งของที่พร้อมนำมาออกใบแจ้งหนี้
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {(
                            [
                              ["thisMonth", "เดือนนี้"],
                              ["previousMonth", "เดือนก่อน"],
                              ["last90Days", "ย้อนหลัง 90 วัน"],
                              ["all", "ทั้งหมด"],
                            ] as const
                          ).map(([preset, label]) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => {
                                clearStepMessages();
                                setDatePreset(preset);
                                if (preset === "all") {
                                  setDateFrom("");
                                  setDateTo("");
                                } else if (preset === "last90Days") {
                                  setDateFrom(defaultDeliveryNoteStartString(businessToday));
                                  setDateTo(businessToday);
                                } else {
                                  const range = monthRange(
                                    businessToday,
                                    preset === "previousMonth" ? -1 : 0,
                                  );
                                  setDateFrom(range.from);
                                  setDateTo(preset === "thisMonth" ? businessToday : range.to);
                                }
                              }}
                              className={`rounded-full border px-2.5 py-1 text-label font-medium transition-colors ${datePreset === preset ? "border-primary bg-primary text-white" : "border-line bg-white text-ink-600 hover:border-primary/40"}`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        <div className="mt-3 grid gap-3 sm:grid-cols-2">
                          <div>
                            <label className="mb-1 block text-label font-medium text-ink-600">
                              ตั้งแต่วันที่
                            </label>
                            <DateInput
                              value={dateFrom}
                              onChange={(event) => {
                                clearStepMessages();
                                setDatePreset("custom");
                                setDateFrom(event.target.value);
                              }}
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-label font-medium text-ink-600">
                              ถึงวันที่
                            </label>
                            <DateInput
                              value={dateTo}
                              onChange={(event) => {
                                clearStepMessages();
                                setDatePreset("custom");
                                setDateTo(event.target.value);
                              }}
                            />
                          </div>
                        </div>
                        {datePreset === "all" ? (
                          <div className="mt-2 text-label text-ink-500">
                            แสดงใบส่งของที่พร้อมออกใบแจ้งหนี้ทั้งหมด
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>
                  <p className="mt-2 text-label leading-5 text-ink-500">
                    ระบบแสดงเฉพาะรายการที่ยังไม่ถูกออกใบแจ้งหนี้ (คงเหลือหลังหักยอดที่ออกไปแล้ว)
                    สามารถออกบิลทีละส่วนได้
                  </p>
                </div>
              ) : null}
              {loadingDns ? (
                <Spinner />
              ) : !selectedCustomerId ? (
                <EmptyState
                  title="เลือกลูกค้าก่อน"
                  description="ระบบจะแสดงใบส่งของที่ส่งแล้วและยังไม่ถูกนำไปออกใบแจ้งหนี้"
                />
              ) : deliveryNotes.length === 0 ? (
                <EmptyState
                  title="ไม่พบใบส่งของที่พร้อมออกใบแจ้งหนี้"
                  description="ใบส่งของทั้งหมดอาจถูกออกใบแจ้งหนี้ครบแล้ว หรือลองเปลี่ยนช่วงวันที่"
                />
              ) : (
                <div className="space-y-2">
                  {deliveryNotes.map((dn) => (
                    <button
                      key={dn.id}
                      type="button"
                      onClick={() => toggleDn(dn.id)}
                      className={`w-full rounded-card border p-3 text-left transition-colors ${selectedIds.has(dn.id) ? "border-primary bg-primary-soft" : "border-card-border bg-white hover:bg-paper-field"}`}
                    >
                      <div className="flex items-start gap-3">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(dn.id)}
                          onChange={() => toggleDn(dn.id)}
                          onClick={(event) => event.stopPropagation()}
                          className="mt-1"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-ink-900">
                              {dn.doc_number || "ไม่มีเลขเอกสาร"}
                            </span>
                            <span className="text-label text-ink-500">
                              {docDate.date(dn.issue_date)}
                            </span>
                          </div>
                          <div className="mt-1 text-label leading-5 text-ink-500">
                            {buildItemSummary(
                              dn.line_items.map((l) => ({ ...l, quantity: l.remaining })),
                            )}
                          </div>
                        </div>
                        <div className="shrink-0 text-right text-label text-ink-500">
                          <div>{dn.line_items.length} รายการ</div>
                          <div className="mt-1 font-medium text-ink-700">
                            ฿
                            {formatCurrency(
                              dn.line_items.reduce((sum, l) => sum + lineNetFromLine(l), 0),
                            )}
                          </div>
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </FormAccordionStep>

            <FormAccordionStep
              step={3}
              id="invoicedn-step-lines"
              title={invoiceFromDeliveryNotesWizardStepName(3)}
              active={step === 3}
              done={visitedSteps.has(3) && step3Done}
              summary={step3Summary}
              onOpen={() => handleStepOpen(3)}
            >
              <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                <p className="text-label leading-5 text-ink-500">
                  รายการคัดลอกจากใบส่งของ สามารถแก้ไขจำนวน ราคา รายละเอียด
                  และส่วนลดได้ก่อนสร้างใบแจ้งหนี้
                </p>
                <div className="rounded-full bg-paper-warm px-2.5 py-1 text-label text-ink-600">
                  {selectedDeliveryNotes.length} ใบส่งของ / {invoiceLines.length} รายการต้นทาง
                </div>
              </div>
              {billableLines.length === 0 ? (
                <EmptyState
                  title="ยังไม่มีรายการที่จะออกบิล"
                  description="เลือกใบส่งของด้านบน จากนั้นปรับจำนวนที่ต้องการออกบิล (คงเหลือสามารถออกทีหลังได้)"
                />
              ) : (
                <div className="space-y-4">
                  {lineGroups.map((group) => (
                    <div
                      key={group.key}
                      className={`overflow-hidden rounded-card border ${group.kind === "manual" ? "border-dashed border-line-strong" : "border-card-border"}`}
                    >
                      <div
                        className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 ${group.kind === "manual" ? "bg-paper-warm/60" : "bg-paper-soft"}`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className={`rounded-control px-2 py-0.5 text-label font-semibold ${group.kind === "manual" ? "bg-line-faint text-ink-600" : "bg-primary/10 text-primary"}`}
                          >
                            {group.title}
                          </span>
                          {group.dateLabel && (
                            <span className="truncate text-label text-ink-500">
                              {group.dateLabel}
                            </span>
                          )}
                        </div>
                        <span className="whitespace-nowrap text-label text-ink-500">
                          {group.kind === "dn"
                            ? `ส่งแล้ว ${trimQty(group.deliveredTotal)} / คงเหลือ ${trimQty(group.remainingTotal)} · ${group.lines.length} รายการ`
                            : `${group.lines.length} รายการ`}
                        </span>
                      </div>
                      <div className="overflow-x-auto">
                        <div className="min-w-[620px]">
                          <LineGridHeaderRow />
                          <div className="divide-y divide-card-border">
                            {group.lines.map((l) => {
                              const qtyChanged =
                                l.deliveredQty > 0 && Math.abs(l.quantity - l.deliveredQty) > EPS;
                              const priceChanged =
                                l.dnUnitPrice > 0 && Math.abs(l.unit_price - l.dnUnitPrice) > EPS;
                              return (
                                <div
                                  key={l.key}
                                  className="grid grid-cols-[minmax(180px,1fr)_78px_58px_98px_62px_100px_30px] items-start gap-x-2 px-3 py-2"
                                >
                                  <div className="min-w-0">
                                    <input
                                      value={l.item_name}
                                      onChange={(event) =>
                                        updateLine(l.key, { item_name: event.target.value })
                                      }
                                      placeholder="ชื่อรายการ"
                                      className="w-full rounded-control border border-transparent bg-paper-field px-2 py-1.5 text-body font-medium text-ink-900 outline-none transition-colors placeholder:font-normal placeholder:text-ink-400 hover:border-line focus:border-primary focus:bg-white focus:ring-2 focus:ring-primary/20"
                                    />
                                    <input
                                      value={l.line_note}
                                      onChange={(event) =>
                                        updateLine(l.key, { line_note: event.target.value })
                                      }
                                      placeholder="+ รายละเอียด / สเปค"
                                      className="mt-1 w-full rounded-control border border-transparent bg-transparent px-2 py-1 text-label text-ink-500 outline-none transition-colors placeholder:text-ink-300 hover:bg-paper-field focus:bg-paper-field focus:text-ink-900"
                                    />
                                  </div>
                                  <div>
                                    <NumericInput
                                      bare
                                      value={l.quantity}
                                      maxFractionDigits={3}
                                      // The field must not show a number the
                                      // system will not bill: what was delivered
                                      // is the ceiling, and the clamp shows.
                                      maxValue={l.maxQty}
                                      onValueChange={(next) =>
                                        updateLine(l.key, {
                                          quantity: Math.max(0, Math.min(next, l.maxQty)),
                                        })
                                      }
                                      className={numericInputClass(false)}
                                    />
                                    {qtyChanged && (
                                      <div className="mt-0.5 text-right text-label leading-3 text-ink-400">
                                        DN: {trimQty(l.deliveredQty)}
                                      </div>
                                    )}
                                  </div>
                                  <div>
                                    <input
                                      value={l.unit}
                                      onChange={(event) =>
                                        updateLine(l.key, { unit: event.target.value })
                                      }
                                      className="w-full rounded-control border border-card-border bg-white px-2 py-1.5 text-body text-ink-900 outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-primary/20"
                                    />
                                  </div>
                                  <div>
                                    <NumericInput
                                      bare
                                      value={l.unit_price}
                                      maxFractionDigits={2}
                                      onValueChange={(next) =>
                                        updateLine(l.key, { unit_price: Math.max(0, next) })
                                      }
                                      className={numericInputClass(priceChanged)}
                                    />
                                    {priceChanged && (
                                      <div className="mt-0.5 text-right text-label font-medium leading-3 text-warning-text">
                                        DN: {trimQty(l.dnUnitPrice)}
                                      </div>
                                    )}
                                  </div>
                                  <div>
                                    <NumericInput
                                      bare
                                      value={l.discount_percent}
                                      maxFractionDigits={2}
                                      onValueChange={(next) =>
                                        updateLine(l.key, {
                                          discount_percent: Math.max(0, Math.min(100, next)),
                                          discount_amount: 0,
                                        })
                                      }
                                      className={numericInputClass(false)}
                                    />
                                  </div>
                                  <div className="pt-1.5 text-right text-body font-semibold tabular-nums text-ink-900">
                                    {formatCurrency(invoiceLineNet(l))}
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => removeLine(l.key)}
                                    aria-label="ลบรายการ"
                                    className="mx-auto mt-1.5 text-ink-300 transition-colors hover:text-danger-text"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                  <Button
                    variant="secondary"
                    className="w-full justify-center"
                    onClick={addManualLine}
                  >
                    + เพิ่มรายการเพิ่มเติม (ค่าขนส่ง / ส่วนต่าง)
                  </Button>
                </div>
              )}
            </FormAccordionStep>

            <FormAccordionStep
              step={4}
              id="invoicedn-step-options"
              title={invoiceFromDeliveryNotesWizardStepName(4)}
              active={step === 4}
              done={visitedSteps.has(4) && step4Done}
              summary={step4Summary}
              onOpen={() => handleStepOpen(4)}
            >
              <p className="mb-2 text-label leading-4 text-ink-400">
                ตัวเลือกเหล่านี้มีผลต่อเอกสาร PDF เท่านั้น
              </p>
              <div className="divide-y divide-card-border">
                <div className="py-3 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-body font-medium text-ink-800">รูปแบบเอกสาร</div>
                      <p className="mt-0.5 text-label leading-5 text-ink-500">
                        เลือกโหมดรายละเอียดหรือโหมดอ้างอิงในขั้นตอนตรวจสอบก่อนสร้าง
                      </p>
                    </div>
                    <span className="text-label text-ink-400">เลือกตอนยืนยัน</span>
                  </div>
                </div>
                {dnAppendixEnabled && selectedDeliveryNotes.length > 0 && (
                  <DocumentOptionRow
                    label="แนบภาคผนวกรายละเอียดการส่งของ"
                    badge="ใบส่งของ"
                    description="PDF แสดงรายการแบบกระชับ และแนบตารางเปรียบเทียบ ส่งแล้ว vs เรียกเก็บ ตามใบส่งของท้ายเอกสาร"
                    checked={dnAppendix}
                    onChange={(checked) => {
                      clearStepMessages();
                      setDnAppendix(checked);
                    }}
                  />
                )}
              </div>
            </FormAccordionStep>

            <FormAccordionStep
              step={5}
              id="invoicedn-step-summary"
              title={invoiceFromDeliveryNotesWizardStepName(5)}
              active={step === 5}
              done={visitedSteps.has(5) && step1Done && step2Done && step3Done && step4Done}
              summary={step5Summary}
              onOpen={() => handleStepOpen(5)}
            >
              <div className="space-y-3">
                <Select
                  label="ภาษีหัก ณ ที่จ่าย"
                  value={whtRate}
                  onChange={(event) => {
                    clearStepMessages();
                    setWhtRate(event.target.value as WhtRate);
                  }}
                >
                  {WHT_RATE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
                <PoTaskFields
                  taskName={taskName}
                  onTaskNameChange={(value) => {
                    clearStepMessages();
                    setTaskName(value);
                  }}
                  customerPo={customerPo}
                  onCustomerPoChange={(value) => {
                    clearStepMessages();
                    setCustomerPo(value);
                  }}
                  taskSuggestions={referenceHistory.taskValues}
                  poSuggestions={referenceHistory.poValues}
                  sourceHint={poTaskDerivation.sourceHint}
                  poConflicts={poTaskDerivation.poConflicts}
                  taskConflicts={poTaskDerivation.taskConflicts}
                />
                <Input
                  label="บันทึก"
                  value={note}
                  onChange={(event) => {
                    clearStepMessages();
                    setNote(event.target.value);
                  }}
                  placeholder="เช่น รวมใบส่งของประจำเดือนนี้"
                />
                <div className="rounded-card border border-card-border bg-paper-soft p-3 text-body">
                  <div className="mb-2 flex items-center gap-2 text-label font-medium text-ink-500">
                    <FileStack className="h-3.5 w-3.5" />
                    รวม {selectedDeliveryNotes.length} ใบส่งของ / {billableLines.length}{" "}
                    รายการที่ออกบิล
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between">
                      <span>รวมก่อนภาษี</span>
                      <span>฿{formatCurrency(tax.subtotal)}</span>
                    </div>
                    {taxSnapshot.vatRegistered && (
                      <div className="flex justify-between">
                        <span>VAT {taxSnapshot.vatRate}%</span>
                        <span>฿{formatCurrency(tax.vatAmount)}</span>
                      </div>
                    )}
                    <div className="flex justify-between font-medium">
                      <span>รวมทั้งสิ้น</span>
                      <span>฿{formatCurrency(tax.total)}</span>
                    </div>
                    {tax.whtAmount > 0 && (
                      <div className="flex justify-between text-danger-text">
                        <span>หัก ณ ที่จ่าย {whtRate}%</span>
                        <span>-฿{formatCurrency(tax.whtAmount)}</span>
                      </div>
                    )}
                    <div className="flex justify-between border-t border-line-strong pt-2 text-title font-semibold">
                      <span>ยอดชำระสุทธิ</span>
                      <span>฿{formatCurrency(tax.netPayable)}</span>
                    </div>
                  </div>
                </div>
                <EditableDocNumber
                  value={docNumberOverride}
                  onChange={(value) => {
                    clearStepMessages();
                    setDocNumberOverride(value);
                  }}
                  placeholder="เลขที่ใบแจ้งหนี้ (เว้นว่าง = สร้างอัตโนมัติ)"
                  autoGenerate={async () =>
                    userId ? await resolveDocNumber(userId, "invoice", issueDate) : ""
                  }
                  className="mb-3"
                />
              </div>
            </FormAccordionStep>
          </div>

          <FormWizardFooter
            step={step}
            totalSteps={INVOICE_FROM_DELIVERY_NOTES_WIZARD_TOTAL_STEPS}
            onBack={handleWizardBack}
            onNext={handleWizardNext}
            nextDisabled={wizardLoading}
            saving={saving}
            context={`${selectedCustomer?.name || ""} · ${billableLines.length} รายการ`}
            totalLabel="ยอดสุทธิ"
            total={tax.netPayable}
            finalPrimary={{
              label: "ตรวจสอบและสร้างใบแจ้งหนี้",
              onClick: openConfirm,
              loading: saving,
              disabled: !canSave || saving,
            }}
          />
        </div>
      </AppShell>

      <InvoiceCreateConfirmModal
        open={confirmOpen}
        sourceLabel="ใบส่งของ"
        mode={pendingMode}
        onModeChange={handleModeChange}
        referenceModeAllowed={referenceEligibility.allowed}
        referenceModeUnavailableReason={referenceEligibility.reason}
        summary={{
          customerName: selectedCustomer?.name || "",
          issueDateLabel: docDate.date(issueDate),
          docNumberLabel: docNumberOverride.trim() || "สร้างอัตโนมัติ",
          sourceCount: billableSourceCount,
          itemCount: billableLines.length,
          poNumber: customerPo.trim() || null,
          taskName: taskName.trim() || null,
          note: note.trim() || null,
          appendix: dnAppendixEnabled && dnAppendix,
        }}
        detailPreview={detailPreview}
        referencePreview={referencePreview}
        totals={{
          subtotal: tax.subtotal,
          vat: tax.vatAmount,
          vatRate: taxSnapshot.vatRate,
          wht: tax.whtAmount,
          whtRate: parseFloat(whtRate),
          total: tax.total,
          net: tax.netPayable,
        }}
        warnings={confirmWarnings}
        variance={{
          checked: showDnVariance,
          onChange: setShowDnVariance,
          label: "แสดงส่วนต่างจากใบส่งของในใบกำกับภาษี",
          description: "พิมพ์จำนวน/ราคาที่เปลี่ยนไปจากใบส่งของต้นทาง เป็นหลักฐานประกอบใบกำกับภาษี",
        }}
        saving={saving}
        error={error}
        onCancel={() => {
          if (!saving) setConfirmOpen(false);
        }}
        onConfirm={() => {
          if (pendingMode === "reference" && !referenceEligibility.allowed) {
            setPendingMode("detail");
            return;
          }
          void handleSave(pendingMode);
        }}
      />
    </>
  );
}

function lineNetFromLine(l: DnLineWithRemaining) {
  const base = (Number(l.unit_price) || 0) * Math.max(0, l.remaining);
  return Math.max(
    0,
    base -
      (l.discount_percent > 0 ? (base * l.discount_percent) / 100 : Number(l.discount_amount) || 0),
  );
}
