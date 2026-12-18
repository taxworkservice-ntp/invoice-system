import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronDown, MoreHorizontal, TriangleAlert } from "lucide-react";
import { AppShell } from "../layout/AppShell";
import { Card } from "../ui/Card";
import { Button } from "../ui/Button";
import { Input, Select } from "../ui/Input";
import { StatusPill } from "../ui/StatusPill";
import { DateInput } from "../ui/DateInput";
import { Badge } from "../ui/Badge";
import { EmptyState } from "../ui/EmptyState";
import { Modal } from "../ui/Modal";
import { Spinner } from "../ui/Spinner";
import { CustomerPickerModal } from "../customers/CustomerPickerModal";
import { FormStepHeader } from "./FormStepHeader";
import { FormAccordionStep } from "./FormAccordionStep";
import { FormWizardFooter } from "./FormWizardFooter";
import { useAuth, useClientProfile } from "../../hooks/useAuth";
import { useCustomers } from "../../hooks/useCustomers";
import { useToast } from "../../hooks/useToast";
import { useCreateDocument } from "../../hooks/useCreateDocument";
import { supabase } from "../../lib/supabase";
import { warmPdfAfterFinalize } from "../../lib/pdfWarm";
import { useDocDate } from "../YearEraProvider";
import { assertDocNumberAvailable, resolveDocNumber } from "../../lib/docNumber";
import {
  BILLING_NOTE_DRAFT_ONLY_MESSAGE,
  diffBillingNoteSelection,
  getBillingNoteEditState,
  planBillingNoteInvoiceChanges,
  resolveBillingNoteDealId,
} from "../../lib/billingNote";
import {
  BILLING_NOTE_WIZARD_ERRORS,
  BILLING_NOTE_WIZARD_STEPS,
  BILLING_NOTE_WIZARD_TOTAL_STEPS,
  adjacentBillingNoteWizardStep,
  billingNoteInvoicesSummary,
  billingNoteStep1Summary,
  billingNoteSummaryStepSummary,
  billingNoteWizardStepName,
  navigateBillingNoteWizardStep,
  validateBillingNoteWizardStep,
  type BillingNoteWizardIssueCode,
  type BillingNoteWizardStep,
} from "../../lib/billingNoteWizard";
import { focusFormAlert } from "../../lib/formWizardDom";
import { addDaysString, businessTodayString } from "../../lib/devDate";
import { deleteDraftDocument } from "../../lib/documentDelete";
import { WHT_RATE_OPTIONS } from "../../constants";
import type {
  BillingNoteInvoice,
  Customer,
  Deal,
  Document,
  DocumentLineItem,
  DocumentStatus,
  WhtRate,
} from "../../types";
import { EditableDocNumber, EditableDocNumberInline } from "./EditableDocNumber";

type InvoiceOption = Document & {
  line_items: DocumentLineItem[];
  deal?: Pick<Deal, "id" | "title"> | null;
  itemSummary: string;
  linkedBillingNoteId?: string | null;
  linkedBillingNoteStatus?: DocumentStatus | null;
  isLockedByOtherBillingNote?: boolean;
  isVoidedLinked?: boolean;
};

type FormErrors = Partial<
  Record<"customer" | "issueDate" | "invoices" | "dueDate" | "general", string>
>;

function resolveCreditTermDays(
  customer: Customer | null | undefined,
  clientProfileDays: number | null | undefined,
): number {
  return customer?.credit_term_days ?? clientProfileDays ?? 7;
}

const CREDIT_PRESETS = [0, 7, 15, 30, 60];

function diffDays(from: string, to: string): number {
  const a = new Date(`${from}T00:00:00`);
  const b = new Date(`${to}T00:00:00`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 0;
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

function buildItemSummary(items: DocumentLineItem[]) {
  if (!items.length) return "ไม่มีรายการ";
  const summary = items
    .slice(0, 2)
    .map((item) => `${item.item_name} × ${item.quantity}`)
    .join(", ");
  return items.length > 2 ? `${summary} และอีก ${items.length - 2} รายการ` : summary;
}

function uniqueStrings(values: (string | null | undefined)[]) {
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}

function staticSkeletonLine(className: string) {
  return <div className={`rounded bg-line-faint ${className}`} />;
}

interface BillingNoteFormProps {
  dealId?: string;
  documentId?: string;
  /** Entry from a customer page — pre-picks that customer once the list loads. */
  initialCustomerId?: string;
}

export function BillingNoteForm({ dealId, documentId, initialCustomerId }: BillingNoteFormProps) {
  const navigate = useNavigate();
  const docDate = useDocDate();
  const createDocument = useCreateDocument();
  const { profile } = useAuth();
  const userId = profile?.id;
  const { clientProfile } = useClientProfile(userId);
  const businessToday = businessTodayString(clientProfile);
  const todayString = () => businessToday;
  const { customers, loading: customersLoading, addCustomer } = useCustomers(userId);
  const toast = useToast();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<"draft" | "preview" | null>(null);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [docNumberOverride, setDocNumberOverride] = useState("");

  const [existingDocument, setExistingDocument] = useState<Document | null>(null);
  const [currentDocumentId, setCurrentDocumentId] = useState<string | undefined>(documentId);
  const [currentDeal, setCurrentDeal] = useState<
    (Pick<Deal, "id" | "title"> & { customer?: Customer | null }) | null
  >(null);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false);

  const [issueDate, setIssueDate] = useState(() => businessTodayString(clientProfile));
  const [dueDate, setDueDate] = useState(() =>
    addDaysString(businessTodayString(clientProfile), 7),
  );
  const [creditDays, setCreditDays] = useState(() =>
    String(resolveCreditTermDays(null, clientProfile?.credit_term_days)),
  );

  useEffect(() => {
    if (!initialCustomerId || documentId || selectedCustomer) return;
    const match = customers.find((customer) => customer.id === initialCustomerId);
    if (match) setSelectedCustomer(match);
  }, [customers, documentId, initialCustomerId, selectedCustomer]);

  useEffect(() => {
    if (documentId) return;
    const realToday = businessTodayString(null);
    if (issueDate === realToday) {
      setIssueDate(businessToday);
      const days = resolveCreditTermDays(selectedCustomer, clientProfile?.credit_term_days);
      setDueDate(addDaysString(businessToday, days));
      setCreditDays(String(days));
    }
  }, [businessToday, clientProfile?.credit_term_days, documentId, issueDate, selectedCustomer]);

  useEffect(() => {
    if (clientProfile && !documentId) {
      const days = resolveCreditTermDays(selectedCustomer, clientProfile.credit_term_days);
      setDueDate(addDaysString(issueDate, days));
      setCreditDays(String(days));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientProfile, selectedCustomer]);

  const [note, setNote] = useState("");
  const [whtRate, setWhtRate] = useState<WhtRate>("0");
  // PO/job reference carried from the invoiced side (printed in the classic V2
  // info band). No inputs here — first non-empty value among the selected
  // invoices wins silently; restored from the saved draft on edit.
  const [customerPo, setCustomerPo] = useState("");
  const [taskName, setTaskName] = useState("");
  const derivedPoTaskRef = useRef({ po: "", task: "" });

  const [invoiceOptions, setInvoiceOptions] = useState<InvoiceOption[]>([]);
  const [selectedInvoiceIds, setSelectedInvoiceIds] = useState<Set<string>>(new Set());
  const [savedInvoiceIds, setSavedInvoiceIds] = useState<Set<string>>(new Set());
  const [loadingInvoices, setLoadingInvoices] = useState(false);
  const [otherDealsExpanded, setOtherDealsExpanded] = useState(false);
  const [errors, setErrors] = useState<FormErrors>({});
  const [showVoidedWarning, setShowVoidedWarning] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false);
  const [step, setStep] = useState<BillingNoteWizardStep>(1);
  const [stepError, setStepError] = useState<string | null>(null);
  const [visitedSteps, setVisitedSteps] = useState<Set<BillingNoteWizardStep>>(
    () => new Set<BillingNoteWizardStep>([1]),
  );

  const initialHydratedRef = useRef(false);
  const stepMountedRef = useRef(false);
  const customerLocked = Boolean(dealId || existingDocument);
  const editState = getBillingNoteEditState(existingDocument?.status);
  const readOnly = editState.readOnly;
  const isDraft = editState.isDraft;

  const selectedCustomerId = selectedCustomer?.id || null;

  const selectedInvoices = useMemo(
    () => invoiceOptions.filter((invoice) => selectedInvoiceIds.has(invoice.id)),
    [invoiceOptions, selectedInvoiceIds],
  );

  // Flow-down: first non-empty PO/task among the selected invoices (until the
  // user-editable draft value differs — same guard as the invoice forms).
  const selectedInvoiceIdsKey = selectedInvoices.map((invoice) => invoice.id).join(",");
  useEffect(() => {
    const withPo = selectedInvoices.find((invoice) => (invoice.customer_po_number || "").trim());
    const withTask = selectedInvoices.find((invoice) => (invoice.task_name || "").trim());
    const po = withPo?.customer_po_number?.trim() || "";
    const task = withTask?.task_name?.trim() || "";
    setCustomerPo((current) =>
      current === derivedPoTaskRef.current.po || current === "" ? po : current,
    );
    setTaskName((current) =>
      current === derivedPoTaskRef.current.task || current === "" ? task : current,
    );
    derivedPoTaskRef.current = { po, task };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedInvoiceIdsKey]);

  const availableCurrentDealInvoices = useMemo(() => {
    if (!dealId) return [];
    return invoiceOptions.filter((invoice) => invoice.deal_id === dealId);
  }, [dealId, invoiceOptions]);

  const otherDealInvoices = useMemo(() => {
    if (!dealId) return invoiceOptions;
    return invoiceOptions.filter((invoice) => invoice.deal_id !== dealId);
  }, [dealId, invoiceOptions]);

  const otherDealInvoiceGroups = useMemo(() => {
    const grouped = new Map<string, { dealId: string; label: string; invoices: InvoiceOption[] }>();
    for (const invoice of otherDealInvoices) {
      const key = invoice.deal_id || `no-deal-${invoice.id}`;
      const label = invoice.deal?.title || selectedCustomer?.name || "งานขายไม่มีชื่อ";
      const group = grouped.get(key) || { dealId: key, label, invoices: [] };
      group.invoices.push(invoice);
      grouped.set(key, group);
    }
    return [...grouped.values()];
  }, [otherDealInvoices, selectedCustomer?.name]);

  const totals = useMemo(() => {
    const subtotal = selectedInvoices.reduce((sum, invoice) => sum + invoice.subtotal, 0);
    const vatAmount = selectedInvoices.reduce((sum, invoice) => sum + invoice.vat_amount, 0);
    const totalAmount = selectedInvoices.reduce((sum, invoice) => sum + invoice.total_amount, 0);
    const whtPercent = parseFloat(whtRate);
    const whtAmount = Math.round(subtotal * whtPercent) / 100;
    const netPayable = Math.round((totalAmount - whtAmount) * 100) / 100;
    return {
      subtotal: Math.round(subtotal * 100) / 100,
      vatAmount: Math.round(vatAmount * 100) / 100,
      totalAmount: Math.round(totalAmount * 100) / 100,
      whtAmount: Math.round(whtAmount * 100) / 100,
      netPayable,
    };
  }, [selectedInvoices, whtRate]);

  const pastDueDate = dueDate ? new Date(dueDate) < new Date(todayString()) : false;

  // Scroll/focus the new step on step changes (skip the initial mount).
  useEffect(() => {
    if (!stepMountedRef.current) {
      stepMountedRef.current = true;
      return;
    }
    const anchorId = (
      {
        1: "billing-step-customer",
        2: "billing-step-invoices",
        3: "billing-step-summary",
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

  // A completed invoice load clears the transient "no invoices" error that a
  // quick Next/step click may have produced while the list was still loading.
  useEffect(() => {
    if (loadingInvoices) return;
    setStepError((current) => (current === BILLING_NOTE_WIZARD_ERRORS.invoices ? null : current));
    setErrors((prev) => (prev.invoices ? { ...prev, invoices: "" } : prev));
  }, [loadingInvoices]);

  const wizardValidation = useMemo(
    () => ({
      customerId: selectedCustomerId,
      issueDate,
      dueDate,
      selectedInvoiceCount: selectedInvoices.length,
    }),
    [dueDate, issueDate, selectedCustomerId, selectedInvoices.length],
  );

  const loadInvoiceOptions = useCallback(
    async (customerId: string, currentDocId?: string, currentDealId?: string) => {
      if (!userId) return;
      setLoadingInvoices(true);

      const currentLinksPromise = currentDocId
        ? supabase.from("billing_note_invoices").select("*").eq("billing_note_id", currentDocId)
        : Promise.resolve({ data: [] as BillingNoteInvoice[], error: null });

      const { data: currentLinks } = await currentLinksPromise;
      const currentLinkIds = new Set((currentLinks || []).map((link) => link.invoice_id));

      const { data: invoiceDocs, error: invoiceError } = await supabase
        .from("documents")
        .select("*, deal:deal_id(id, title)")
        .eq("user_id", userId)
        .eq("customer_id", customerId)
        .eq("doc_type", "invoice")
        .in("status", ["sent", "in_billing", "voided", "paid"])
        .order("issue_date", { ascending: true });

      if (invoiceError) {
        setLoadingInvoices(false);
        throw invoiceError;
      }

      const invoiceIds = (invoiceDocs || []).map((invoice: any) => invoice.id);
      const linkedInvoiceIds = [...currentLinkIds].filter((id) => !invoiceIds.includes(id));
      const allInvoiceIds = uniqueStrings([...invoiceIds, ...linkedInvoiceIds]);

      const missingInvoicesPromise = linkedInvoiceIds.length
        ? supabase.from("documents").select("*, deal:deal_id(id, title)").in("id", linkedInvoiceIds)
        : Promise.resolve({ data: [] as any[], error: null });

      const [missingInvoicesResult, lineItemsResult, allLinksResult] = await Promise.all([
        missingInvoicesPromise,
        allInvoiceIds.length
          ? supabase
              .from("document_line_items")
              .select("*")
              .in("document_id", allInvoiceIds)
              .order("sort_order", { ascending: true })
          : Promise.resolve({ data: [] as DocumentLineItem[], error: null }),
        allInvoiceIds.length
          ? supabase
              .from("billing_note_invoices")
              .select("invoice_id, billing_note_id")
              .in("invoice_id", allInvoiceIds)
          : Promise.resolve({
              data: [] as { invoice_id: string; billing_note_id: string }[],
              error: null,
            }),
      ]);

      const allInvoicesRaw = [
        ...((invoiceDocs || []) as any[]),
        ...((missingInvoicesResult.data || []) as any[]),
      ];
      const lineItemsByInvoice = new Map<string, DocumentLineItem[]>();
      ((lineItemsResult.data || []) as DocumentLineItem[]).forEach((lineItem) => {
        const existing = lineItemsByInvoice.get(lineItem.document_id) || [];
        existing.push(lineItem);
        lineItemsByInvoice.set(lineItem.document_id, existing);
      });

      const billingNoteIds = uniqueStrings(
        (allLinksResult.data || []).map((link) => link.billing_note_id),
      );
      const { data: billingNoteDocs } = billingNoteIds.length
        ? await supabase.from("documents").select("id, status").in("id", billingNoteIds)
        : { data: [] as Pick<Document, "id" | "status">[] };

      const billingNoteStatusMap = new Map<string, DocumentStatus>();
      ((billingNoteDocs || []) as Pick<Document, "id" | "status">[]).forEach((billingDoc) => {
        billingNoteStatusMap.set(billingDoc.id, billingDoc.status);
      });

      const linkByInvoiceId = new Map<
        string,
        { billingNoteId: string; status: DocumentStatus | null }[]
      >();
      (
        (allLinksResult.data || []) as {
          invoice_id: string;
          billing_note_id: string;
        }[]
      ).forEach((link) => {
        const existing = linkByInvoiceId.get(link.invoice_id) || [];
        existing.push({
          billingNoteId: link.billing_note_id,
          status: billingNoteStatusMap.get(link.billing_note_id) || null,
        });
        linkByInvoiceId.set(link.invoice_id, existing);
      });

      const options: InvoiceOption[] = allInvoicesRaw
        .map((invoice) => {
          const lineItems = lineItemsByInvoice.get(invoice.id) || [];
          const links = linkByInvoiceId.get(invoice.id) || [];
          const activeOtherLink = links.find(
            (link) => link.billingNoteId !== currentDocId && link.status !== "voided",
          );
          const isCurrentLinked = currentLinkIds.has(invoice.id);

          return {
            ...(invoice as Document),
            line_items: lineItems,
            itemSummary: buildItemSummary(lineItems),
            linkedBillingNoteId: activeOtherLink?.billingNoteId || null,
            linkedBillingNoteStatus: activeOtherLink?.status || null,
            isLockedByOtherBillingNote: Boolean(activeOtherLink),
            isVoidedLinked: isCurrentLinked && invoice.status === "voided",
          } satisfies InvoiceOption;
        })
        .filter((invoice) => {
          if (invoice.isLockedByOtherBillingNote) return false;
          if (invoice.status === "sent") return true;
          if (currentLinkIds.has(invoice.id)) return true;
          return false;
        });

      setInvoiceOptions(options);

      if (!initialHydratedRef.current) {
        if (currentDocId) {
          const validLinkedIds = options
            .filter((invoice) => currentLinkIds.has(invoice.id) && invoice.status !== "voided")
            .map((invoice) => invoice.id);
          setSelectedInvoiceIds(new Set(validLinkedIds));
          setSavedInvoiceIds(new Set(validLinkedIds));
          setShowVoidedWarning(options.some((invoice) => invoice.isVoidedLinked));
        } else if (currentDealId) {
          setSelectedInvoiceIds(
            new Set(
              options
                .filter((invoice) => invoice.deal_id === currentDealId && invoice.status === "sent")
                .map((invoice) => invoice.id),
            ),
          );
        }
        initialHydratedRef.current = true;
      } else if (currentDocId) {
        setShowVoidedWarning(options.some((invoice) => invoice.isVoidedLinked));
      }

      setLoadingInvoices(false);
    },
    [userId],
  );

  const loadInitialData = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    try {
      if (documentId) {
        const { data: docData, error: docError } = await supabase
          .from("documents")
          .select("*, customer:customer_id(*), deal:deal_id(id, title)")
          .eq("id", documentId)
          .single();

        if (docError) throw docError;
        const document = docData as unknown as Document & {
          deal?: Pick<Deal, "id" | "title"> | null;
        };
        if (document.doc_type !== "billing_note") {
          navigate(`/documents/${document.id}`, { replace: true });
          return;
        }

        setExistingDocument(document);
        setCurrentDocumentId(document.id);
        setSelectedCustomer(document.customer || null);
        setIssueDate(document.issue_date);
        const loadedDueDate =
          document.due_date ||
          addDaysString(
            document.issue_date,
            resolveCreditTermDays(document.customer, clientProfile?.credit_term_days),
          );
        setDueDate(loadedDueDate);
        setCreditDays(String(Math.max(0, diffDays(document.issue_date, loadedDueDate))));
        setNote(document.note || "");
        setCustomerPo(document.customer_po_number || "");
        setTaskName(document.task_name || "");
        setWhtRate(String(document.wht_rate || clientProfile?.default_wht_rate || "0") as WhtRate);
        setCurrentDeal(
          document.deal
            ? {
                id: document.deal.id,
                title: document.deal.title,
                customer: document.customer,
              }
            : null,
        );

        if (document.customer_id) {
          await loadInvoiceOptions(
            document.customer_id,
            document.id,
            document.deal_id || undefined,
          );
        }
      } else if (dealId) {
        const { data: dealData, error: dealError } = await supabase
          .from("deals")
          .select("*, customers(*)")
          .eq("id", dealId)
          .single();

        if (dealError) throw dealError;
        const customer = (dealData as any).customers as Customer | null;
        setCurrentDeal({
          id: (dealData as any).id,
          title: (dealData as any).title,
          customer,
        });
        if (customer) {
          setSelectedCustomer(customer);
          await loadInvoiceOptions(customer.id, undefined, dealId);
        }
        setWhtRate(clientProfile?.default_wht_rate || "0");
      } else {
        setWhtRate(clientProfile?.default_wht_rate || "0");
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "โหลดข้อมูลฟอร์มไม่สำเร็จ");
      navigate("/documents", { replace: true });
    } finally {
      setLoading(false);
    }
  }, [
    clientProfile?.default_wht_rate,
    dealId,
    documentId,
    loadInvoiceOptions,
    navigate,
    toast,
    userId,
  ]);

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  // Warn before reload/close while the form has unsaved edits.
  useEffect(() => {
    if (!isDirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isDirty]);

  const requestBack = useCallback(() => {
    if (isDirty && isDraft && !readOnly) setLeaveConfirmOpen(true);
    else navigate(-1);
  }, [isDirty, isDraft, navigate, readOnly]);

  useEffect(() => {
    if (loading || !selectedCustomerId || documentId || dealId || !initialHydratedRef.current)
      return;
    loadInvoiceOptions(selectedCustomerId, currentDocumentId, undefined).catch((err: unknown) => {
      toast.error(err instanceof Error ? err.message : "โหลดใบแจ้งหนี้ไม่สำเร็จ");
    });
  }, [
    currentDocumentId,
    dealId,
    documentId,
    loadInvoiceOptions,
    loading,
    selectedCustomerId,
    toast,
  ]);

  const validate = useCallback(() => {
    const nextErrors: FormErrors = {};
    if (!selectedCustomerId) nextErrors.customer = "กรุณาเลือกลูกค้า";
    if (!issueDate) nextErrors.issueDate = "กรุณาระบุวันที่ออกใบวางบิล";
    if (!dueDate) nextErrors.dueDate = "กรุณาระบุวันครบกำหนด";
    else if (dueDate < issueDate) nextErrors.dueDate = "วันครบกำหนดต้องไม่ก่อนวันที่ออกใบวางบิล";
    if (selectedInvoiceIds.size === 0) nextErrors.invoices = "กรุณาเลือกอย่างน้อย 1 ใบแจ้งหนี้";
    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  }, [dueDate, issueDate, selectedCustomerId, selectedInvoiceIds.size]);

  const applyStepIssue = useCallback((code: BillingNoteWizardIssueCode, message: string) => {
    if (code === "customer") {
      setErrors((prev) => ({ ...prev, customer: message, general: "" }));
    } else if (code === "issue-date") {
      setErrors((prev) => ({ ...prev, issueDate: message, general: "" }));
    } else if (code === "due-date" || code === "due-before-issue") {
      setErrors((prev) => ({ ...prev, dueDate: message, general: "" }));
    } else if (code === "no-invoices") {
      setErrors((prev) => ({ ...prev, invoices: message, general: "" }));
    }
  }, []);

  const clearStepMessages = useCallback(() => {
    setStepError(null);
    setErrors({});
  }, []);

  const handleWizardNext = () => {
    if (readOnly) {
      clearStepMessages();
      setStep(adjacentBillingNoteWizardStep(step, "next"));
      return;
    }
    const result = validateBillingNoteWizardStep(step, wizardValidation);
    if (!result.ok) {
      applyStepIssue(result.code, result.error);
      setStepError(result.error);
      focusFormAlert("billing-step-error");
      return;
    }
    clearStepMessages();
    setStep(adjacentBillingNoteWizardStep(step, "next"));
  };

  const handleWizardBack = () => {
    clearStepMessages();
    setStep(adjacentBillingNoteWizardStep(step, "back"));
  };

  /** Open an accordion step; future steps validate every earlier step first. */
  const handleStepOpen = (target: BillingNoteWizardStep) => {
    if (target === step) return;
    // Read-only notes are for viewing only: every step opens without validation
    // (a voided note can legitimately have zero selectable invoices).
    if (readOnly || target < step) {
      clearStepMessages();
      setStep(target);
      return;
    }
    const result = navigateBillingNoteWizardStep(step, target, wizardValidation);
    if (!result.ok) {
      applyStepIssue(result.code, result.error);
      setStepError(result.error);
      if (result.step !== step) setStep(result.step);
      focusFormAlert("billing-step-error");
      return;
    }
    clearStepMessages();
    setStep(result.step);
  };

  const handleSelectCustomer = useCallback(
    (customer: Customer) => {
      setSelectedCustomer(customer);
      setIsDirty(true);
      setStepError(null);
      setErrors((prev) => ({ ...prev, customer: "", general: "" }));
      setInvoiceOptions([]);
      setSelectedInvoiceIds(new Set());
      setSavedInvoiceIds(new Set());
      initialHydratedRef.current = true;
      loadInvoiceOptions(customer.id).catch((err: unknown) => {
        toast.error(err instanceof Error ? err.message : "โหลดใบแจ้งหนี้ไม่สำเร็จ");
      });
    },
    [loadInvoiceOptions, toast],
  );

  const persistBillingNote = useCallback(
    async (options?: {
      assignDocNumber?: boolean;
      showToast?: boolean;
      navigateToDetail?: boolean;
    }) => {
      if (!userId || !selectedCustomerId) return null;
      // Only drafts are editable. A paid/finalized note is read-only: never
      // regress its status or rewrite its links from stale form state, and
      // surface clear feedback when a save is attempted anyway.
      const editGuard = getBillingNoteEditState(existingDocument?.status);
      if (!editGuard.canSave) {
        const message = editGuard.saveBlockedMessage ?? BILLING_NOTE_DRAFT_ONLY_MESSAGE;
        toast.error(message);
        setStepError(null);
        setErrors((prev) => ({ ...prev, general: message }));
        return null;
      }
      if (!validate()) {
        const failingStep: BillingNoteWizardStep = !validateBillingNoteWizardStep(
          1,
          wizardValidation,
        ).ok
          ? 1
          : !validateBillingNoteWizardStep(2, wizardValidation).ok
            ? 2
            : 3;
        const stepResult = validateBillingNoteWizardStep(failingStep, wizardValidation);
        if (!stepResult.ok) {
          applyStepIssue(stepResult.code, stepResult.error);
          setStepError(stepResult.error);
        } else {
          setStepError("กรุณาตรวจสอบข้อมูลก่อนบันทึก");
        }
        if (failingStep !== step) setStep(failingStep);
        focusFormAlert("billing-step-error");
        return null;
      }

      const selectedInvoicesNow = invoiceOptions.filter((invoice) =>
        selectedInvoiceIds.has(invoice.id),
      );
      if (!selectedInvoicesNow.length) return null;
      const selectedIds = selectedInvoicesNow.map((invoice) => invoice.id);
      const selection = diffBillingNoteSelection(savedInvoiceIds, selectedIds);

      // Deal resolution mirrors the server rule: explicit dealId (entry deal
      // or the existing note's deal) → all selected invoices' single shared
      // deal → a new deal created by the RPC for this billing run. Invoices are
      // never re-parented; only deal-less ones may adopt the note's deal.
      const explicitDealId = dealId || existingDocument?.deal_id || currentDeal?.id || null;
      const dealResolution = resolveBillingNoteDealId({
        explicitDealId,
        invoiceDealIds: selectedInvoicesNow.map((invoice) => invoice.deal_id),
      });
      const requestedDealId = dealResolution.dealId;

      let docNumber = docNumberOverride.trim() || existingDocument?.doc_number || null;
      const documentPayload: Record<string, unknown> = {
        customer_id: selectedCustomerId,
        deal_id: requestedDealId,
        doc_number: docNumber,
        issue_date: issueDate,
        due_date: dueDate,
        vat_registered: selectedInvoicesNow.some((invoice) => invoice.vat_registered),
        vat_rate: clientProfile?.vat_rate ?? 7,
        wht_rate: parseFloat(whtRate),
        subtotal: totals.subtotal,
        vat_amount: totals.vatAmount,
        total_amount: totals.totalAmount,
        wht_amount: totals.whtAmount,
        net_payable: totals.netPayable,
        note: note || null,
        customer_po_number: customerPo.trim() || null,
        task_name: taskName.trim() || null,
      };

      try {
        if (docNumberOverride.trim()) {
          await assertDocNumberAvailable(userId, docNumberOverride.trim(), currentDocumentId);
          docNumber = docNumberOverride.trim();
          documentPayload.doc_number = docNumber;
        }

        if (options?.assignDocNumber && !docNumber) {
          docNumber = await resolveDocNumber(userId, "billing_note", issueDate);
          documentPayload.doc_number = docNumber;
        }

        // One transactional RPC writes the note, its links and the invoice
        // status/adoption updates atomically: create for a new note, update
        // for an existing draft (link add/remove included).
        const rpcName = currentDocumentId
          ? "update_billing_note_with_links"
          : "create_billing_note_with_links";
        const rpcDocument = currentDocumentId
          ? { ...documentPayload, id: currentDocumentId }
          : // Preserve the draft "no number yet" state: the form assigns a
            // number on preview or on an explicit override, not on plain save.
            { ...documentPayload, auto_doc_number: false };
        const { data: rpcData, error: rpcError } = await supabase.rpc(rpcName, {
          p_user_id: userId,
          p_document: rpcDocument,
          p_invoice_ids: selectedIds,
        });
        if (rpcError) throw rpcError;

        const rpcRecord = (Array.isArray(rpcData) ? rpcData[0] : rpcData) as
          { deal_id?: string | null; document_id?: string | null } | null | undefined;
        if (!rpcRecord?.document_id) throw new Error("ไม่สามารถบันทึกใบวางบิลได้");
        const savedId = rpcRecord.document_id;
        const savedDealId =
          rpcRecord.deal_id || requestedDealId || existingDocument?.deal_id || null;

        const { data: savedDocRow } = await supabase
          .from("documents")
          .select("*")
          .eq("id", savedId)
          .single();
        const savedDoc = {
          ...(existingDocument ?? {}),
          ...documentPayload,
          ...((savedDocRow as Record<string, unknown> | null) ?? {}),
          id: savedId,
          user_id: userId,
          customer_id: selectedCustomerId,
          deal_id: savedDealId,
          doc_type: "billing_note",
          status: "draft",
          doc_number: docNumber,
        } as unknown as Document;

        // Reflect the same invoice transitions locally (the RPC already
        // committed them). Existing deals are never overwritten.
        const invoicePlan = planBillingNoteInvoiceChanges({
          invoices: invoiceOptions.map((invoice) => ({
            id: invoice.id,
            status: invoice.status,
            deal_id: invoice.deal_id,
          })),
          selection,
          targetDealId: savedDealId,
        });
        const planById = new Map(invoicePlan.map((change) => [change.id, change]));
        setInvoiceOptions((prev) =>
          prev.map((invoice) => {
            const change = planById.get(invoice.id);
            if (!change) return invoice;
            return {
              ...invoice,
              status: change.nextStatus ?? invoice.status,
              deal_id: change.nextDealId ?? invoice.deal_id,
            };
          }),
        );

        setExistingDocument(savedDoc);
        setCurrentDocumentId(savedDoc.id);
        setSavedInvoiceIds(new Set(selectedIds));
        setErrors({});
        setIsDirty(false);
        // Finalized billing notes are download-likely — pre-warm the cache.
        // Drafts stay lazy (they churn and are rarely downloaded).
        if (savedDoc.status !== "draft") warmPdfAfterFinalize(savedDoc.id);

        if (options?.showToast) {
          toast.success(options.navigateToDetail ? "บันทึกใบวางบิลแล้ว" : "บันทึกร่างแล้ว");
        }

        if (options?.navigateToDetail) {
          const targetDealId = savedDoc.deal_id || savedDealId;
          if (targetDealId) navigate(`/deals/${targetDealId}`);
          else navigate(`/documents/${savedDoc.id}`);
        }

        return savedDoc;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "บันทึกใบวางบิลไม่สำเร็จ";
        toast.error(message);
        setErrors((prev) => ({ ...prev, general: message }));
        return null;
      }
    },
    [
      applyStepIssue,
      clientProfile?.vat_rate,
      currentDeal?.id,
      currentDocumentId,
      customerPo,
      dealId,
      docNumberOverride,
      dueDate,
      existingDocument,
      invoiceOptions,
      issueDate,
      navigate,
      note,
      savedInvoiceIds,
      selectedCustomerId,
      selectedInvoiceIds,
      step,
      taskName,
      toast,
      totals.netPayable,
      totals.subtotal,
      totals.totalAmount,
      totals.vatAmount,
      totals.whtAmount,
      userId,
      validate,
      whtRate,
      wizardValidation,
    ],
  );

  const handleSaveDraft = async () => {
    setSaving("draft");
    await persistBillingNote({ showToast: true });
    setSaving(null);
  };

  const handleSaveAndPreview = async () => {
    setSaving("preview");
    await persistBillingNote({
      assignDocNumber: true,
      showToast: true,
      navigateToDetail: true,
    });
    setSaving(null);
  };

  const handleDeleteDraft = async () => {
    if (!currentDocumentId) return;
    setDeleting(true);
    try {
      await deleteDraftDocument({ id: currentDocumentId, doc_type: "billing_note" });
      toast.success("ลบร่างใบวางบิลแล้ว");
      if (dealId) navigate(`/deals/${dealId}`);
      else navigate("/documents");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "ลบร่างไม่สำเร็จ");
    } finally {
      setDeleting(false);
      setDeleteModalOpen(false);
    }
  };

  const toggleInvoice = (invoiceId: string) => {
    if (readOnly) return;
    const invoice = invoiceOptions.find((option) => option.id === invoiceId);
    if (!invoice || invoice.isLockedByOtherBillingNote || invoice.isVoidedLinked) return;
    setIsDirty(true);
    setStepError(null);
    setSelectedInvoiceIds((prev) => {
      const next = new Set(prev);
      if (next.has(invoiceId)) next.delete(invoiceId);
      else next.add(invoiceId);
      return next;
    });
    setErrors((prev) => ({ ...prev, invoices: "", general: "" }));
  };

  // Select-all skips locked/voided rows (same guard as toggleInvoice).
  const selectableInvoiceIds = useMemo(
    () =>
      invoiceOptions
        .filter((invoice) => !invoice.isLockedByOtherBillingNote && !invoice.isVoidedLinked)
        .map((invoice) => invoice.id),
    [invoiceOptions],
  );
  const allSelectableSelected =
    selectableInvoiceIds.length > 0 &&
    selectableInvoiceIds.every((id) => selectedInvoiceIds.has(id));
  const toggleAllInvoices = () => {
    if (readOnly || selectableInvoiceIds.length === 0) return;
    setIsDirty(true);
    setStepError(null);
    setSelectedInvoiceIds(allSelectableSelected ? new Set() : new Set(selectableInvoiceIds));
    setErrors((prev) => ({ ...prev, invoices: "", general: "" }));
  };

  const topAction =
    currentDocumentId && isDraft ? (
      <button
        type="button"
        aria-label="ลบร่าง"
        onClick={() => setDeleteModalOpen(true)}
        className="inline-flex items-center gap-1 rounded-control px-2 py-1 text-label text-ink-500 hover:bg-ink-50 hover:text-ink-700"
      >
        <MoreHorizontal className="h-4 w-4" />
        <span className="hidden sm:inline">ลบร่าง</span>
      </button>
    ) : undefined;

  if (loading || customersLoading) {
    return (
      <AppShell title="ใบวางบิล" showBack onBack={requestBack} action={topAction}>
        <div className="space-y-4">
          {[0, 1, 2, 3].map((index) => (
            <Card key={index}>
              <div className="space-y-3">
                {staticSkeletonLine("h-4 w-24")}
                {staticSkeletonLine("h-10 w-full")}
                {staticSkeletonLine("h-3 w-32")}
              </div>
            </Card>
          ))}
        </div>
      </AppShell>
    );
  }

  const step1Done = validateBillingNoteWizardStep(1, wizardValidation).ok;
  const step2Done = validateBillingNoteWizardStep(2, wizardValidation).ok;
  const step1Summary = billingNoteStep1Summary({
    customerName: selectedCustomer?.name,
    issueDateLabel: issueDate ? docDate.date(issueDate) : "ยังไม่ระบุวันที่",
  });
  const step2Summary = billingNoteInvoicesSummary(selectedInvoices.length);
  const step3Summary = billingNoteSummaryStepSummary(
    selectedInvoices.length,
    totals.netPayable.toLocaleString("th-TH", { minimumFractionDigits: 2 }),
  );
  const bannerMessage = stepError || errors.general;

  return (
    <AppShell title="ใบวางบิล" showBack onBack={requestBack} action={topAction}>
      <div className="pb-4">
        <FormStepHeader
          title="ใบวางบิล"
          steps={BILLING_NOTE_WIZARD_STEPS}
          step={step}
          progressLabel="ขั้นตอนใบวางบิล"
          meta={
            <>
              <Badge status={existingDocument?.status || "draft"} />
              {currentDocumentId && (
                <EditableDocNumberInline
                  value={existingDocument?.doc_number || "-"}
                  disabled={readOnly}
                  onSave={async (newValue) => {
                    if (!currentDocumentId || !userId || readOnly) return;
                    await assertDocNumberAvailable(userId, newValue, currentDocumentId);
                    const { error } = await supabase
                      .from("documents")
                      .update({ doc_number: newValue })
                      .eq("id", currentDocumentId);
                    if (error) throw error;
                    setExistingDocument((prev) =>
                      prev ? { ...prev, doc_number: newValue } : prev,
                    );
                  }}
                />
              )}
              {!existingDocument?.doc_number && (
                <span className="text-label text-ink-500">ยังไม่มีเลขที่</span>
              )}
            </>
          }
        />

        <div className="mt-4 space-y-3">
          {bannerMessage && (
            <div
              id="billing-step-error"
              role="alert"
              tabIndex={-1}
              className="flex items-start gap-2 rounded-control border border-danger-border bg-danger-soft px-3 py-2 text-label font-medium leading-5 text-danger-text focus:outline-none focus-visible:ring-2 focus-visible:ring-danger-border"
            >
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <p>{bannerMessage}</p>
            </div>
          )}

          {showVoidedWarning && (
            <div className="rounded-card border border-warning-border bg-warning-soft p-4 text-body text-warning-text">
              <div className="flex items-start gap-2">
                <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <div className="font-medium">ใบแจ้งหนี้ที่เชื่อมอยู่ถูกยกเลิกแล้ว</div>
                  <div className="mt-1 text-label text-warning-text">
                    กรุณาตรวจสอบรายการที่เลือกก่อนส่งอีกครั้ง
                  </div>
                </div>
              </div>
            </div>
          )}

          {existingDocument?.status === "paid" && (
            <div className="rounded-card border border-success-border bg-success-soft p-4 text-body text-success-text">
              <div className="font-medium">ชำระแล้ว — เอกสารนี้ปิดแล้ว</div>
            </div>
          )}

          {existingDocument && !isDraft && existingDocument.status !== "paid" && (
            <div className="rounded-card border border-warning-border bg-warning-soft p-4 text-body text-warning-text">
              <div className="font-medium">{BILLING_NOTE_DRAFT_ONLY_MESSAGE}</div>
            </div>
          )}

          <FormAccordionStep
            step={1}
            id="billing-step-customer"
            title={billingNoteWizardStepName(1)}
            active={step === 1}
            done={visitedSteps.has(1) && step1Done}
            summary={step1Summary}
            onOpen={() => handleStepOpen(1)}
          >
            {customerLocked ? (
              selectedCustomer ? (
                <div className="rounded-card border border-card-border bg-page-bg p-3">
                  <div className="text-body font-medium text-ink-900">{selectedCustomer.name}</div>
                  {selectedCustomer.tax_id && (
                    <div className="mt-1 text-label text-ink-500">
                      เลขผู้เสียภาษี: {selectedCustomer.tax_id}
                    </div>
                  )}
                  {selectedCustomer.address && (
                    <div className="mt-1 text-label text-ink-500 whitespace-pre-wrap">
                      {selectedCustomer.address}
                    </div>
                  )}
                </div>
              ) : (
                <Spinner />
              )
            ) : selectedCustomer ? (
              <div className="flex items-start justify-between gap-3 rounded-card border border-card-border bg-paper-soft p-3">
                <div className="min-w-0">
                  <div className="text-body font-medium text-ink-900">{selectedCustomer.name}</div>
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
                {!readOnly && (
                  <Button variant="ghost" size="sm" onClick={() => setCustomerPickerOpen(true)}>
                    เปลี่ยน
                  </Button>
                )}
              </div>
            ) : (
              <Button
                variant="secondary"
                className="w-full justify-center"
                disabled={readOnly}
                onClick={() => setCustomerPickerOpen(true)}
              >
                เลือกลูกค้า
              </Button>
            )}
            {errors.customer && (
              <div className="mt-2 text-label text-danger-text">{errors.customer}</div>
            )}
            <CustomerPickerModal
              open={customerPickerOpen && !readOnly}
              customers={customers}
              selectedCustomerId={selectedCustomer?.id}
              taxSensitive
              onClose={() => setCustomerPickerOpen(false)}
              onSelect={handleSelectCustomer}
              onCreate={async (customer) => addCustomer(customer)}
            />
            <div className="sm:col-span-2 rounded-card border border-card-border bg-white p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-body font-medium text-ink-900">วันที่และเครดิต</span>
                  {issueDate && dueDate && dueDate >= issueDate ? (
                    <StatusPill label="พร้อม" tone="paid" />
                  ) : (
                    <StatusPill label="ยังไม่ครบ" tone="pending" />
                  )}
                </div>
                {issueDate && dueDate ? (
                  <span className="text-label text-ink-500">
                    เครดิต {Math.max(0, diffDays(issueDate, dueDate))} วัน
                  </span>
                ) : null}
              </div>

              <div className="mt-3 grid gap-3 md:grid-cols-3">
                <div>
                  <label
                    htmlFor="issueDate"
                    className="mb-1 block text-label font-medium text-ink-600"
                  >
                    วันที่ออกใบวางบิล <span className="text-danger">*</span>
                  </label>
                  <DateInput
                    id="issueDate"
                    value={issueDate}
                    onChange={(event) => {
                      setIsDirty(true);
                      setStepError(null);
                      const nextValue = event.target.value;
                      setIssueDate(nextValue);
                      const days = Number(creditDays);
                      const termDays =
                        Number.isFinite(days) && days >= 0
                          ? days
                          : resolveCreditTermDays(
                              selectedCustomer,
                              clientProfile?.credit_term_days,
                            );
                      setDueDate(addDaysString(nextValue, termDays));
                      setCreditDays(String(termDays));
                      setErrors((prev) => ({
                        ...prev,
                        dueDate: "",
                        issueDate: "",
                        general: "",
                      }));
                    }}
                    disabled={readOnly}
                    className={errors.issueDate ? "border-danger" : ""}
                  />
                  {errors.issueDate && (
                    <p className="mt-1 text-label text-danger-text">{errors.issueDate}</p>
                  )}
                </div>
                <div>
                  <label
                    htmlFor="dueDate"
                    className="mb-1 block text-label font-medium text-ink-600"
                  >
                    ครบกำหนดชำระ <span className="text-danger">*</span>
                  </label>
                  <DateInput
                    id="dueDate"
                    value={dueDate}
                    onChange={(event) => {
                      setIsDirty(true);
                      setStepError(null);
                      const nextValue = event.target.value;
                      setDueDate(nextValue);
                      setErrors((prev) => ({ ...prev, dueDate: "", general: "" }));
                      const diff = diffDays(issueDate, nextValue);
                      if (diff >= 0) setCreditDays(String(diff));
                    }}
                    disabled={readOnly}
                    className={errors.dueDate ? "border-danger" : ""}
                  />
                  {errors.dueDate && (
                    <p className="mt-1 text-label text-danger-text">{errors.dueDate}</p>
                  )}
                  {pastDueDate && (
                    <div className="mt-1 flex items-center gap-1 text-label text-warning-text">
                      <TriangleAlert className="h-3.5 w-3.5" />
                      <span>วันครบกำหนดผ่านมาแล้ว</span>
                    </div>
                  )}
                </div>
                <div>
                  <label
                    htmlFor="creditDays"
                    className="mb-1 block text-label font-medium text-ink-600"
                  >
                    เครดิต (วัน)
                  </label>
                  <Input
                    id="creditDays"
                    type="number"
                    min={0}
                    inputMode="numeric"
                    value={creditDays}
                    onChange={(event) => {
                      setIsDirty(true);
                      setStepError(null);
                      const value = event.target.value;
                      setCreditDays(value);
                      const days = Number(value);
                      if (value !== "" && Number.isFinite(days) && days >= 0) {
                        setDueDate(addDaysString(issueDate, days));
                        setErrors((prev) => ({ ...prev, dueDate: "", general: "" }));
                      }
                    }}
                    disabled={readOnly}
                  />
                </div>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-1">
                <span className="mr-1 text-label text-ink-500">เลือกเร็ว:</span>
                {CREDIT_PRESETS.map((days) => {
                  const active = Number(creditDays) === days;
                  return (
                    <button
                      key={days}
                      type="button"
                      aria-pressed={active}
                      disabled={readOnly}
                      onClick={() => {
                        setIsDirty(true);
                        setStepError(null);
                        setCreditDays(String(days));
                        setDueDate(addDaysString(issueDate, days));
                        setErrors((prev) => ({ ...prev, dueDate: "", general: "" }));
                      }}
                      className={`min-h-11 rounded-full border px-2.5 py-0.5 text-label font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 disabled:cursor-not-allowed disabled:opacity-50 md:min-h-9 ${
                        active
                          ? "border-primary bg-primary text-white"
                          : "border-line bg-white text-ink-600 hover:border-primary/40 hover:bg-primary-soft/40"
                      }`}
                    >
                      {days === 0 ? "เงินสด" : `${days} วัน`}
                    </button>
                  );
                })}
              </div>

              <p className="mt-2 text-label leading-4 text-ink-400">
                เปลี่ยนวันออกหรือเครดิต ระบบจะเลื่อนวันครบกำหนดให้ · แก้ครบกำหนดเองได้
                ระบบจะคำนวณเครดิตกลับให้
              </p>
            </div>
          </FormAccordionStep>

          <FormAccordionStep
            step={2}
            id="billing-step-invoices"
            title={billingNoteWizardStepName(2)}
            active={step === 2}
            done={visitedSteps.has(2) && step2Done}
            summary={step2Summary}
            onOpen={() => handleStepOpen(2)}
          >
            {selectableInvoiceIds.length > 0 && !readOnly ? (
              <div className="mb-3 flex justify-end">
                <Button variant="secondary" size="sm" onClick={toggleAllInvoices}>
                  {allSelectableSelected ? "ล้างที่เลือก" : "เลือกทั้งหมด"}
                </Button>
              </div>
            ) : null}
            {!selectedCustomerId ? (
              <div className="rounded-card border border-dashed border-card-border bg-page-bg px-4 py-6 text-center text-body text-ink-500">
                เลือกลูกค้าก่อนเพื่อดูใบแจ้งหนี้
              </div>
            ) : loadingInvoices ? (
              <div className="space-y-2">
                {[0, 1, 2].map((index) => (
                  <div
                    key={index}
                    className="flex items-center gap-3 rounded-card border border-card-border px-3 py-3"
                  >
                    {staticSkeletonLine("h-5 w-5 rounded")}
                    <div className="flex-1 space-y-2">
                      {staticSkeletonLine("h-4 w-28")}
                      {staticSkeletonLine("h-3 w-48")}
                    </div>
                    {staticSkeletonLine("h-4 w-16")}
                  </div>
                ))}
              </div>
            ) : invoiceOptions.length === 0 ? (
              <EmptyState
                title="ไม่มีใบแจ้งหนี้ที่รอชำระ"
                description="ลูกค้ารายนี้ไม่มีใบแจ้งหนี้ค้างชำระ"
                action={
                  dealId ? (
                    <button
                      className="text-body font-medium text-primary"
                      onClick={() => createDocument("invoice", { dealId })}
                    >
                      สร้างใบแจ้งหนี้ใหม่ →
                    </button>
                  ) : undefined
                }
              />
            ) : (
              <div className="space-y-3">
                {dealId && availableCurrentDealInvoices.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-label text-ink-400">จากงานขายนี้</div>
                    {availableCurrentDealInvoices.map((invoice) => (
                      <InvoiceRow
                        key={invoice.id}
                        invoice={invoice}
                        checked={selectedInvoiceIds.has(invoice.id)}
                        disabled={Boolean(readOnly || invoice.isVoidedLinked)}
                        onToggle={() => toggleInvoice(invoice.id)}
                      />
                    ))}
                  </div>
                )}

                {otherDealInvoices.length > 0 && (
                  <div className="rounded-card border border-card-border">
                    <button
                      className="flex w-full items-center justify-between px-3 py-3 text-left text-body font-medium text-primary"
                      onClick={() => setOtherDealsExpanded((prev) => !prev)}
                      type="button"
                    >
                      <span>เพิ่มใบแจ้งหนี้จากงานขายอื่น ({otherDealInvoices.length} รายการ)</span>
                      <ChevronDown
                        className={`h-4 w-4 transition-transform ${otherDealsExpanded ? "rotate-180" : ""}`}
                      />
                    </button>
                    {otherDealsExpanded && (
                      <div className="border-t border-card-border px-3 py-3">
                        <div className="space-y-3">
                          {otherDealInvoiceGroups.map((group) => (
                            <div key={group.dealId} className="space-y-1">
                              <div className="text-label text-ink-400">งานขาย: {group.label}</div>
                              {group.invoices.map((invoice) => (
                                <InvoiceRow
                                  key={invoice.id}
                                  invoice={invoice}
                                  checked={selectedInvoiceIds.has(invoice.id)}
                                  disabled={Boolean(readOnly || invoice.isVoidedLinked)}
                                  onToggle={() => toggleInvoice(invoice.id)}
                                />
                              ))}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
            {errors.invoices && (
              <div className="mt-2 text-label text-danger-text">{errors.invoices}</div>
            )}
          </FormAccordionStep>

          <FormAccordionStep
            step={3}
            id="billing-step-summary"
            title={billingNoteWizardStepName(3)}
            active={step === 3}
            done={visitedSteps.has(3) && step1Done && step2Done}
            summary={step3Summary}
            onOpen={() => handleStepOpen(3)}
          >
            {selectedInvoices.length === 0 ? (
              <div className="text-body text-ink-500">ยังไม่ได้เลือกใบแจ้งหนี้</div>
            ) : (
              <div className="space-y-3">
                <div className="space-y-2">
                  {selectedInvoices.map((invoice) => (
                    <div key={invoice.id} className="border-b border-draft-bg pb-2 last:border-0">
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <div className="text-body font-medium text-ink-900">
                            {invoice.doc_number}
                          </div>
                          <div className="text-label text-ink-500">
                            {docDate.date(invoice.issue_date)}
                          </div>
                        </div>
                        <div className="text-right text-label text-ink-700">
                          <div>
                            ฿{" "}
                            {invoice.subtotal.toLocaleString(undefined, {
                              minimumFractionDigits: 2,
                            })}
                          </div>
                          <div>
                            VAT ฿{" "}
                            {invoice.vat_amount.toLocaleString(undefined, {
                              minimumFractionDigits: 2,
                            })}
                          </div>
                          <div>
                            รวม ฿{" "}
                            {invoice.total_amount.toLocaleString(undefined, {
                              minimumFractionDigits: 2,
                            })}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="border-t border-card-border pt-3 text-body">
                  <div className="flex justify-between py-1">
                    <span className="text-ink-500">ราคารวมทั้งหมด</span>
                    <span>
                      ฿{" "}
                      {totals.subtotal.toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                      })}
                    </span>
                  </div>
                  <div className="flex justify-between py-1">
                    <span className="text-ink-500">VAT รวม</span>
                    <span>
                      ฿{" "}
                      {totals.vatAmount.toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                      })}
                    </span>
                  </div>
                  <div className="my-2 h-px bg-card-border" />
                  <div className="flex justify-between py-1 font-medium">
                    <span>รวมทั้งสิ้น</span>
                    <span>
                      ฿{" "}
                      {totals.totalAmount.toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                      })}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 text-danger-text">
                    <span>หัก ณ ที่จ่าย {whtRate}%</span>
                    <span>
                      -฿{" "}
                      {totals.whtAmount.toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                      })}
                    </span>
                  </div>
                  <div className="my-2 h-px bg-card-border" />
                  <div className="flex justify-between py-1 text-title font-semibold text-ink-900">
                    <span>ยอดที่ต้องชำระ</span>
                    <span>
                      ฿{" "}
                      {totals.netPayable.toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                      })}
                    </span>
                  </div>
                </div>
              </div>
            )}

            <Select
              id="whtRate"
              label="ภาษีหัก ณ ที่จ่าย"
              value={whtRate}
              onChange={(event) => {
                setIsDirty(true);
                setStepError(null);
                setErrors((prev) => ({ ...prev, general: "" }));
                setWhtRate(event.target.value as WhtRate);
              }}
              disabled={readOnly}
            >
              {WHT_RATE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
            <div className="mt-2 text-label text-ink-500">คำนวณจากราคาก่อน VAT</div>

            <label
              htmlFor="billingNoteNote"
              className="block text-label font-medium text-ink-600 mb-1"
            >
              บันทึก
            </label>
            <textarea
              id="billingNoteNote"
              value={note}
              onChange={(event) => {
                setIsDirty(true);
                setStepError(null);
                setErrors((prev) => ({ ...prev, general: "" }));
                setNote(event.target.value);
              }}
              rows={3}
              placeholder="เช่น กรุณาโอนเงินภายในวันที่กำหนด ขอบคุณครับ/ค่ะ"
              disabled={readOnly}
              className="w-full rounded-card border border-card-border bg-white px-3 py-2 text-body placeholder:text-ink-400 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            />

            <EditableDocNumber
              value={docNumberOverride}
              onChange={(value) => {
                if (readOnly) return;
                setIsDirty(true);
                setStepError(null);
                setErrors((prev) => ({ ...prev, general: "" }));
                setDocNumberOverride(value);
              }}
              placeholder="เลขที่ใบวางบิล (เว้นว่าง = สร้างอัตโนมัติ)"
              autoGenerate={async () =>
                userId ? await resolveDocNumber(userId, "billing_note", issueDate) : ""
              }
              disabled={readOnly}
              className="mt-3"
            />
          </FormAccordionStep>
        </div>

        {isDraft && !readOnly ? (
          <FormWizardFooter
            step={step}
            totalSteps={BILLING_NOTE_WIZARD_TOTAL_STEPS}
            onBack={handleWizardBack}
            onNext={handleWizardNext}
            nextDisabled={loadingInvoices}
            saving={saving !== null}
            context={`${selectedCustomer?.name || ""} · ${selectedInvoiceIds.size} ใบแจ้งหนี้`}
            totalLabel="ยอดโอนสุทธิ"
            total={totals.netPayable}
            finalSecondary={{
              label: "บันทึกร่าง",
              onClick: handleSaveDraft,
              loading: saving === "draft",
            }}
            finalPrimary={{
              label: "บันทึกและดูรายละเอียด",
              onClick: handleSaveAndPreview,
              loading: saving === "preview",
            }}
          />
        ) : null}
      </div>

      <Modal
        open={leaveConfirmOpen}
        onClose={() => setLeaveConfirmOpen(false)}
        title="ยังไม่ได้บันทึก"
      >
        <div className="space-y-4">
          <p className="text-body text-ink-600">
            คุณมีการแก้ไขที่ยังไม่ได้บันทึก ต้องการออกจากหน้านี้โดยไม่บันทึกใช่หรือไม่?
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setLeaveConfirmOpen(false)}>
              แก้ไขต่อ
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setIsDirty(false);
                setLeaveConfirmOpen(false);
                navigate(-1);
              }}
            >
              ออกโดยไม่บันทึก
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        open={deleteModalOpen}
        onClose={() => setDeleteModalOpen(false)}
        title="ลบร่างใบวางบิล"
      >
        <div className="space-y-4">
          <p className="text-body text-ink-600">
            คุณแน่ใจว่าต้องการลบร่างใบวางบิลนี้? ระบบจะคืนสถานะใบแจ้งหนี้ที่เลือกกลับเป็นส่งแล้ว
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDeleteModalOpen(false)}>
              ยกเลิก
            </Button>
            <Button variant="danger" onClick={handleDeleteDraft} loading={deleting}>
              ลบร่าง
            </Button>
          </div>
        </div>
      </Modal>
    </AppShell>
  );
}

function InvoiceRow({
  invoice,
  checked,
  disabled,
  onToggle,
}: {
  invoice: InvoiceOption;
  checked: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  const docDate = useDocDate();
  return (
    <label
      className={`flex cursor-pointer items-start gap-3 border-b border-card-border px-0 py-3 last:border-0 ${checked ? "bg-primary-soft/60" : "bg-white"} ${disabled ? "cursor-not-allowed opacity-70" : ""}`}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        disabled={disabled}
        className="mt-0.5 h-5 w-5 rounded border-card-border text-primary"
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-3">
          <div
            className={`text-body font-semibold text-ink-900 ${invoice.isVoidedLinked ? "line-through" : ""}`}
          >
            {invoice.doc_number}
          </div>
          <div className="text-body font-semibold text-ink-900">
            ฿{" "}
            {invoice.net_payable.toLocaleString(undefined, {
              minimumFractionDigits: 2,
            })}
          </div>
        </div>
        <div className="mt-1 text-label text-ink-500">
          {docDate.date(invoice.issue_date)} • {invoice.itemSummary}
        </div>
        {invoice.isVoidedLinked && (
          <div className="mt-2 inline-flex rounded-full bg-danger-soft px-2 py-0.5 text-label font-medium text-danger-text">
            ยกเลิกแล้ว
          </div>
        )}
      </div>
    </label>
  );
}
