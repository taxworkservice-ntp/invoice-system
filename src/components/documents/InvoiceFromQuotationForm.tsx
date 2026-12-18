import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, ChevronDown, FileStack, Trash2 } from "lucide-react";
import { AppShell } from "../layout/AppShell";
import { InvoiceCreateConfirmModal, type InvoiceConfirmWarning } from "./InvoiceCreateConfirmModal";
import { FormStepHeader } from "./FormStepHeader";
import { FormAccordionStep } from "./FormAccordionStep";
import { FormWizardFooter } from "./FormWizardFooter";
import { LineGridHeaderRow, LINE_GRID_COLS, numericInputClass } from "./lineGrid";
import { NumericInput } from "../ui/NumericInput";
import { Button } from "../ui/Button";
import { Input, Select } from "../ui/Input";
import { DateInput } from "../ui/DateInput";
import { StatusPill } from "../ui/StatusPill";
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
import {
  PRINT_TITLE_PRESETS,
  defaultInvoicePrintTitleVariant,
  readLastPrintTitleVariant,
  writeLastPrintTitleVariant,
} from "../../lib/docLabels";
import { businessTodayString, localTodayString } from "../../lib/devDate";
import { calculateTax } from "../../lib/tax";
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
  INVOICE_FROM_QUOTATION_WIZARD_ERRORS,
  INVOICE_FROM_QUOTATION_WIZARD_STEPS,
  INVOICE_FROM_QUOTATION_WIZARD_TOTAL_STEPS,
  adjacentInvoiceFromQuotationWizardStep,
  invoiceFromQuotationItemsSummary,
  invoiceFromQuotationOptionsSummary,
  invoiceFromQuotationSourcesSummary,
  invoiceFromQuotationStep1Summary,
  invoiceFromQuotationSummaryStepSummary,
  invoiceFromQuotationWizardStepName,
  navigateInvoiceFromQuotationWizardStep,
  validateInvoiceFromQuotationWizardStep,
  type InvoiceFromQuotationWizardStep,
} from "../../lib/invoiceFromQuotationWizard";
import { focusFormAlert } from "../../lib/formWizardDom";

const EPS = 1e-9;

function trimQty(value: number) {
  return String(Number((Number(value) || 0).toFixed(3)));
}
const MANUAL_MAX = 1e9;

type QtLineWithRemaining = DocumentLineItem & {
  quotedQty: number;
  billedQty: number;
  remaining: number;
};

type QuotationOption = Omit<Document, "line_items"> & {
  line_items: QtLineWithRemaining[];
  hasBillable: boolean;
};

type EditableInvoiceLine = {
  key: string;
  source_document_id: string;
  source_line_item_id: string;
  qtDocNumber: string;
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
  quotedQty: number;
  billedQty: number;
  maxQty: number;
  qtUnitPrice: number;
};

function defaultQuotationStartString(today = localTodayString()) {
  const [year, month, day] = today.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  date.setDate(date.getDate() - 90);
  return localTodayString(date);
}

type QuotationDatePreset = "thisMonth" | "previousMonth" | "last90Days" | "all" | "custom";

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

export function InvoiceFromQuotationForm() {
  const navigate = useNavigate();
  const docDate = useDocDate();
  const [searchParams] = useSearchParams();
  const preselectedQtId = searchParams.get("quotationId");
  const { profile } = useAuth();
  const userId = profile?.id;
  const { clientProfile } = useClientProfile(userId);
  const businessToday = businessTodayString(clientProfile);
  const { customers, loading: customersLoading, addCustomer } = useCustomers(userId);
  const toast = useToast();
  const [selectedCustomerId, setSelectedCustomerId] = useState("");
  // Mirrors the selected customer id synchronously so async lookups and the
  // picker can detect a no-op re-select and never leave a loading flag stuck.
  const selectedCustomerIdRef = useRef("");
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [datePreset, setDatePreset] = useState<QuotationDatePreset>("all");
  const [dateExpanded, setDateExpanded] = useState(false);
  const [issueDate, setIssueDate] = useState(() => businessTodayString(clientProfile));
  const [whtRate, setWhtRate] = useState<WhtRate>("0");
  const [note, setNote] = useState("");
  // Optional PO reference + task name, printed on the tax invoice.
  const [customerPo, setCustomerPo] = useState("");
  const [taskName, setTaskName] = useState("");
  // Tracks the last value derived from the selected quotations so manual
  // edits survive selection changes while untouched fields keep following.
  const derivedPoTaskRef = useRef({ po: "", task: "" });

  const [quotations, setQuotations] = useState<QuotationOption[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const referenceHistory = useCustomerReferenceHistory(selectedCustomerId || null);
  const [invoiceLines, setInvoiceLines] = useState<EditableInvoiceLine[]>([]);
  const [loadingQts, setLoadingQts] = useState(false);
  const [saving, setSaving] = useState(false);
  const [docNumberOverride, setDocNumberOverride] = useState("");
  const [showVariance, setShowVariance] = useState(false);
  // One-page five-step accordion: all steps stacked, only the active one
  // expanded. Back/Next validates on Next; future steps validate earlier ones.
  const [step, setStep] = useState<InvoiceFromQuotationWizardStep>(1);
  const [stepError, setStepError] = useState<string | null>(null);
  const [visitedSteps, setVisitedSteps] = useState<Set<InvoiceFromQuotationWizardStep>>(
    () => new Set<InvoiceFromQuotationWizardStep>([1]),
  );
  const stepMountedRef = useRef(false);
  // Preselected quotation loads the customer asynchronously; keep Next disabled
  // until that lookup has settled so an eager click cannot fail with "no customer".
  const [preselectedQtSettled, setPreselectedQtSettled] = useState(!preselectedQtId);
  // Tax-invoice printed-header title preset ("" = standard "ใบกำกับภาษี").
  // Defaults to the last selection (per browser).
  const [printTitleVariant, setPrintTitleVariant] = useState(
    () => defaultInvoicePrintTitleVariant(clientProfile) || readLastPrintTitleVariant(),
  );
  const [printTitleTouched, setPrintTitleTouched] = useState(false);
  const [error, setError] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pendingMode, setPendingMode] = useState<InvoicePresentationMode>("detail");

  useEffect(() => {
    if (clientProfile) {
      setWhtRate(clientProfile.default_wht_rate);
    }
  }, [clientProfile]);

  useEffect(() => {
    if (printTitleTouched) return;
    setPrintTitleVariant(
      defaultInvoicePrintTitleVariant(clientProfile) || readLastPrintTitleVariant(),
    );
  }, [clientProfile, printTitleTouched]);

  useEffect(() => {
    const realToday = businessTodayString(null);
    if (dateTo === realToday) setDateTo(businessToday);
    if (issueDate === realToday) setIssueDate(businessToday);
    if (dateFrom === defaultQuotationStartString(realToday)) {
      setDateFrom(defaultQuotationStartString(businessToday));
    }
  }, [businessToday, dateFrom, dateTo, issueDate]);

  useEffect(() => {
    if (!preselectedQtId || !userId) return;

    let cancelled = false;
    async function loadPreselectedQuotation() {
      try {
        const { data: qt } = await supabase
          .from("documents")
          .select("id, customer_id")
          .eq("id", preselectedQtId)
          .eq("user_id", userId)
          .eq("doc_type", "quotation")
          .eq("status", "sent")
          .maybeSingle();

        if (!cancelled && qt?.customer_id && qt.customer_id !== selectedCustomerIdRef.current) {
          selectedCustomerIdRef.current = qt.customer_id;
          setLoadingQts(true);
          setSelectedCustomerId(qt.customer_id);
        }
      } finally {
        if (!cancelled) setPreselectedQtSettled(true);
      }
    }

    loadPreselectedQuotation();
    return () => {
      cancelled = true;
    };
  }, [preselectedQtId, userId]);

  // Scroll/focus the new step on step changes (skip the initial mount).
  useEffect(() => {
    if (!stepMountedRef.current) {
      stepMountedRef.current = true;
      return;
    }
    const anchorId = (
      {
        1: "invoiceq-step-customer",
        2: "invoiceq-step-quotes",
        3: "invoiceq-step-lines",
        4: "invoiceq-step-options",
        5: "invoiceq-step-summary",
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
    if (datePreset === "all") return "ทั้งหมด (แสดงทุกใบเสนอราคา)";
    if (datePreset === "custom") return `ตั้งแต่ ${dateFrom || "-"} ถึง ${dateTo || "-"}`;
    const presetLabels: Record<Exclude<QuotationDatePreset, "all" | "custom">, string> = {
      thisMonth: "เดือนนี้",
      previousMonth: "เดือนก่อน",
      last90Days: "ย้อนหลัง 90 วัน",
    };
    return presetLabels[datePreset];
  })();

  useEffect(() => {
    if (!selectedCustomerId || !userId) {
      setQuotations([]);
      setSelectedIds(new Set());
      return;
    }

    let cancelled = false;
    async function loadQuotations() {
      setLoadingQts(true);
      setError("");

      let query = supabase
        .from("documents")
        .select("*")
        .eq("user_id", userId)
        .eq("customer_id", selectedCustomerId)
        .eq("doc_type", "quotation")
        .eq("status", "sent")
        .order("issue_date", { ascending: true });

      if (dateFrom) query = query.gte("issue_date", dateFrom);
      if (dateTo) query = query.lte("issue_date", dateTo);

      const { data: docs, error: docsError } = await query;

      if (docsError) {
        if (!cancelled) setError(docsError.message);
        if (!cancelled) setLoadingQts(false);
        return;
      }

      let docList = (docs || []) as QuotationOption[];
      if (preselectedQtId && !docList.some((doc) => doc.id === preselectedQtId)) {
        const { data: preselectedDoc } = await supabase
          .from("documents")
          .select("*")
          .eq("id", preselectedQtId)
          .eq("user_id", userId)
          .eq("customer_id", selectedCustomerId)
          .eq("doc_type", "quotation")
          .eq("status", "sent")
          .maybeSingle();
        if (preselectedDoc) {
          docList = [...docList, preselectedDoc as QuotationOption].sort((a, b) =>
            (a.issue_date || "").localeCompare(b.issue_date || ""),
          );
        }
      }
      const docIds = docList.map((doc) => doc.id);

      const { data: lineItems } = await Promise.resolve(
        docIds.length
          ? supabase
              .from("document_line_items")
              .select("*")
              .in("document_id", docIds)
              .order("sort_order", { ascending: true })
          : Promise.resolve({ data: [] as DocumentLineItem[] }),
      );

      if (cancelled) return;

      // Quoted vs already-billed per quotation line (keyed by qt::line).
      const linesByDoc = new Map<string, DocumentLineItem[]>();
      ((lineItems || []) as DocumentLineItem[]).forEach((line) => {
        const current = linesByDoc.get(line.document_id) || [];
        current.push(line);
        linesByDoc.set(line.document_id, current);
      });

      // Billed quantity = sum of active invoice detail line items that
      // reference each quotation line, excluding voided/draft invoices. A
      // source with an active positive reference-mode row (null
      // source_line_item_id, qty > 0) is fully covered; zero-qty detail group
      // markers are ignored.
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
              quotedQty: Number(line.quantity) || 0,
              billedQty: covered?.billedQty ?? 0,
              remaining: covered?.remaining ?? Math.max(0, Number(line.quantity) || 0),
            };
          });
          return {
            ...doc,
            line_items: lines,
            hasBillable: coverage.hasBillable,
          } as QuotationOption;
        })
        .filter((doc) => doc.hasBillable);

      if (cancelled) return;

      setQuotations(options);
      setSelectedIds(
        preselectedQtId && options.some((doc) => doc.id === preselectedQtId)
          ? new Set([preselectedQtId])
          : new Set(options.map((doc) => doc.id)),
      );
      setLoadingQts(false);
    }

    loadQuotations();
    return () => {
      cancelled = true;
    };
  }, [dateFrom, dateTo, preselectedQtId, selectedCustomerId, userId]);

  const selectedQuotations = useMemo(
    () => quotations.filter((doc) => selectedIds.has(doc.id)),
    [quotations, selectedIds],
  );

  // A completed quotation load clears the transient "no sources" error that a
  // quick future-step click may have produced while the list was still loading.
  useEffect(() => {
    if (loadingQts) return;
    setStepError((current) =>
      current === INVOICE_FROM_QUOTATION_WIZARD_ERRORS.noSources && selectedQuotations.length > 0
        ? null
        : current,
    );
  }, [loadingQts, selectedQuotations.length]);

  // Flow-down: follow the first selected quotation's PO/task until the user
  // edits the field manually (manual edits survive selection changes).
  const selectedQtIdsKey = selectedQuotations.map((qt) => qt.id).join(",");
  useEffect(() => {
    const first = selectedQuotations[0];
    const po = first?.customer_po_number || "";
    const task = first?.task_name || "";
    setCustomerPo((current) =>
      current === derivedPoTaskRef.current.po || current === "" ? po : current,
    );
    setTaskName((current) =>
      current === derivedPoTaskRef.current.task || current === "" ? task : current,
    );
    derivedPoTaskRef.current = { po, task };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedQtIdsKey]);

  // Rebuild editable invoice lines from the selected quotations, preserving
  // any manual edits the user already made to lines that are still present.
  useEffect(() => {
    setInvoiceLines((prev) => {
      // Keep any manually-added lines (not linked to a quotation) untouched.
      const manualLines = prev.filter((l) => !l.source_document_id);
      const prevByKey = new Map(
        prev
          .filter((l) => l.source_document_id)
          .map((l) => [`${l.source_document_id}::${l.source_line_item_id}`, l]),
      );
      const next: EditableInvoiceLine[] = [...manualLines];
      for (const qt of selectedQuotations) {
        for (const l of qt.line_items) {
          if (l.remaining <= EPS) continue;
          const key = `${qt.id}::${l.id}`;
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
              source_document_id: qt.id,
              source_line_item_id: l.id || "",
              qtDocNumber: qt.doc_number || qt.id.slice(0, 8),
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
              quotedQty: l.quotedQty,
              billedQty: l.billedQty,
              maxQty: l.remaining,
              qtUnitPrice: Number(l.unit_price) || 0,
            });
          }
        }
      }
      return next;
    });
  }, [selectedQuotations]);

  const selectedDealId = useMemo(() => {
    const dealIds = Array.from(
      new Set(selectedQuotations.map((doc) => doc.deal_id).filter(Boolean)),
    );
    return dealIds.length === 1 ? dealIds[0] : null;
  }, [selectedQuotations]);

  const selectedDealIds = useMemo(
    () => Array.from(new Set(selectedQuotations.map((doc) => doc.deal_id).filter(Boolean))),
    [selectedQuotations],
  );

  const hasMixedDeals = selectedDealIds.length > 1;

  const taxSnapshot = useMemo(() => {
    if (selectedQuotations.length === 0) {
      return {
        vatRegistered: clientProfile?.vat_registered ?? false,
        vatRate: clientProfile?.vat_rate ?? VAT_DEFAULT,
        mixed: false,
      };
    }

    const first = selectedQuotations[0];
    const mixed = selectedQuotations.some(
      (doc) =>
        doc.vat_registered !== first.vat_registered ||
        Number(doc.vat_rate) !== Number(first.vat_rate),
    );

    return {
      vatRegistered: first.vat_registered,
      vatRate: first.vat_rate ?? VAT_DEFAULT,
      mixed,
    };
  }, [clientProfile?.vat_rate, clientProfile?.vat_registered, selectedQuotations]);

  const billableLines = useMemo(() => invoiceLines.filter((l) => l.quantity > EPS), [invoiceLines]);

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
      selectedQuotations.map((qt) => {
        const qtLabel = qt.doc_number || qt.id.slice(0, 8);
        const dateLabel = qt.issue_date ? docDate.date(qt.issue_date) : "";
        const lines = invoiceLines.filter((line) => line.source_document_id === qt.id);
        const billableCount = lines.filter((line) => line.quantity > EPS).length;
        return {
          id: qt.id,
          refItemName: `ใบเสนอราคา ${qtLabel}`,
          refLineNote: `รายการ ${billableCount} บรรทัด`,
          detailHeaderName: `ใบเสนอราคา ${qtLabel}`,
          detailHeaderNote: dateLabel ? `วันที่เสนอราคา: ${dateLabel}` : null,
          lines: lines.map<InvoiceInputLine>((line) => ({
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
            source_delivered_qty: line.quotedQty,
            source_unit_price: line.qtUnitPrice,
          })),
        };
      }),
    [selectedQuotations, invoiceLines, docDate],
  );

  const referenceEligibility = useMemo(() => {
    const editedQtyByKey = new Map<string, number>();
    for (const line of invoiceLines) {
      if (!line.source_document_id || !line.source_line_item_id) continue;
      const key = `${line.source_document_id}::${line.source_line_item_id}`;
      editedQtyByKey.set(key, (editedQtyByKey.get(key) || 0) + (Number(line.quantity) || 0));
    }
    return checkReferenceModeEligibility(
      selectedQuotations.map((qt) => ({
        id: qt.id,
        label: qt.doc_number || qt.id.slice(0, 8),
        lines: qt.line_items.map((line) => ({
          source_line_item_id: line.id,
          source_quantity: line.quotedQty,
          already_billed_quantity: line.billedQty,
          invoice_quantity: editedQtyByKey.get(`${qt.id}::${line.id}`) || 0,
        })),
      })),
    );
  }, [selectedQuotations, invoiceLines]);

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
          selectedQuotations.map((qt) => [
            qt.id,
            qt.issue_date ? docDate.date(qt.issue_date) : null,
          ]),
        ),
      ),
    [referenceRecords, selectedQuotations, docDate],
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

  const toggleQt = (id: string) => {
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
        qtDocNumber: "รายการเพิ่มเติม",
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
        quotedQty: 0,
        billedQty: 0,
        maxQty: MANUAL_MAX,
        qtUnitPrice: 0,
      },
    ]);
  };

  const removeLine = (key: string) => {
    clearStepMessages();
    setInvoiceLines((prev) => prev.filter((l) => l.key !== key));
  };

  const handleSave = async (mode: InvoicePresentationMode) => {
    if (!userId || !selectedCustomer || selectedQuotations.length === 0) return;
    if (hasMixedDeals) {
      setError("กรุณาแยกออกบิลตามงานขาย ไม่สามารถรวมเอกสารจากหลายงานขายได้");
      focusFormAlert("invoiceq-step-error");
      return;
    }
    if (billableLines.length === 0) {
      setError("ยังไม่มีรายการที่จะออกบิล (ระบุจำนวนที่มากกว่า 0)");
      focusFormAlert("invoiceq-step-error");
      return;
    }
    if (mode === "reference" && !referenceEligibility.allowed) {
      setError(
        referenceEligibility.reason || "โหมดอ้างอิงใช้ได้เฉพาะเมื่อออกบิลเต็มจำนวนเอกสารต้นทาง",
      );
      return;
    }

    // Guardrail: never bill more than the remaining (quoted - already billed) qty.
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

      // Transactional path: invoice + lines + source status flips + stock all
      // commit together or not at all (see create_invoice_from_sources).
      const { data: created, error: createError } = await supabase.rpc(
        "create_invoice_from_sources",
        {
          p_user_id: userId,
          p_document: {
            doc_type: "invoice",
            status: "sent",
            customer_id: selectedCustomer.id,
            deal_id: selectedDealId || selectedDealIds[0] || null,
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
            show_dn_variance: mode === "detail" && showVariance,
            converted_from_id: selectedQuotations[0]?.id || null,
            // Explicit attestation required by the server for any positive
            // reference-mode row (only reachable when referenceEligibility
            // confirms every selected source is billed in full).
            ...(mode === "reference" ? { reference_full_coverage: true } : {}),
            title: selectedCustomer.name,
            // Print-only tax-invoice title preset; null when not VAT-registered.
            print_title_variant: taxSnapshot.vatRegistered ? printTitleVariant || null : null,
          },
          p_lines: lineRecords,
          p_source_ids: selectedQuotations.map((qt) => qt.id),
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

      toast.success("สร้างใบแจ้งหนี้จากใบเสนอราคาแล้ว");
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
    selectedCustomer && selectedQuotations.length > 0 && billableLines.length > 0,
  );

  const confirmWarnings: InvoiceConfirmWarning[] = [];
  if (taxSnapshot.mixed) {
    confirmWarnings.push({
      tone: "warning",
      title: "ใบเสนอราคาที่เลือกมีการตั้งค่าภาษีไม่ตรงกัน",
      description: "ระบบจะใช้การตั้งค่าภาษีจากใบเสนอราคาใบแรกในรายการ",
    });
  }

  const openConfirm = () => {
    if (!canSave || saving) return;
    if (hasMixedDeals) {
      setError("กรุณาแยกออกบิลตามงานขาย ไม่สามารถรวมเอกสารจากหลายงานขายได้");
      focusFormAlert("invoiceq-step-error");
      return;
    }
    setError("");
    setPendingMode("detail");
    setConfirmOpen(true);
  };

  const wizardValidation = useMemo(
    () => ({
      customerId: selectedCustomer?.id ?? selectedCustomerId ?? null,
      issueDate,
      selectedSourceCount: selectedQuotations.length,
      billableItemCount: billableLines.length,
    }),
    [
      billableLines.length,
      issueDate,
      selectedCustomer?.id,
      selectedCustomerId,
      selectedQuotations.length,
    ],
  );
  const step1Done = validateInvoiceFromQuotationWizardStep(1, wizardValidation).ok;
  const step2Done = validateInvoiceFromQuotationWizardStep(2, wizardValidation).ok;
  const step3Done = validateInvoiceFromQuotationWizardStep(3, wizardValidation).ok;
  const step4Done = validateInvoiceFromQuotationWizardStep(4, wizardValidation).ok;
  const wizardLoading = customersLoading || loadingQts || !preselectedQtSettled;
  const bannerMessage = stepError || error;

  const printTitleSummaryLabel = taxSnapshot.vatRegistered
    ? printTitleVariant && printTitleVariant in PRINT_TITLE_PRESETS
      ? PRINT_TITLE_PRESETS[printTitleVariant as keyof typeof PRINT_TITLE_PRESETS].thai
      : "ใบกำกับภาษี (ค่าเริ่มต้น)"
    : null;

  const step1Summary = invoiceFromQuotationStep1Summary({
    customerName: selectedCustomer?.name,
    issueDateLabel: issueDate ? docDate.date(issueDate) : "",
  });
  const step2Summary = invoiceFromQuotationSourcesSummary({
    selectedCount: selectedQuotations.length,
    documentNumbers: selectedQuotations.map((qt) => qt.doc_number || qt.id.slice(0, 8)),
  });
  const step3Summary = invoiceFromQuotationItemsSummary(
    billableLines.length,
    formatCurrency(tax.total),
  );
  const step4Summary = invoiceFromQuotationOptionsSummary({
    printTitleLabel: printTitleSummaryLabel,
  });
  const step5Summary = invoiceFromQuotationSummaryStepSummary(
    billableLines.length,
    formatCurrency(tax.netPayable),
  );

  const handleWizardNext = () => {
    const result = validateInvoiceFromQuotationWizardStep(step, wizardValidation);
    if (!result.ok) {
      setStepError(result.error);
      focusFormAlert("invoiceq-step-error");
      return;
    }
    clearStepMessages();
    setStep((current) => adjacentInvoiceFromQuotationWizardStep(current, "next"));
  };

  const handleWizardBack = () => {
    clearStepMessages();
    setStep((current) => adjacentInvoiceFromQuotationWizardStep(current, "back"));
  };

  /** Open an accordion step; future steps validate every earlier step first. */
  const handleStepOpen = (target: InvoiceFromQuotationWizardStep) => {
    if (target === step) return;
    if (target < step) {
      clearStepMessages();
      setStep(target);
      return;
    }
    const result = navigateInvoiceFromQuotationWizardStep(step, target, wizardValidation);
    if (!result.ok) {
      setStepError(result.error);
      if (result.step !== step) setStep(result.step);
      focusFormAlert("invoiceq-step-error");
      return;
    }
    clearStepMessages();
    setStep(result.step);
  };

  return (
    <>
      <AppShell title="ออกใบแจ้งหนี้จากใบเสนอราคา" showBack>
        <div className="pb-4">
          <FormStepHeader
            title="ออกใบแจ้งหนี้จากใบเสนอราคา"
            steps={INVOICE_FROM_QUOTATION_WIZARD_STEPS}
            step={step}
            progressLabel="ขั้นตอนออกใบแจ้งหนี้จากใบเสนอราคา"
          />

          <div className="mt-4 space-y-3">
            {bannerMessage && (
              <div
                id="invoiceq-step-error"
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
                    ระบบรองรับการรวมใบเสนอราคาหลายใบในงานขายเดียวกันเพื่อออกใบกำกับภาษีภายหลัง
                    แต่กิจการ VAT ควรตรวจสอบจุดรับรู้ภาษีให้ถูกต้อง
                  </p>
                </div>
              </div>
            )}

            {taxSnapshot.mixed && (
              <div className="flex items-start gap-3 rounded-control border border-warning-border bg-warning-soft p-3 text-body text-warning-text">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p className="font-medium">ใบเสนอราคาที่เลือกมีการตั้งค่าภาษีไม่ตรงกัน</p>
                  <p className="mt-0.5 text-label leading-5">
                    ระบบจะใช้การตั้งค่าภาษีจากใบเสนอราคาใบแรกในรายการ โปรดตรวจสอบก่อนสร้างใบแจ้งหนี้
                  </p>
                </div>
              </div>
            )}

            {hasMixedDeals && (
              <div className="flex items-start gap-3 rounded-control border border-primary-border bg-primary-soft p-3 text-body text-primary-deep">
                <FileStack className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p className="font-medium">ไม่สามารถรวมใบเสนอราคาจากหลายงานขายได้</p>
                  <p className="mt-0.5 text-label leading-5">
                    กรุณาเลือกใบเสนอราคาจากงานขายเดียวกันเท่านั้น หากต้องการออกบิลหลายงานขาย
                    กรุณาแยกออกใบแจ้งหนี้ตามงานขาย
                  </p>
                </div>
              </div>
            )}

            <FormAccordionStep
              step={1}
              id="invoiceq-step-customer"
              title={invoiceFromQuotationWizardStepName(1)}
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
                        setLoadingQts(true);
                        setSelectedCustomerId(customer.id);
                      }}
                      onCreate={async (customer) => addCustomer(customer)}
                    />
                  </div>
                  <div className="sm:col-span-2 rounded-card border border-card-border bg-white p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-body font-medium text-ink-900">วันที่ใบแจ้งหนี้</span>
                        {issueDate ? (
                          <StatusPill label="เลือกแล้ว" tone="paid" />
                        ) : (
                          <StatusPill label="จำเป็น — ยังไม่เลือก" tone="pending" />
                        )}
                      </div>
                      {issueDate ? (
                        <span className="text-label text-ink-500">
                          {docDate.date(issueDate)} ·{" "}
                          {new Date(`${issueDate}T00:00:00`).toLocaleDateString("th-TH", {
                            weekday: "long",
                          })}
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-3">
                      <div className="min-w-0 flex-1 text-label leading-5 text-ink-500">
                        ใช้เป็นวันที่ออกใบแจ้งหนี้/ใบกำกับภาษี และวันที่ในเลขที่เอกสาร
                      </div>
                      <div className="w-full sm:w-56">
                        <DateInput
                          id="invoiceq-issue-date"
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
                        <div className="text-label font-medium text-ink-700">
                          ช่วงวันที่เสนอราคา
                        </div>
                        <div className="mt-0.5 text-label text-ink-500">{dateRangeSummary}</div>
                      </div>
                      <ChevronDown
                        className={`h-4 w-4 shrink-0 text-ink-400 transition-transform ${dateExpanded ? "rotate-180" : ""}`}
                      />
                    </button>
                    {dateExpanded && (
                      <div className="border-t border-card-border p-3">
                        <div className="mb-2 text-label text-ink-500">
                          ใช้กรองใบเสนอราคาที่พร้อมนำมาออกใบแจ้งหนี้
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
                                  setDateFrom(defaultQuotationStartString(businessToday));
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
                            แสดงใบเสนอราคาที่พร้อมออกใบแจ้งหนี้ทั้งหมด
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
              id="invoiceq-step-quotes"
              title={invoiceFromQuotationWizardStepName(2)}
              active={step === 2}
              done={visitedSteps.has(2) && step2Done}
              summary={step2Summary}
              onOpen={() => handleStepOpen(2)}
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-label leading-5 text-ink-500">
                  เลือกใบเสนอราคาที่ต้องการออกบิล ระบบรองรับการออกบิลทีละส่วน (Partial)
                </p>
                {quotations.length > 0 ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      clearStepMessages();
                      if (selectedIds.size === quotations.length) setSelectedIds(new Set());
                      else setSelectedIds(new Set(quotations.map((qt) => qt.id)));
                    }}
                  >
                    {selectedIds.size === quotations.length ? "ล้างที่เลือก" : "เลือกทั้งหมด"}
                  </Button>
                ) : null}
              </div>
              {loadingQts ? (
                <Spinner />
              ) : !selectedCustomerId ? (
                <EmptyState
                  title="เลือกลูกค้าก่อน"
                  description="ระบบจะแสดงใบเสนอราคาที่ส่งแล้วและยังไม่ถูกนำไปออกใบแจ้งหนี้"
                />
              ) : quotations.length === 0 ? (
                <EmptyState
                  title="ไม่พบใบเสนอราคาที่พร้อมออกใบแจ้งหนี้"
                  description="ใบเสนอราคาทั้งหมดอาจถูกออกใบแจ้งหนี้ครบแล้ว หรือลองเปลี่ยนช่วงวันที่"
                />
              ) : (
                <div className="space-y-2">
                  {quotations.map((qt) => (
                    <button
                      key={qt.id}
                      type="button"
                      onClick={() => toggleQt(qt.id)}
                      className={`w-full rounded-card border p-3 text-left transition-colors ${selectedIds.has(qt.id) ? "border-primary bg-primary-soft" : "border-card-border bg-white hover:bg-paper-field"}`}
                    >
                      <div className="flex items-start gap-3">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(qt.id)}
                          onChange={() => toggleQt(qt.id)}
                          onClick={(event) => event.stopPropagation()}
                          className="mt-1"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-ink-900">
                              {qt.doc_number || "ไม่มีเลขเอกสาร"}
                            </span>
                            <span className="text-label text-ink-500">
                              {docDate.date(qt.issue_date)}
                            </span>
                          </div>
                          <div className="mt-1 text-label leading-5 text-ink-500">
                            {buildItemSummary(
                              qt.line_items.map((l) => ({ ...l, quantity: l.remaining })),
                            )}
                          </div>
                        </div>
                        <div className="shrink-0 text-right text-label text-ink-500">
                          <div>{qt.line_items.length} รายการ</div>
                          <div className="mt-1 font-medium text-ink-700">
                            ฿
                            {formatCurrency(
                              qt.line_items.reduce((sum, l) => sum + lineNetFromLine(l), 0),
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
              id="invoiceq-step-lines"
              title={invoiceFromQuotationWizardStepName(3)}
              active={step === 3}
              done={visitedSteps.has(3) && step3Done}
              summary={step3Summary}
              onOpen={() => handleStepOpen(3)}
            >
              <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                <p className="text-label leading-5 text-ink-500">
                  รายการคัดลอกจากใบเสนอราคา สามารถแก้ไขจำนวน ราคา รายละเอียด
                  และส่วนลดได้ก่อนสร้างใบแจ้งหนี้
                </p>
                <div className="rounded-full bg-paper-warm px-2.5 py-1 text-label text-ink-600">
                  {selectedQuotations.length} ใบเสนอราคา / {invoiceLines.length} รายการต้นทาง
                </div>
              </div>
              {billableLines.length === 0 ? (
                <EmptyState
                  title="ยังไม่มีรายการที่จะออกบิล"
                  description="เลือกใบเสนอราคาด้านบน จากนั้นปรับจำนวนที่ต้องการออกบิล (คงเหลือสามารถออกทีหลังได้)"
                />
              ) : (
                <div className="space-y-3">
                  <div className="overflow-hidden rounded-card border border-card-border">
                    <div className="overflow-x-auto">
                      <div className="min-w-[620px]">
                        <LineGridHeaderRow />
                        <div className="divide-y divide-card-border">
                          {invoiceLines.map((l) => {
                            const qtyChanged =
                              l.quotedQty > 0 && Math.abs(l.quantity - l.quotedQty) > EPS;
                            const priceChanged =
                              l.qtUnitPrice > 0 && Math.abs(l.unit_price - l.qtUnitPrice) > EPS;
                            return (
                              <div
                                key={l.key}
                                className={`grid ${LINE_GRID_COLS} items-start gap-x-2 px-3 py-2`}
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
                                    onValueChange={(next) =>
                                      updateLine(l.key, {
                                        quantity: Math.max(0, Math.min(next, l.maxQty)),
                                      })
                                    }
                                    className={numericInputClass(false)}
                                  />
                                  {qtyChanged && (
                                    <div className="mt-0.5 text-right text-label leading-3 text-ink-400">
                                      QT: {trimQty(l.quotedQty)}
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
                                      QT: {trimQty(l.qtUnitPrice)}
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
                  <div>
                    <Button
                      variant="secondary"
                      className="w-full justify-center"
                      onClick={addManualLine}
                    >
                      + เพิ่มรายการเพิ่มเติม (ค่าขนส่ง / ส่วนต่าง)
                    </Button>
                  </div>
                </div>
              )}
            </FormAccordionStep>

            <FormAccordionStep
              step={4}
              id="invoiceq-step-options"
              title={invoiceFromQuotationWizardStepName(4)}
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
                {taxSnapshot.vatRegistered && (
                  <div className="py-3 first:pt-0 last:pb-0">
                    <Select
                      label="ชื่อเรื่องบนหัวเอกสาร (สำหรับพิมพ์)"
                      value={printTitleVariant}
                      onChange={(event) => {
                        clearStepMessages();
                        setPrintTitleTouched(true);
                        setPrintTitleVariant(event.target.value);
                        writeLastPrintTitleVariant(event.target.value);
                      }}
                    >
                      <option value="">ใบกำกับภาษี (ค่าเริ่มต้น)</option>
                      {Object.entries(PRINT_TITLE_PRESETS).map(([value, preset]) => (
                        <option key={value} value={value}>
                          {preset.thai}
                        </option>
                      ))}
                    </Select>
                    <p className="mt-1 text-label leading-4 text-ink-400">
                      ใช้กับหัวกระดาษเมื่อพิมพ์/ออก PDF เท่านั้น —
                      ประเภทเอกสารในระบบยังเป็นใบกำกับภาษี
                    </p>
                  </div>
                )}
              </div>
            </FormAccordionStep>

            <FormAccordionStep
              step={5}
              id="invoiceq-step-summary"
              title={invoiceFromQuotationWizardStepName(5)}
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
                  sourceHint={
                    selectedQuotations[0]?.customer_po_number?.trim() ||
                    selectedQuotations[0]?.task_name?.trim()
                      ? `ใบเสนอราคา ${selectedQuotations[0]?.doc_number || ""}`
                      : null
                  }
                />
                <Input
                  label="บันทึก"
                  value={note}
                  onChange={(event) => {
                    clearStepMessages();
                    setNote(event.target.value);
                  }}
                  placeholder="เช่น รวมใบเสนอราคาประจำเดือนนี้"
                />
                <div className="rounded-card border border-card-border bg-paper-soft p-3 text-body">
                  <div className="mb-2 flex items-center gap-2 text-label font-medium text-ink-500">
                    <FileStack className="h-3.5 w-3.5" />
                    รวม {selectedQuotations.length} ใบเสนอราคา / {billableLines.length}{" "}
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
            totalSteps={INVOICE_FROM_QUOTATION_WIZARD_TOTAL_STEPS}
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
        sourceLabel="ใบเสนอราคา"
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
          checked: showVariance,
          onChange: setShowVariance,
          label: "แสดงส่วนต่างจากใบเสนอราคาในใบกำกับภาษี",
          description:
            "พิมพ์จำนวน/ราคาที่เปลี่ยนไปจากใบเสนอราคาต้นทาง เป็นหลักฐานประกอบใบกำกับภาษี",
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

function lineNetFromLine(l: QtLineWithRemaining) {
  const base = (Number(l.unit_price) || 0) * Math.max(0, l.remaining);
  return Math.max(
    0,
    base -
      (l.discount_percent > 0 ? (base * l.discount_percent) / 100 : Number(l.discount_amount) || 0),
  );
}
