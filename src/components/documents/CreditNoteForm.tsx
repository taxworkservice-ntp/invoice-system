import { useState, useEffect, useCallback, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { TriangleAlert } from "lucide-react";
import { supabase } from "../../lib/supabase";
import { warmPdfAfterFinalize } from "../../lib/pdfWarm";
import { useAuth, useClientProfile } from "../../hooks/useAuth";
import { useItems } from "../../hooks/useItems";
import { useToast } from "../../hooks/useToast";
import { AppShell } from "../layout/AppShell";
import { Button } from "../ui/Button";
import { Select } from "../ui/Input";
import { NumericInput } from "../ui/NumericInput";
import { DateInput } from "../ui/DateInput";
import { StatusPill } from "../ui/StatusPill";
import { CatalogAutocomplete } from "../CatalogAutocomplete";
import { Spinner } from "../ui/Spinner";
import { resolveDocNumber } from "../../lib/docNumber";
import { isRefSummaryLine } from "../../lib/refSummary";
import { businessTodayString } from "../../lib/devDate";
import { applyQuantityChange, baseQuantityState } from "../../lib/baseQuantity";
import { calculateLineAmounts, calculateTax } from "../../lib/tax";
import { useDocDate } from "../YearEraProvider";
import { WHT_RATE_OPTIONS } from "../../constants";
import type { Document, DocumentLineItem, Customer } from "../../types";
import { EditableDocNumber } from "./EditableDocNumber";
import { FormStepHeader } from "./FormStepHeader";
import { FormAccordionStep } from "./FormAccordionStep";
import { FormWizardFooter } from "./FormWizardFooter";
import {
  CREDIT_NOTE_WIZARD_ERRORS,
  CREDIT_NOTE_WIZARD_STEPS,
  CREDIT_NOTE_WIZARD_TOTAL_STEPS,
  adjacentCreditNoteWizardStep,
  creditNoteLinesSummary,
  creditNoteStep1Summary,
  creditNoteSummaryStepSummary,
  creditNoteWizardStepName,
  navigateCreditNoteWizardStep,
  validateCreditNoteWizardStep,
  type CreditNoteWizardIssueCode,
  type CreditNoteWizardStep,
} from "../../lib/creditNoteWizard";
import { focusFormAlert } from "../../lib/formWizardDom";

interface CreditNoteFormProps {
  dealId?: string;
  documentId?: string;
  /** Which adjustment document this form manages (default: credit_note). */
  docType?: "credit_note" | "debit_note";
}

interface CreditItem {
  key: string;
  itemId: string;
  itemSku?: string | null;
  itemName: string;
  lineNote: string;
  itemType: "product" | "service";
  unit: string;
  unitPrice: number;
  quantity: number;
  /** Base-unit quantity returned to stock (carton conversions preserved). */
  baseQuantity: number;
  /** Original base units per billed unit; preserved across quantity edits. */
  basePerUnit: number;
  discountPercent: number;
  lineTotal: number;
}

let idCounter = 0;
function uid() {
  return `cn_${++idCounter}_${Date.now()}`;
}

export function CreditNoteForm({
  dealId,
  documentId,
  docType = "credit_note",
}: CreditNoteFormProps) {
  const navigate = useNavigate();
  const docDate = useDocDate();
  const { profile } = useAuth();
  const userId = profile?.id;
  const { clientProfile } = useClientProfile(userId);
  const businessToday = businessTodayString(clientProfile);
  const todayString = () => businessToday;
  const { items: catalogItems, addItem } = useItems(userId);
  const toast = useToast();

  // ใบลดหนี้ reduces what the customer owes (and returns stock on issue).
  // ใบเพิ่มหนี้ increases it — purely financial, no stock movement.
  const isDebit = docType === "debit_note";
  const docTitleTh = isDebit ? "ใบเพิ่มหนี้" : "ใบลดหนี้";
  const issueVerbTh = isDebit ? "ออกใบเพิ่มหนี้" : "ออกใบลดหนี้";

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [docNumberOverride, setDocNumberOverride] = useState("");
  const [error, setError] = useState("");
  const [step, setStep] = useState<CreditNoteWizardStep>(1);
  const [stepError, setStepError] = useState<string | null>(null);
  const [visitedSteps, setVisitedSteps] = useState<Set<CreditNoteWizardStep>>(
    () => new Set<CreditNoteWizardStep>([1]),
  );
  const stepMountedRef = useRef(false);

  const [customer, setCustomer] = useState<Customer | null>(null);
  const [paidInvoices, setPaidInvoices] = useState<Document[]>([]);
  const [refInvoiceId, setRefInvoiceId] = useState("");
  const [refInvoiceLines, setRefInvoiceLines] = useState<DocumentLineItem[]>([]);
  const [loadingRefInvoiceLines, setLoadingRefInvoiceLines] = useState(false);
  const [existingCreditTotal, setExistingCreditTotal] = useState(0);
  const [items, setItems] = useState<CreditItem[]>([]);
  const [note, setNote] = useState("");
  // PO/job reference carried from the referenced invoice (printed in the
  // classic V2 info band); restored from the saved draft on edit.
  const [customerPo, setCustomerPo] = useState("");
  const [taskName, setTaskName] = useState("");
  const [documentDiscountPercent, setDocumentDiscountPercent] = useState(0);
  const [addItemInput, setAddItemInput] = useState("");
  const [issueDate, setIssueDate] = useState(() => businessTodayString(clientProfile));
  const [showIssueDatePicker, setShowIssueDatePicker] = useState(false);

  const [docId, setDocId] = useState<string | null>(null);
  const [existingStatus, setExistingStatus] = useState("");
  const isEditing = !!documentId;
  const isReadOnly = isEditing && existingStatus !== "draft";
  const headerTitle = isEditing ? `แก้ไข${docTitleTh}` : issueVerbTh;

  useEffect(() => {
    if (documentId) return;
    const realToday = businessTodayString(null);
    if (issueDate === realToday) setIssueDate(businessToday);
  }, [businessToday, documentId, issueDate]);

  // Scroll/focus the new step on step changes (skip the initial mount).
  useEffect(() => {
    if (!stepMountedRef.current) {
      stepMountedRef.current = true;
      return;
    }
    const anchorId = (
      {
        1: "credit-step-customer",
        2: "credit-step-lines",
        3: "credit-step-summary",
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

  const vatRegistered = clientProfile?.vat_registered ?? false;
  const vatRate = clientProfile?.vat_rate ?? 7.0;
  const [whtRate, setWhtRate] = useState(0);
  const [whtConfirmed, setWhtConfirmed] = useState(false);

  const taxCalcItems = items.map((it) => ({
    unit_price: it.unitPrice,
    quantity: it.quantity,
    discount_percent: it.discountPercent,
  }));
  const tax = calculateTax(taxCalcItems, vatRegistered, vatRate, whtConfirmed ? whtRate : 0, {
    discountPercent: documentDiscountPercent,
  });

  const loadDeal = useCallback(async () => {
    if (!dealId || !userId) return;
    setLoading(true);

    const { data: deal } = await supabase
      .from("deals")
      .select("*, customers:customer_id(*)")
      .eq("id", dealId)
      .single();

    if (!deal) {
      setError("ไม่พบงานขาย");
      setLoading(false);
      return;
    }

    setCustomer((deal as any).customers || null);

    const { data: paidDocs } = await supabase
      .from("documents")
      .select("*")
      .eq("deal_id", dealId)
      .eq("user_id", userId)
      .in("doc_type", ["invoice"])
      .in("status", ["paid", "generated", "issued"])
      .order("created_at", { ascending: false });

    if (paidDocs && paidDocs.length > 0) {
      setPaidInvoices(paidDocs as unknown as Document[]);
      setRefInvoiceId(paidDocs[0].id);
      setWhtRate(Number(paidDocs[0].wht_rate) || 0);
    }

    setLoading(false);
  }, [dealId, userId]);

  const loadExisting = useCallback(async () => {
    if (!documentId || !userId) return;
    setLoading(true);

    const { data: doc } = await supabase
      .from("documents")
      .select("*, customer:customer_id(*), deal:deal_id(*, customers:customer_id(*))")
      .eq("id", documentId)
      .eq("user_id", userId)
      .single();

    if (!doc || (doc as any).doc_type !== docType) {
      setError(`ไม่พบ${docTitleTh}`);
      setLoading(false);
      return;
    }

    setExistingStatus((doc as any).status);
    setDocId((doc as any).id);
    setNote((doc as any).note || "");
    setCustomerPo((doc as any).customer_po_number || "");
    setTaskName((doc as any).task_name || "");
    setDocumentDiscountPercent((doc as any).discount_percent || 0);
    setIssueDate((doc as any).issue_date || todayString());
    setWhtRate(Number((doc as any).wht_rate) || 0);
    setWhtConfirmed(Number((doc as any).wht_amount) > 0);

    if ((doc as any).converted_from_id) {
      setRefInvoiceId((doc as any).converted_from_id);
    }

    const cust = (doc as any).customer || (doc as any).deal?.customers;
    if (cust) setCustomer(cust);

    const { data: lines } = await supabase
      .from("document_line_items")
      .select("*")
      .eq("document_id", documentId)
      .order("sort_order");

    if (lines) {
      setItems(
        (lines as DocumentLineItem[]).map((l) => {
          const base = baseQuantityState({
            quantity: l.quantity,
            baseQuantity: l.base_quantity,
          });
          return {
            key: uid(),
            itemId: l.item_id || "",
            itemSku: l.item_sku || null,
            itemName: l.item_name,
            lineNote: l.line_note || "",
            itemType: l.item_type,
            unit: l.unit,
            unitPrice: l.unit_price,
            quantity: base.quantity,
            baseQuantity: base.baseQuantity,
            basePerUnit: base.basePerUnit,
            discountPercent: l.discount_percent || 0,
            lineTotal: l.line_total,
          };
        }),
      );
    }

    setLoading(false);
  }, [documentId, userId, docType, docTitleTh]);

  const loadRefInvoiceLines = useCallback(async () => {
    if (!refInvoiceId) {
      setRefInvoiceLines([]);
      if (!isEditing) setItems([]);
      setLoadingRefInvoiceLines(false);
      return;
    }

    setLoadingRefInvoiceLines(true);
    try {
      const { data: lines } = await supabase
        .from("document_line_items")
        .select("*")
        .eq("document_id", refInvoiceId)
        .order("sort_order");

      // Skip ref-summary header rows persisted by invoice-from-DN/QT flows —
      // they are print markers (qty 0, ฿0), not creditable items.
      const realLines = (lines || []).filter((l) => !isRefSummaryLine(l));
      setRefInvoiceLines(realLines as DocumentLineItem[]);

      if (!isEditing) {
        setItems(
          realLines.map((l: any) => {
            const base = baseQuantityState({
              quantity: l.quantity,
              baseQuantity: l.base_quantity,
            });
            return {
              key: uid(),
              itemId: l.item_id || "",
              itemSku: l.item_sku || null,
              itemName: l.item_name,
              lineNote: l.line_note || "",
              itemType: l.item_type,
              unit: l.unit,
              unitPrice: l.unit_price,
              quantity: base.quantity,
              baseQuantity: base.baseQuantity,
              basePerUnit: base.basePerUnit,
              discountPercent: l.discount_percent || 0,
              lineTotal: l.line_total,
            };
          }),
        );
      }
    } finally {
      setLoadingRefInvoiceLines(false);
    }
  }, [refInvoiceId, isEditing]);

  // A completed reference-line load clears any transient "no items" error
  // raised by clicking through while the invoice lines were still fetching.
  useEffect(() => {
    if (loadingRefInvoiceLines) return;
    setStepError(null);
    setError("");
  }, [loadingRefInvoiceLines]);

  useEffect(() => {
    if (dealId) loadDeal();
    else if (documentId) loadExisting();
  }, [dealId, documentId, loadDeal, loadExisting]);

  // Track how much of the referenced invoice has already been credited by
  // active (non-voided, non-this-draft) credit notes — used for over-credit guard.
  useEffect(() => {
    if (!userId || !refInvoiceId || !paidInvoices.length) {
      setExistingCreditTotal(0);
      return;
    }
    let cancelled = false;

    async function loadExistingCredits() {
      const { data: creditNotes } = await supabase
        .from("documents")
        .select("id, total_amount")
        .eq("user_id", userId)
        .eq("doc_type", docType)
        .eq("converted_from_id", refInvoiceId)
        .neq("status", "voided");

      if (cancelled) return;
      const total = (creditNotes || [])
        .filter((cn: any) => cn.id !== docId)
        .reduce((sum: number, cn: any) => sum + Number(cn.total_amount || 0), 0);
      setExistingCreditTotal(total);
    }

    loadExistingCredits();
    return () => {
      cancelled = true;
    };
  }, [refInvoiceId, docId, paidInvoices.length, userId]);

  useEffect(() => {
    if (refInvoiceId && !isEditing) loadRefInvoiceLines();
  }, [refInvoiceId, loadRefInvoiceLines, isEditing]);

  // Carry the referenced invoice's PO/job onto new credit/debit notes.
  useEffect(() => {
    if (isEditing || !refInvoiceId || paidInvoices.length === 0) return;
    const ref = paidInvoices.find((d) => d.id === refInvoiceId);
    if (!ref) return;
    setCustomerPo((current) => current || ref.customer_po_number || "");
    setTaskName((current) => current || ref.task_name || "");
  }, [refInvoiceId, paidInvoices, isEditing]);

  function updateItem(
    key: string,
    field: "quantity" | "unitPrice" | "unit" | "discountPercent",
    value: string,
  ) {
    setStepError(null);
    setError("");
    setItems((prev) =>
      prev.map((it) => {
        if (it.key !== key) return it;
        const updated = { ...it };
        if (field === "quantity") {
          const next = applyQuantityChange(
            {
              quantity: updated.quantity,
              baseQuantity: updated.baseQuantity,
              basePerUnit: updated.basePerUnit,
            },
            parseFloat(value) || 0,
          );
          updated.quantity = next.quantity;
          updated.baseQuantity = next.baseQuantity;
          updated.basePerUnit = next.basePerUnit;
        }
        if (field === "unitPrice") updated.unitPrice = parseFloat(value) || 0;
        if (field === "unit") updated.unit = value;
        if (field === "discountPercent") updated.discountPercent = parseFloat(value) || 0;
        updated.lineTotal = calculateLineAmounts({
          unit_price: updated.unitPrice,
          quantity: updated.quantity,
          discount_percent: updated.discountPercent,
        }).lineTotal;
        return updated;
      }),
    );
  }

  function removeItem(key: string) {
    setStepError(null);
    setError("");
    setItems((prev) => prev.filter((it) => it.key !== key));
  }

  function handleAddCatalogItem(itemId: string) {
    const cat = catalogItems.find((i) => i.id === itemId);
    if (!cat) return;
    setStepError(null);
    setError("");
    setItems((prev) => [
      ...prev,
      {
        key: uid(),
        itemId: cat.id,
        itemSku: cat.sku,
        itemName: cat.name,
        lineNote: "",
        itemType: cat.item_type,
        unit: cat.base_unit,
        unitPrice: cat.unit_price,
        quantity: 1,
        baseQuantity: 1,
        basePerUnit: 1,
        discountPercent: 0,
        lineTotal: cat.unit_price,
      },
    ]);
  }

  async function handleSave(status: "draft" | "issued") {
    if (!userId) {
      setStepError(null);
      setError("กำลังโหลดข้อมูลผู้ใช้ กรุณาลองอีกครั้ง");
      focusFormAlert("credit-step-error");
      return;
    }
    if (!customer) {
      setStepError(null);
      setError(CREDIT_NOTE_WIZARD_ERRORS.customer);
      setStep(1);
      toast.error(CREDIT_NOTE_WIZARD_ERRORS.customer);
      focusFormAlert("credit-step-error");
      return;
    }
    if (items.length === 0) {
      setStepError(null);
      setError(CREDIT_NOTE_WIZARD_ERRORS.noItems);
      setStep(2);
      focusFormAlert("credit-step-error");
      return;
    }

    const taxResult = calculateTax(
      items.map((it) => ({
        unit_price: it.unitPrice,
        quantity: it.quantity,
        discount_percent: it.discountPercent,
      })),
      vatRegistered,
      vatRate,
      whtRate,
      { discountPercent: documentDiscountPercent },
    );

    // Guardrail: cumulative active credits against the source invoice must not
    // exceed its total (prevents over-crediting). Debit notes have no upper limit.
    if (!isDebit && refInvoiceId) {
      const refInvoice = paidInvoices.find((d) => d.id === refInvoiceId);
      const invoiceTotal = Number(refInvoice?.total_amount || 0);
      const remainingCreditable = invoiceTotal - existingCreditTotal;
      if (invoiceTotal > 0 && taxResult.total > remainingCreditable + 0.01) {
        setStepError(null);
        setError(
          `ยอดใบลดหนี้รวมเกินกว่าที่จะลดได้ — ใบแจ้งหนี้ ${refInvoice?.doc_number || ""} วงเงินคงเหลือที่ลดได้ ฿${remainingCreditable.toLocaleString("th-TH", { minimumFractionDigits: 2 })}`,
        );
        focusFormAlert("credit-step-error");
        return;
      }
    }

    setSaving(true);
    setError("");
    setStepError(null);

    const effectiveIssueDate = issueDate || todayString();

    try {
      const docNumber = !isEditing
        ? await resolveDocNumber(
            userId,
            docType,
            effectiveIssueDate,
            docNumberOverride,
            docId || undefined,
          )
        : null;

      const pLines = items.map((it, idx) => {
        const lineCalc = calculateLineAmounts({
          unit_price: it.unitPrice,
          quantity: it.quantity,
          discount_percent: it.discountPercent,
        });
        return {
          item_id: it.itemId || null,
          item_name: it.itemName,
          line_note: it.lineNote.trim() || null,
          item_sku: it.itemSku || null,
          item_type: it.itemType,
          unit: it.unit,
          unit_price: it.unitPrice,
          quantity: it.quantity,
          base_quantity: it.baseQuantity,
          discount_percent: it.discountPercent,
          discount_amount: lineCalc.discountAmount,
          line_total: lineCalc.lineTotal,
          sort_order: idx,
        };
      });

      // Transactional path: document + lines + over-credit recheck + stock
      // return all commit together or not at all (see save_adjustment_note).
      const { data: savedId, error: saveError } = await supabase.rpc("save_adjustment_note", {
        p_user_id: userId,
        p_document: {
          id: docId || null,
          doc_type: docType,
          status,
          deal_id: dealId || null,
          customer_id: customer.id,
          doc_number: docNumber,
          issue_date: effectiveIssueDate,
          vat_registered: vatRegistered,
          vat_rate: vatRate,
          wht_rate: whtConfirmed ? whtRate : 0,
          discount_percent: documentDiscountPercent,
          discount_amount: taxResult.discountAmount,
          subtotal: taxResult.subtotal,
          vat_amount: taxResult.vatAmount,
          total_amount: taxResult.total,
          wht_amount: taxResult.whtAmount,
          net_payable: taxResult.netPayable,
          note: note || null,
          customer_po_number: customerPo.trim() || null,
          task_name: taskName.trim() || null,
          converted_from_id: refInvoiceId || null,
        },
        p_lines: pLines,
      });
      if (saveError) throw saveError;
      const targetDocId =
        typeof savedId === "string"
          ? savedId
          : Array.isArray(savedId)
            ? (savedId as string[])[0]
            : (savedId as any)?.id;
      if (!targetDocId) throw new Error("เกิดข้อผิดพลาดในการบันทึก");

      toast.success(status === "issued" ? `${issueVerbTh}แล้ว` : "บันทึกฉบับร่างแล้ว");
      if (status === "issued") warmPdfAfterFinalize(targetDocId);
      navigate(`/documents/${targetDocId}`, { replace: true });
    } catch (err: any) {
      setError(err.message || "เกิดข้อผิดพลาด");
      toast.error(err.message || "เกิดข้อผิดพลาด");
      focusFormAlert("credit-step-error");
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <AppShell title={headerTitle} showBack>
        <Spinner />
      </AppShell>
    );
  }

  if (error && !customer) {
    return (
      <AppShell title={issueVerbTh} showBack>
        <p className="text-body text-danger-text">{error}</p>
      </AppShell>
    );
  }

  const wizardValidation = {
    customerId: customer?.id ?? null,
    issueDate,
    itemCount: items.length,
  };
  const step1Done = validateCreditNoteWizardStep(1, wizardValidation).ok;
  const step2Done = validateCreditNoteWizardStep(2, wizardValidation).ok;

  const clearStepMessages = () => {
    setStepError(null);
    setError("");
  };

  const failWizardStep = (result: {
    step: CreditNoteWizardStep;
    code: CreditNoteWizardIssueCode;
    error: string;
  }) => {
    setError("");
    setStepError(result.error);
    if (result.step !== step) setStep(result.step);
    focusFormAlert("credit-step-error");
  };

  const handleWizardNext = () => {
    if (isReadOnly) {
      clearStepMessages();
      setStep(adjacentCreditNoteWizardStep(step, "next"));
      return;
    }
    const result = validateCreditNoteWizardStep(step, wizardValidation);
    if (!result.ok) {
      failWizardStep({ ...result, step });
      return;
    }
    clearStepMessages();
    setStep(adjacentCreditNoteWizardStep(step, "next"));
  };

  const handleWizardBack = () => {
    clearStepMessages();
    setStep(adjacentCreditNoteWizardStep(step, "back"));
  };

  /** Open an accordion step; future steps validate every earlier step first. */
  const handleStepOpen = (target: CreditNoteWizardStep) => {
    if (target === step) return;
    // Read-only notes are for viewing only: every step opens without validation.
    if (isReadOnly || target < step) {
      clearStepMessages();
      setStep(target);
      return;
    }
    const result = navigateCreditNoteWizardStep(step, target, wizardValidation);
    if (!result.ok) {
      failWizardStep(result);
      return;
    }
    clearStepMessages();
    setStep(result.step);
  };

  const netPayableLabel = `${isDebit ? "ยอดเพิ่มสุทธิ" : "ยอดลดสุทธิ"} ฿${tax.netPayable.toLocaleString("th-TH", { minimumFractionDigits: 2 })}`;
  const step1Summary = creditNoteStep1Summary({
    customerName: customer?.name,
    issueDateLabel: issueDate ? docDate.date(issueDate) : "ยังไม่เลือกวันที่",
  });
  const step2Summary = creditNoteLinesSummary(items.length);
  const step3Summary = creditNoteSummaryStepSummary(items.length, netPayableLabel);
  const bannerMessage = stepError || error;

  return (
    <AppShell title={headerTitle} showBack>
      <div className="pb-4">
        <FormStepHeader
          title={headerTitle}
          steps={CREDIT_NOTE_WIZARD_STEPS}
          step={step}
          progressLabel={`ขั้นตอน${docTitleTh}`}
        />

        <div className="mt-4 space-y-3">
          {bannerMessage && (
            <div
              id="credit-step-error"
              role="alert"
              tabIndex={-1}
              className="flex items-start gap-2 rounded-control border border-danger-border bg-danger-soft px-3 py-2 text-label font-medium leading-5 text-danger-text focus:outline-none focus-visible:ring-2 focus-visible:ring-danger-border"
            >
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <p>{bannerMessage}</p>
            </div>
          )}

          <FormAccordionStep
            step={1}
            id="credit-step-customer"
            title={creditNoteWizardStepName(1)}
            active={step === 1}
            done={visitedSteps.has(1) && step1Done}
            summary={step1Summary}
            onOpen={() => handleStepOpen(1)}
          >
            <div className="space-y-3">
              <div className="rounded-control border border-card-border bg-paper-soft p-3">
                <div className="text-label text-ink-500">ลูกค้า</div>
                <p className="mt-0.5 text-body font-medium text-ink-900">{customer?.name || "-"}</p>
              </div>
              <div className="rounded-card border border-line-soft bg-paper-field px-4 py-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-label text-ink-500">วันที่ที่ใช้บนเอกสาร</div>
                    <div className="mt-1 text-body font-semibold text-ink-900">
                      {docDate.date(issueDate)}
                    </div>
                  </div>
                  {!isReadOnly && (
                    <div className="flex flex-wrap gap-2">
                      {issueDate !== todayString() && (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            clearStepMessages();
                            setIssueDate(todayString());
                            setShowIssueDatePicker(false);
                          }}
                        >
                          ใช้วันนี้
                        </Button>
                      )}
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setShowIssueDatePicker((prev) => !prev)}
                      >
                        {showIssueDatePicker || issueDate !== todayString()
                          ? "เปลี่ยนวันที่"
                          : "ออกย้อนหลัง"}
                      </Button>
                    </div>
                  )}
                </div>
                {(showIssueDatePicker || issueDate !== todayString()) && !isReadOnly && (
                  <div className="mt-3 border-t border-line-faint pt-3">
                    <div className="rounded-card border border-card-border bg-white p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-body font-medium text-ink-900">
                            วันที่ออกเอกสาร
                          </span>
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
                          ใช้เป็นวันที่ออกเอกสารและวันที่ในเลขที่เอกสาร
                        </div>
                        <div className="w-full sm:w-56">
                          <DateInput
                            id="creditNoteIssueDate"
                            value={issueDate}
                            max={todayString()}
                            onChange={(e) => {
                              clearStepMessages();
                              setIssueDate(e.target.value);
                            }}
                            aria-label="วันที่ออกเอกสาร"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {!isEditing && paidInvoices.length > 0 && (
                <>
                  <Select
                    label="อ้างอิงใบแจ้งหนี้เดิม"
                    value={refInvoiceId}
                    onChange={(e) => {
                      clearStepMessages();
                      setRefInvoiceId(e.target.value);
                    }}
                  >
                    {paidInvoices.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.doc_number} — ฿
                        {d.total_amount.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                      </option>
                    ))}
                  </Select>
                  {!isDebit &&
                    (() => {
                      const refInvoice = paidInvoices.find((d) => d.id === refInvoiceId);
                      const invoiceTotal = Number(refInvoice?.total_amount || 0);
                      if (!refInvoice || invoiceTotal <= 0) return null;
                      const remaining = invoiceTotal - existingCreditTotal;
                      return (
                        <p
                          className={`text-label leading-5 ${remaining <= 0 ? "text-warning-text" : "text-ink-500"}`}
                        >
                          {remaining > 0
                            ? `วงเงินคงเหลือที่ลดได้จากใบนี้: ฿${remaining.toLocaleString("th-TH", { minimumFractionDigits: 2 })}`
                            : "ใบแจ้งหนี้นี้ถูกลดหนี้ครบวงเงินแล้ว"}
                        </p>
                      );
                    })()}
                </>
              )}

              {!isEditing && paidInvoices.length === 0 && (
                <div className="rounded-card border border-dashed border-card-border bg-page-bg px-4 py-4">
                  <div className="text-body font-medium text-ink-900">
                    อ้างอิงใบแจ้งหนี้เดิม (ไม่บังคับ)
                  </div>
                  <p className="mt-1 text-body text-ink-500">ไม่มีเอกสารที่ชำระแล้วในงานขายนี้</p>
                  <p className="mt-1 text-label leading-5 text-ink-400">
                    การอ้างอิงใบแจ้งหนี้ไม่บังคับ — คุณสามารถเพิ่มรายการจากแค็ตตาล็อกในขั้นตอนที่ 2
                    เพื่อออก{docTitleTh}ได้เลย หากต้องการอ้างอิงใบแจ้งหนี้ ให้ชำระใบแจ้งหนี้ก่อน
                  </p>
                </div>
              )}

              {isEditing && refInvoiceId && (
                <div className="rounded-control border border-card-border bg-paper-soft p-3">
                  <span className="text-label text-ink-500">อ้างอิง</span>
                  <p className="mt-0.5 text-body font-medium text-ink-900">
                    {refInvoiceLines.length > 0
                      ? paidInvoices.find((d) => d.id === refInvoiceId)?.doc_number || refInvoiceId
                      : refInvoiceId}
                  </p>
                </div>
              )}
            </div>
          </FormAccordionStep>

          <FormAccordionStep
            step={2}
            id="credit-step-lines"
            title={creditNoteWizardStepName(2)}
            active={step === 2}
            done={visitedSteps.has(2) && step2Done}
            summary={step2Summary}
            onOpen={() => handleStepOpen(2)}
          >
            {items.length === 0 ? (
              <div className="rounded-card border border-dashed border-card-border bg-page-bg px-4 py-6 text-center text-body text-ink-500">
                ยังไม่มีรายการ — เลือกอ้างอิงใบแจ้งหนี้ด้านบนหรือเพิ่มรายการจากแค็ตตาล็อก
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-label">
                  <thead>
                    <tr className="border-b border-card-border text-ink-500">
                      <th className="w-8 py-2 pr-1 text-left font-medium">#</th>
                      <th className="py-2 pr-2 text-left font-medium">รายการ</th>
                      <th className="w-16 py-2 pr-2 text-right font-medium">จำนวน</th>
                      <th className="w-20 py-2 pr-2 text-right font-medium">ราคา/หน่วย</th>
                      <th className="w-20 py-2 pr-2 text-right font-medium">รวม</th>
                      {!isReadOnly && <th className="w-11" />}
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((it, idx) => (
                      <tr key={it.key} className="border-b border-card-border/50">
                        <td className="py-2 pr-1 text-ink-400">{idx + 1}</td>
                        <td className="py-2 pr-2">
                          <div className="max-w-[160px] truncate text-body font-medium text-ink-900">
                            {it.itemName}
                          </div>
                          {it.lineNote ? (
                            <div className="mt-0.5 text-label text-ink-500">{it.lineNote}</div>
                          ) : null}
                          <div className="text-label text-ink-400">{it.unit}</div>
                        </td>
                        <td className="py-2 pr-2">
                          {isReadOnly ? (
                            <span className="block text-right">{it.quantity}</span>
                          ) : (
                            <NumericInput
                              value={it.quantity}
                              maxFractionDigits={3}
                              onTextChange={(text) => updateItem(it.key, "quantity", text)}
                              className="px-1 py-1 text-right text-label"
                            />
                          )}
                        </td>
                        <td className="py-2 pr-2">
                          {isReadOnly ? (
                            <span className="block text-right">
                              {it.unitPrice.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                            </span>
                          ) : (
                            <NumericInput
                              value={it.unitPrice}
                              maxFractionDigits={2}
                              minFractionDigits={2}
                              onTextChange={(text) => updateItem(it.key, "unitPrice", text)}
                              className="px-1 py-1 text-right text-label"
                            />
                          )}
                        </td>
                        <td className="py-2 pr-2 text-right font-medium tabular-nums">
                          {it.lineTotal.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                        </td>
                        {!isReadOnly && (
                          <td className="py-2 text-center">
                            <button
                              type="button"
                              aria-label={`ลบรายการ ${it.itemName}`}
                              onClick={() => removeItem(it.key)}
                              className="inline-flex h-11 w-11 items-center justify-center rounded-control text-label text-danger-text transition-colors hover:bg-danger-soft hover:text-danger-strong md:h-8 md:w-8"
                            >
                              ✕
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {!isReadOnly && (
              <div className="mt-3 flex items-center gap-2">
                <CatalogAutocomplete
                  items={catalogItems}
                  value={addItemInput}
                  onChange={setAddItemInput}
                  onSelect={(cat) => {
                    handleAddCatalogItem(cat.id);
                    setAddItemInput("");
                  }}
                  placeholder="+ เพิ่มรายการจากแค็ตตาล็อก"
                  onCreate={async (input) => {
                    const created = await addItem(input);
                    handleAddCatalogItem(created.id);
                    setAddItemInput("");
                    return created;
                  }}
                />
              </div>
            )}
          </FormAccordionStep>

          <FormAccordionStep
            step={3}
            id="credit-step-summary"
            title={creditNoteWizardStepName(3)}
            active={step === 3}
            done={visitedSteps.has(3) && step1Done && step2Done}
            summary={step3Summary}
            onOpen={() => handleStepOpen(3)}
          >
            <div className="space-y-1 text-body">
              <div className="flex justify-between">
                <span className="text-ink-500">
                  {isDebit ? "ยอดเพิ่มก่อน VAT" : "ยอดลดก่อน VAT"}
                </span>
                <span className="tabular-nums">
                  ฿{tax.subtotal.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                </span>
              </div>
              {vatRegistered && (
                <div className="flex justify-between">
                  <span className="text-ink-500">
                    {isDebit ? "VAT ที่เพิ่ม" : "VAT ที่ลด"} {vatRate}%
                  </span>
                  <span className="tabular-nums">
                    ฿{tax.vatAmount.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                  </span>
                </div>
              )}
              {vatRegistered && (
                <div className="flex justify-between">
                  <span className="text-ink-500">
                    {isDebit ? "ยอดเพิ่มรวม (รวม VAT)" : "ยอดลดรวม (รวม VAT)"}
                  </span>
                  <span className="font-semibold tabular-nums">
                    ฿{tax.total.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                  </span>
                </div>
              )}
              {whtConfirmed && tax.whtAmount > 0 && (
                <>
                  <div className="flex justify-between">
                    <span className="text-ink-500">WHT ที่เกี่ยวข้อง {whtRate}%</span>
                    <span className="tabular-nums">
                      ฿{tax.whtAmount.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div className="flex justify-between border-t border-card-border pt-1 font-semibold">
                    <span>{isDebit ? "ยอดเพิ่มสุทธิ" : "ยอดเครดิตสุทธิ"}</span>
                    <span className="tabular-nums">
                      ฿{tax.netPayable.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                    </span>
                  </div>
                </>
              )}
              {!vatRegistered && (
                <div className="flex justify-between border-t border-card-border pt-1 font-semibold">
                  <span>{isDebit ? "ยอดเพิ่มรวม" : "ยอดลดรวม"}</span>
                  <span className="tabular-nums">
                    ฿{tax.netPayable.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                  </span>
                </div>
              )}
            </div>

            <div className="mt-4">
              <label
                htmlFor="creditNoteNote"
                className="mb-1 block text-label font-medium text-ink-600"
              >
                บันทึก
              </label>
              <textarea
                id="creditNoteNote"
                value={note}
                onChange={(e) => {
                  clearStepMessages();
                  setNote(e.target.value);
                }}
                placeholder={
                  isDebit
                    ? "เหตุผลการเพิ่มหนี้ (เช่น ค่าใช้จ่ายเพิ่มเติมตามข้อตกลง)"
                    : "เหตุผลการลดหนี้ (เช่น สินค้าเสียหาย, คืนเงินบางส่วน)"
                }
                rows={3}
                disabled={isReadOnly}
                className="w-full resize-none rounded-control border border-card-border bg-white px-3 py-2 text-body placeholder:text-ink-400 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:bg-paper-field"
              />
            </div>

            {!isReadOnly && (
              <div className="mt-4 rounded-card border border-warning-border bg-warning-soft px-3 py-3">
                <label className="flex items-start gap-2 text-label text-warning-text">
                  <input
                    type="checkbox"
                    checked={whtConfirmed}
                    onChange={(event) => {
                      clearStepMessages();
                      setWhtConfirmed(event.target.checked);
                    }}
                    className="mt-0.5 h-4 w-4 accent-primary"
                  />
                  <span>
                    <span className="font-medium">มีการหักภาษี ณ ที่จ่ายจริงสำหรับรายการนี้</span>
                    <span className="mt-0.5 block text-label leading-4 text-warning-text">
                      เปิดใช้เฉพาะกรณีที่เกี่ยวข้องกับการชำระเงินจริงและมี/จะมีหนังสือรับรองหัก ณ
                      ที่จ่าย
                    </span>
                  </span>
                </label>
                {whtConfirmed && (
                  <Select
                    label="อัตราภาษีหัก ณ ที่จ่าย"
                    value={String(whtRate)}
                    onChange={(event) => {
                      clearStepMessages();
                      setWhtRate(Number(event.target.value) || 0);
                    }}
                    className="mt-2"
                  >
                    {WHT_RATE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </Select>
                )}
              </div>
            )}

            <EditableDocNumber
              value={docNumberOverride}
              onChange={(value) => {
                if (isReadOnly) return;
                clearStepMessages();
                setDocNumberOverride(value);
              }}
              placeholder={`เลขที่${docTitleTh} (เว้นว่าง = สร้างอัตโนมัติ)`}
              autoGenerate={async () =>
                userId && !isEditing
                  ? await resolveDocNumber(
                      userId,
                      docType,
                      issueDate || todayString(),
                      undefined,
                      docId || undefined,
                    )
                  : ""
              }
              disabled={isReadOnly}
              className="mt-3"
            />
          </FormAccordionStep>
        </div>

        {!isReadOnly ? (
          <FormWizardFooter
            step={step}
            totalSteps={CREDIT_NOTE_WIZARD_TOTAL_STEPS}
            onBack={handleWizardBack}
            onNext={handleWizardNext}
            nextDisabled={loadingRefInvoiceLines}
            saving={saving}
            context={`${customer?.name || ""} · ${items.length} รายการ`}
            totalLabel={isDebit ? "ยอดเพิ่มสุทธิ" : "ยอดลดสุทธิ"}
            total={tax.netPayable}
            finalSecondary={{
              label: "บันทึกฉบับร่าง",
              onClick: () => handleSave("draft"),
              loading: saving,
              disabled: saving,
            }}
            finalPrimary={{
              label: issueVerbTh,
              onClick: () => handleSave("issued"),
              loading: saving,
              disabled: saving,
            }}
          />
        ) : null}
      </div>
    </AppShell>
  );
}
