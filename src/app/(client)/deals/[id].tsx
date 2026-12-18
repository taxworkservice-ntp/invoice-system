import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useParams, useNavigate } from "react-router-dom";
import {
  ChevronDown,
  ChevronUp,
  Copy,
  CheckCircle2,
  FileStack,
  FileText,
  PackageCheck,
  ExternalLink,
  Clock,
  Printer,
  ReceiptText,
  Truck,
  Wallet,
} from "lucide-react";
import { NextStepPanel, type NextStepOption } from "../../../components/deal/NextStepPanel";
import { DealLifecycle } from "../../../components/deal/DealLifecycle";
import {
  fetchSourceDealsForInvoices,
  fetchWorkspaceBillingRefs,
  invoicePaymentLabel,
  type BillingRef,
} from "../../../lib/billingRefs";
import { useWorkspaceRole } from "../../../hooks/useAuth";
import { useDevMode } from "../../../hooks/useDevMode";
import { useToast } from "../../../hooks/useToast";
import { useCreateDocument } from "../../../hooks/useCreateDocument";
import { AppShell } from "../../../components/layout/AppShell";
import { Button } from "../../../components/ui/Button";
import { Card } from "../../../components/ui/Card";
import { Input } from "../../../components/ui/Input";
import { Modal } from "../../../components/ui/Modal";
import { EmptyState } from "../../../components/ui/EmptyState";
import { supabase } from "../../../lib/supabase";
import { warmPdfAfterFinalize } from "../../../lib/pdfWarm";
import {
  getCachedDealDetail,
  setCachedDealDetail,
  invalidateDealDetail,
} from "../../../lib/dealDetailCache";
import { copyDocumentAsDraft } from "../../../lib/documentCopy";
import { getDocNumberErrorMessage, resolveDocNumber } from "../../../lib/docNumber";
import { businessTodayString } from "../../../lib/devDate";
import { useDocDate } from "../../../components/YearEraProvider";
import { formatCurrency } from "../../../lib/format";
import {
  computeDealCompletionStats,
  computeDealFinancialSummary,
  getFinancialSummaryBadge,
} from "../../../lib/dealFinancials";
import { FinancialSummaryCard } from "../../../components/deal/FinancialSummaryCard";
import { DealSummarySheet } from "../../../components/deal/DealSummarySheet";
import { confirmDraftReceipt } from "../../../lib/receiptConfirm";
import { PaymentModal } from "../../../components/payments/PaymentModal";
import { sendDocumentWithSideEffects } from "../../../lib/documentSend";
import { voidDocumentWithSideEffects } from "../../../lib/documentVoid";
import { revertDeal } from "../../../lib/documentRevert";
import { DealNotes } from "../../../components/deals/DealNotes";
import { CustomerPickerModal } from "../../../components/customers/CustomerPickerModal";
import { findCustomerLockingDocs } from "../../../lib/dealStages";
import { DOC_TYPE_LABELS, PAYMENT_METHOD_LABELS, STATUS_LABELS } from "../../../constants";
import { documentTypeLabel } from "../../../lib/docLabels";
import { canSendDocumentType, getWorkspacePermissions } from "../../../lib/permissions";
import { isRefSummaryLine } from "../../../lib/refSummary";
import { pickAmountDocument } from "../../../lib/dealStatus";
import { DEAL_PHASE_ORDER, type DealPhase } from "../../../lib/dealWorkflow";
import {
  buildDealNextStepPlan,
  getSecondaryActionCopy,
  isDocWorkflowResolved,
  type DealNextStepCapabilities,
  type PlannedDealAction,
} from "../../../lib/dealNextStep";
import { getDocumentAmount } from "../../../lib/documentAmount";
import { DealHeader } from "../../../components/deal/DealHeader";
import { DealConceptStrip } from "../../../components/deal/DealConceptStrip";
import { DealDocumentHistory } from "../../../components/deal/DealDocumentHistory";
import { DealManagementCard } from "../../../components/deal/DealManagementCard";
import {
  canUnlinkBillingNoteInvoices,
  canUnlinkInvoiceDeliveryNotes,
  getUnlinkErrorMessage,
  hasActiveBillingLinks,
} from "../../../lib/dealUnlink";
import { TabList } from "../../../components/ui/TabList";
import type { BorrowedDoc, DocWithMeta } from "../../../components/deal/types";
import type {
  Document,
  DocumentLineItem,
  BillingNoteInvoice,
  Deal,
  DealActivity,
  Customer,
  ClientProfile,
  DocumentStatus,
  DocumentType,
} from "../../../types";

interface UnlinkSafetyState {
  hasActiveDnLinks: boolean;
  /** Active billing-note links on a note, or on an invoice holding it. */
  hasActiveBillingLinks: boolean;
  hasActiveReceipt: boolean;
  linkedInvoiceStatuses: string[];
}

const EMPTY_UNLINK_SAFETY: UnlinkSafetyState = {
  hasActiveDnLinks: false,
  hasActiveBillingLinks: false,
  hasActiveReceipt: false,
  linkedInvoiceStatuses: [],
};

/** What each next-step action does — shown on its own choice card. */
const ACTION_DESCRIPTIONS: Record<string, string> = {
  send_draft: "ล็อกเอกสารหลังส่ง — แก้ไขภายหลังต้องยกเลิกและออกใหม่",
  confirm_receipt: "ยืนยันว่าได้รับเงินแล้ว ระบบจะออกใบเสร็จให้",
  convert: "สร้างใบแจ้งหนี้จากรายการเดิม และให้ตรวจสอบก่อนบันทึก",
  delivery_from_quote: "บันทึกว่าส่งสินค้าแล้ว — ออกใบแจ้งหนี้ภายหลังได้",
  invoice_from_dns: "นำรายการจากใบส่งของมาออกใบแจ้งหนี้ และให้ตรวจสอบก่อนบันทึก",
  billing: "รวมใบแจ้งหนี้ค้างชำระเป็นใบวางบิลใบเดียว แล้วบันทึกรับเงินทีหลัง",
  collect: "รับเงินตรงตามใบแจ้งหนี้ทีละใบ โดยไม่ผ่านใบวางบิล",
};

/** The tag on the workflow's next step. */
const NEXT_STEP_TAG = "ขั้นตอนถัดไป";

type PageNextStepDoc = Document & {
  line_items: DocumentLineItem[];
  billing_invoice_ids: string[];
};

type MainAction =
  | { type: "done"; label: string }
  | PlannedDealAction<PageNextStepDoc>
  | null;

function getDocStage(
  doc: Document,
  documents?: PageNextStepDoc[],
): "quote" | "invoice" | "collect" | "done" {
  if (isDocWorkflowResolved(doc, documents)) return "done";
  if (doc.doc_type === "quotation") return "quote";
  if (doc.doc_type === "billing_note" || doc.status === "partially_paid") return "collect";
  if (doc.doc_type === "invoice") return "invoice";
  if (doc.doc_type === "delivery_note") return "invoice";
  if (
    doc.doc_type === "receipt" ||
    doc.doc_type === "credit_note" ||
    doc.doc_type === "debit_note"
  ) {
    return "collect";
  }
  return "invoice";
}

// A row is a print-structure group title (DN/QT summary header) rather than a
// real sellable item — previews must show real goods/services only.
function isGroupTitleLine(item: DocumentLineItem) {
  return isRefSummaryLine(item) || !!(item.source_document_id && !item.source_line_item_id);
}

function buildItemSummary(lineItems: DocumentLineItem[]) {
  const realItems = lineItems.filter((item) => !isGroupTitleLine(item));
  if (realItems.length === 0) return "";
  const summary = realItems
    .slice(0, 2)
    .map((item) => `${item.item_name} × ${item.quantity}`)
    .join(", ");
  return realItems.length > 2 ? `${summary} และอีก ${realItems.length - 2} รายการ` : summary;
}

function round3(value: number) {
  return Math.round(value * 1000) / 1000;
}

function formatQty(value: number) {
  return round3(value).toLocaleString("th-TH", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 3,
  });
}

// Payload of the get_deal_detail RPC (sql/20260911_get_deal_detail.sql) —
// one round-trip replacing ~10 sequential REST queries.
interface DealDetailRpcPayload {
  deal: Deal | null;
  customer: Customer | null;
  client: ClientProfile | null;
  documents: Document[];
  line_items: DocumentLineItem[];
  billing_invoices: BillingNoteInvoice[];
  activities: DealActivity[];
  borrowed_documents: Document[];
  borrowed_line_items: DocumentLineItem[];
  borrowed_deal_numbers: Record<string, string | null>;
}

// Shared derivation used by both the RPC path and the legacy multi-query
// path: raw rows → timeline cards with resolved quotation stages.
function assembleDocsWithMeta(
  docs: Document[],
  lineItems: DocumentLineItem[],
  billingLinks: BillingNoteInvoice[],
): DocWithMeta[] {
  const lineItemsByDoc = new Map<string, DocumentLineItem[]>();
  for (const item of lineItems) {
    const current = lineItemsByDoc.get(item.document_id) || [];
    current.push(item);
    lineItemsByDoc.set(item.document_id, current);
  }
  const billingByDoc = new Map<string, BillingNoteInvoice[]>();
  for (const item of billingLinks) {
    const current = billingByDoc.get(item.billing_note_id) || [];
    current.push(item);
    billingByDoc.set(item.billing_note_id, current);
  }
  const enrichedDocs: PageNextStepDoc[] = docs.map((doc) => ({
    ...doc,
    line_items: lineItemsByDoc.get(doc.id) || [],
    billing_invoice_ids: (billingByDoc.get(doc.id) || []).map((link) => link.invoice_id),
  }));
  const stageById = new Map(
    enrichedDocs.map((doc) => [doc.id, getDocStage(doc, enrichedDocs)]),
  );
  return docs.map((doc) => ({
    document: doc,
    stage: stageById.get(doc.id) || getDocStage(doc),
    line_items: lineItemsByDoc.get(doc.id) || [],
    billing_invoices: billingByDoc.get(doc.id) || [],
  }));
}

function assembleBorrowedDocs(payload: DealDetailRpcPayload): BorrowedDoc[] {
  const linesByDoc = new Map<string, DocumentLineItem[]>();
  for (const line of payload.borrowed_line_items || []) {
    const list = linesByDoc.get(line.document_id) || [];
    list.push(line);
    linesByDoc.set(line.document_id, list);
  }
  const numbers = payload.borrowed_deal_numbers || {};
  return ((payload.borrowed_documents || []) as Document[])
    .map((doc) => ({
      document: doc,
      stage: getDocStage(doc),
      line_items: linesByDoc.get(doc.id) || [],
      billing_invoices: [],
      sourceDealId: doc.deal_id as string,
      sourceDealNumber: numbers[doc.deal_id as string] ?? null,
    }))
    .sort((a, b) => (a.document.created_at || "").localeCompare(b.document.created_at || ""));
}

export default function DealDetailPage() {
  const { id: dealId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const docDate = useDocDate();
  const activityDateTime = (iso: string) => {
    const parts = docDate.dateTimeParts(iso);
    return `${parts.date} ${parts.time}`;
  };
  const createDocument = useCreateDocument();
  const { profile, loading: authLoading, workspaceRole, workspacePermissions } = useWorkspaceRole();
  const { isDevMode } = useDevMode();
  const permissions = getWorkspacePermissions(workspaceRole, workspacePermissions);
  const userId = profile?.id;
  const [userEmail, setUserEmail] = useState("");
  // NOTE: bank accounts are loaded lazily inside PaymentModal, and the
  // customer list is fetched only when the change-customer picker opens —
  // neither blocks (nor rides along with) the initial deal load.

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      setUserEmail(data?.user?.email || "");
    });
  }, []);

  const [deal, setDeal] = useState<Deal | null>(null);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [clientProfile, setClientProfile] = useState<ClientProfile | null>(null);
  const businessToday = businessTodayString(clientProfile);
  const devIssueDate =
    clientProfile?.dev_mode_enabled && clientProfile.dev_effective_date ? businessToday : undefined;
  const todayString = () => businessToday;
  const [docsWithMeta, setDocsWithMeta] = useState<DocWithMeta[]>([]);
  const [borrowedDocs, setBorrowedDocs] = useState<BorrowedDoc[]>([]);
  const [activities, setActivities] = useState<DealActivity[]>([]);
  const [showAllActivities, setShowAllActivities] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [voidModalOpen, setVoidModalOpen] = useState(false);
  const [voidDocument, setVoidDocument] = useState<Document | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [voidAndRecreate, setVoidAndRecreate] = useState(true);
  const [voiding, setVoiding] = useState(false);

  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [payDocument, setPayDocument] = useState<Document | null>(null);
  const [confirmingReceiptDoc, setConfirmingReceiptDoc] = useState<Document | null>(null);
  const [editingDraftReceipt, setEditingDraftReceipt] = useState<Document | null>(null);
  const [paying, setPaying] = useState(false);

  const [cloneChooserOpen, setCloneChooserOpen] = useState(false);
  const [copyingDeal, setCopyingDeal] = useState(false);
  const [revertConfirmOpen, setRevertConfirmOpen] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<"main" | "activity">("main");
  const [sendConfirmDoc, setSendConfirmDoc] = useState<Document | null>(null);
  const [reverting, setReverting] = useState(false);
  const [docNumberOverride, setDocNumberOverride] = useState("");
  const [unlinkSafety, setUnlinkSafety] = useState<UnlinkSafetyState>(EMPTY_UNLINK_SAFETY);
  const [unlinkDnConfirm, setUnlinkDnConfirm] = useState<{
    invoiceNo: string;
    dns: { id: string; no: string }[];
  } | null>(null);
  const [unlinkingDn, setUnlinkingDn] = useState(false);
  const [unlinkingInvoices, setUnlinkingInvoices] = useState(false);

  // Customer picker list is fetched lazily on first open (not on page
  // load) — a full customers-table fetch used to ride along with every
  // deal open. Cached for subsequent opens within this page visit.
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false);
  const [pickerCustomers, setPickerCustomers] = useState<Customer[] | null>(null);
  const [pickerLoading, setPickerLoading] = useState(false);
  const openCustomerPicker = useCallback(async () => {
    if (pickerCustomers !== null || !userId) {
      setCustomerPickerOpen(true);
      return;
    }
    setPickerLoading(true);
    try {
      const { data } = await supabase
        .from("customers")
        .select(
          "id, user_id, name, code, phone, tax_id, address, is_favorite, is_active, created_at, updated_at",
        )
        .eq("user_id", userId)
        .eq("is_active", true)
        .order("name");
      setPickerCustomers((data || []) as Customer[]);
    } finally {
      setPickerLoading(false);
    }
    setCustomerPickerOpen(true);
  }, [pickerCustomers, userId]);
  const addPickerCustomer = useCallback(
    async (customer: Pick<Customer, "name" | "code" | "tax_id" | "address">): Promise<Customer> => {
      const { data, error } = await supabase
        .from("customers")
        .insert({ ...customer, user_id: userId })
        .select(
          "id, user_id, name, code, phone, tax_id, address, is_favorite, is_active, created_at, updated_at",
        )
        .single();
      if (error) throw error;
      const created = data as Customer;
      setPickerCustomers((prev) => (prev ? [...prev, created] : [created]));
      return created;
    },
    [userId],
  );
  const [pendingCustomer, setPendingCustomer] = useState<Customer | null>(null);
  const [changingCustomer, setChangingCustomer] = useState(false);
  const [stageOverrideBusy, setStageOverrideBusy] = useState(false);

  const toast = useToast();
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const [showDocList, setShowDocList] = useState(false);

  // Guards against stale loads overwriting fresh state when the user
  // navigates quickly between deals or hits refresh mid-flight.
  const dealRequestId = useRef(0);

  // Applies an RPC payload (fresh or cached) to state. Shared by the
  // instant-cache paint and the network RPC path.
  const applyRpcPayload = useCallback((payload: DealDetailRpcPayload): boolean => {
    if (!payload.deal) return false;
    setDeal(payload.deal as Deal);
    if (payload.client) setClientProfile(payload.client as ClientProfile);
    if (payload.customer) setCustomer(payload.customer as Customer);
    setActivities((payload.activities || []) as DealActivity[]);
    setDocsWithMeta(
      assembleDocsWithMeta(
        (payload.documents || []) as Document[],
        (payload.line_items || []) as DocumentLineItem[],
        (payload.billing_invoices || []) as BillingNoteInvoice[],
      ),
    );
    setBorrowedDocs(assembleBorrowedDocs(payload));
    return true;
  }, []);

  const fetchDealData = useCallback(
    async (silent = false) => {
      if (!dealId || !userId) {
        if (userId === undefined && !deal) {
          return;
        }
        setLoading(false);
        return;
      }
      const requestId = ++dealRequestId.current;
      const dashboardStale = () => dealRequestId.current !== requestId;
      if (!silent) setLoading(true);
      setLoadError(null);
      try {
        // Preferred path — single round-trip RPC (sql/20260911_get_deal_detail.sql).
        // Falls back to the legacy multi-query path below when the migration
        // hasn't been applied yet or the call fails for any reason.
        try {
          const { data: rpcData, error: rpcError } = await supabase.rpc("get_deal_detail", {
            p_deal_id: dealId,
          });
          if (!dashboardStale() && !rpcError && rpcData) {
            const payload = rpcData as unknown as DealDetailRpcPayload;
            if (!payload.deal) {
              setLoading(false);
              return;
            }
            applyRpcPayload(payload);
            if (dealId) setCachedDealDetail(dealId, rpcData);
            setLoading(false);
            return;
          }
          if (rpcError) {
            console.info("[get_deal_detail RPC fallback]", rpcError.message);
          }
        } catch (rpcErr) {
          console.info("[get_deal_detail RPC fallback]", rpcErr);
        }
        if (dashboardStale()) return;
        // Fast path (waves 1-3): deal + profile/customer/docs/activities +
        // line-items + billing links. The page paints as soon as these land.
        // The billing-run cross-reference history (waves 4-6) is display-only
        // and enriches in the background — see below.
        const { data: dealData } = await supabase
          .from("deals")
          .select(
            "id, user_id, customer_id, title, deal_number, manual_stage, is_active, created_at, updated_at",
          )
          .eq("id", dealId)
          .single();

        if (dashboardStale()) return;
        if (!dealData) {
          setLoading(false);
          return;
        }

        const currentDeal = dealData as Deal;
        setDeal(currentDeal);

        const [
          { data: clientData },
          { data: customerData },
          { data: docsData },
          { data: activitiesData },
        ] = await Promise.all([
          supabase
            .from("client_profiles")
            .select("user_id, dev_mode_enabled, dev_effective_date")
            .eq("user_id", userId)
            .single(),
          supabase
            .from("customers")
            .select("id, name, phone, tax_id, address")
            .eq("id", currentDeal.customer_id)
            .single(),
          supabase
            .from("documents")
            .select("*")
            .eq("deal_id", dealId)
            .order("created_at", { ascending: true }),
          supabase
            .from("deal_activities")
            .select(
              "id, document_id, actor_name, actor_role, event_type, description, metadata, created_at",
            )
            .eq("deal_id", dealId)
            .order("created_at", { ascending: false }),
        ]);
        if (dashboardStale()) return;

        if (clientData) setClientProfile(clientData as ClientProfile);
        if (customerData) setCustomer(customerData as Customer);
        setActivities((activitiesData || []) as DealActivity[]);

        const docs = (docsData || []) as Document[];
        const docIds = docs.map((doc) => doc.id);
        const billingNoteIds = docs
          .filter((doc) => doc.doc_type === "billing_note")
          .map((doc) => doc.id);

        const [{ data: lineItemsData }, { data: billingInvoicesData }] = await Promise.all([
          docIds.length
            ? supabase
                .from("document_line_items")
                .select("*")
                .in("document_id", docIds)
                .order("sort_order", { ascending: true })
            : Promise.resolve({ data: [] as DocumentLineItem[] }),
          billingNoteIds.length
            ? supabase
                .from("billing_note_invoices")
                .select("*")
                .in("billing_note_id", billingNoteIds)
            : Promise.resolve({ data: [] as BillingNoteInvoice[] }),
        ]);

        const lineItemsByDoc = new Map<string, DocumentLineItem[]>();
        ((lineItemsData || []) as DocumentLineItem[]).forEach((item) => {
          const current = lineItemsByDoc.get(item.document_id) || [];
          current.push(item);
          lineItemsByDoc.set(item.document_id, current);
        });

        const billingByDoc = new Map<string, BillingNoteInvoice[]>();
        ((billingInvoicesData || []) as BillingNoteInvoice[]).forEach((item) => {
          const current = billingByDoc.get(item.billing_note_id) || [];
          current.push(item);
          billingByDoc.set(item.billing_note_id, current);
        });

        const enrichedDocs: PageNextStepDoc[] = docs.map((doc) => ({
          ...doc,
          line_items: lineItemsByDoc.get(doc.id) || [],
          billing_invoice_ids: (billingByDoc.get(doc.id) || []).map((link) => link.invoice_id),
        }));
        const stageById = new Map(
          enrichedDocs.map((doc) => [doc.id, getDocStage(doc, enrichedDocs)]),
        );

        if (dashboardStale()) return;
        setDocsWithMeta(
          docs.map((doc) => ({
            document: doc,
            stage: stageById.get(doc.id) || getDocStage(doc),
            line_items: lineItemsByDoc.get(doc.id) || [],
            billing_invoices: billingByDoc.get(doc.id) || [],
          })),
        );

        // Paint the page now — header, pipeline, timeline are complete.
        // Borrowed history enriches below without blocking.
        // The legacy path can't refresh the RPC cache entry, so drop it —
        // the next visit refetches instead of showing pre-mutation data.
        if (dealId) invalidateDealDetail(dealId);
        setBorrowedDocs([]);
        setLoading(false);

        // Deferred pass — billing-run cross-references: documents from OTHER
        // deals that this deal's invoices billed (junction links + invoice line
        // sources). Display-only history cards; never fail the page over them.
        try {
          const ownInvoiceIds = docs
            .filter((doc) => doc.doc_type === "invoice")
            .map((doc) => doc.id);
          if (ownInvoiceIds.length > 0) {
            const sourceIds = new Set<string>();
            for (const line of (lineItemsData || []) as DocumentLineItem[]) {
              if (line.source_document_id && ownInvoiceIds.includes(line.document_id)) {
                sourceIds.add(line.source_document_id);
              }
            }
            const { data: dnLinks } = await supabase
              .from("invoice_delivery_notes")
              .select("delivery_note_id, invoice_id")
              .in("invoice_id", ownInvoiceIds)
              .is("released_at", null);
            if (dashboardStale()) return;
            for (const link of (dnLinks || []) as Array<{ delivery_note_id: string }>) {
              if (link.delivery_note_id) sourceIds.add(link.delivery_note_id);
            }
            const borrowedCandidates = Array.from(sourceIds).filter((id) => !docIds.includes(id));
            if (borrowedCandidates.length > 0) {
              const { data: sourceDocsData } = await supabase
                .from("documents")
                .select(
                  "id, user_id, deal_id, doc_type, doc_number, status, vat_registered, total_amount, net_payable, issue_date, due_date, created_at, updated_at",
                )
                .in("id", borrowedCandidates);
              if (dashboardStale()) return;
              const sourceDocs = ((sourceDocsData || []) as Document[]).filter(
                (doc) =>
                  doc.user_id === userId &&
                  doc.deal_id &&
                  doc.deal_id !== dealId &&
                  doc.status !== "voided",
              );
              if (sourceDocs.length > 0) {
                const sourceDocIds = sourceDocs.map((doc) => doc.id);
                const sourceDealIds = Array.from(
                  new Set(sourceDocs.map((doc) => doc.deal_id as string)),
                );
                const [{ data: sourceLines }, { data: sourceDeals }] = await Promise.all([
                  supabase
                    .from("document_line_items")
                    .select(
                      "id, document_id, item_name, quantity, unit, unit_price, line_total, source_document_id, source_line_item_id, sort_order",
                    )
                    .in("document_id", sourceDocIds)
                    .order("sort_order", { ascending: true }),
                  supabase.from("deals").select("id, deal_number").in("id", sourceDealIds),
                ]);
                if (dashboardStale()) return;
                const dealNumberById = new Map(
                  ((sourceDeals || []) as Array<{ id: string; deal_number: string | null }>).map(
                    (d) => [d.id, d.deal_number],
                  ),
                );
                const linesBySourceDoc = new Map<string, DocumentLineItem[]>();
                ((sourceLines || []) as DocumentLineItem[]).forEach((line) => {
                  const list = linesBySourceDoc.get(line.document_id) || [];
                  list.push(line);
                  linesBySourceDoc.set(line.document_id, list);
                });
                setBorrowedDocs(
                  sourceDocs
                    .map((doc) => ({
                      document: doc,
                      stage: getDocStage(doc),
                      line_items: linesBySourceDoc.get(doc.id) || [],
                      billing_invoices: [],
                      sourceDealId: doc.deal_id as string,
                      sourceDealNumber: dealNumberById.get(doc.deal_id as string) ?? null,
                    }))
                    .sort((a, b) =>
                      (a.document.created_at || "").localeCompare(b.document.created_at || ""),
                    ),
                );
              }
            }
          }
        } catch (crossRefError) {
          // Borrowed cards are informational; never fail the page over them.
          console.warn("[deal billing cross-refs]", crossRefError);
          if (!dashboardStale()) setBorrowedDocs([]);
        }
      } catch (err: any) {
        console.error(err);
        if (dealRequestId.current !== requestId) return;
        setLoadError(err?.message || "ไม่สามารถโหลดข้อมูลงานขายได้");
      } finally {
        if (dealRequestId.current === requestId) setLoading(false);
      }
    },
    [dealId, userId],
  );

  useEffect(() => {
    if (!dealId) {
      fetchDealData();
      return;
    }
    // Stale-while-revalidate: a fresh-enough entry (hover preload or a
    // recent visit) paints instantly, then revalidates silently.
    const cached = getCachedDealDetail(dealId);
    if (cached) {
      try {
        if (applyRpcPayload(cached as unknown as DealDetailRpcPayload)) {
          setLoadError(null);
          setLoading(false);
          void fetchDealData(true);
          return;
        }
      } catch {
        // Corrupt entry — fall through to a full load.
      }
    }
    fetchDealData();
  }, [fetchDealData, applyRpcPayload, dealId]);

  const handleOpenPreview = (doc: Document) => {
    window.open(`/documents/${doc.id}/print`, "_blank", "noopener,noreferrer");
  };

  const performSend = async (doc: Document) => {
    if (!userId) return;
    setActionLoadingId(doc.id);
    try {
      const { warnings } = await sendDocumentWithSideEffects(doc, userId, {
        issueDate: devIssueDate,
      });
      warnings.forEach((w) =>
        toast.info(
          `${w.itemName} สต็อกไม่พอ (มี ${w.available} ${w.unit} แต่ใช้ ${w.requested} ${w.unit})`,
        ),
      );

      toast.success("อัปเดตสถานะเอกสารแล้ว");
      warmPdfAfterFinalize(doc.id);
      fetchDealData();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "เกิดข้อผิดพลาด");
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleSendDraft = async (doc: Document) => {
    if (!userId) return;
    if (!canSendDocumentType(permissions, doc.doc_type)) {
      toast.error("สิทธิ์นี้ทำได้เฉพาะ Owner หรือ Manager");
      return;
    }
    // Financial documents lock on send — confirm in-app, not via window.confirm.
    if (["invoice", "billing_note"].includes(doc.doc_type)) {
      setSendConfirmDoc(doc);
      return;
    }
    await performSend(doc);
  };

  const handleOpenPaymentModal = (doc: Document) => {
    if (!userId || !permissions.canRecordPayments) {
      toast.error("สิทธิ์นี้ทำได้เฉพาะ Owner หรือ Manager");
      return;
    }
    setPayDocument(doc);
    setPaymentModalOpen(true);
  };

  const handleConfirmDraftReceipt = async () => {
    if (!userId) return;
    if (!permissions.canRecordPayments) {
      toast.error("สิทธิ์นี้ทำได้เฉพาะ Owner หรือ Manager");
      return;
    }
    if (!confirmingReceiptDoc) return;
    setPaying(true);
    try {
      await confirmDraftReceipt(confirmingReceiptDoc.id, userId);
      toast.success("ยืนยันการรับเงินสำเร็จ — บันทึกยอดและออกใบเสร็จแล้ว");
      warmPdfAfterFinalize(confirmingReceiptDoc.id);
      setConfirmingReceiptDoc(null);
      fetchDealData();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "เกิดข้อผิดพลาด");
    } finally {
      setPaying(false);
    }
  };

  const handleCreateCreditNote = () => {
    createDocument("credit_note", { dealId });
  };

  const handleOpenVoidModal = (doc: Document, recreate: boolean) => {
    if (!permissions.canVoidDocuments) {
      toast.error("สิทธิ์นี้ทำได้เฉพาะ Owner หรือ Manager");
      return;
    }
    setVoidDocument(doc);
    setVoidReason("");
    setVoidAndRecreate(recreate);
    setVoidModalOpen(true);
  };

  const handleConfirmVoid = async () => {
    if (!voidDocument || !userId || !dealId) return;
    if (!permissions.canVoidDocuments) {
      toast.error("สิทธิ์นี้ทำได้เฉพาะ Owner หรือ Manager");
      return;
    }
    if (voidAndRecreate && !voidReason.trim()) {
      toast.error("กรุณาระบุเหตุผลในการแก้ไขโดยออกฉบับใหม่");
      return;
    }
    let recreatedId: string | null = null;
    let recreatedIsUtility = false;
    setVoiding(true);
    try {
      await voidDocumentWithSideEffects(voidDocument, userId, voidReason);

      if (voidAndRecreate) {
        const issueDate = voidDocument.issue_date || todayString();
        const newDocNumber = await resolveDocNumber(
          userId,
          voidDocument.doc_type,
          issueDate,
          docNumberOverride,
        );

        const { data: newDoc } = await supabase
          .from("documents")
          .insert({
            user_id: userId,
            deal_id: dealId,
            customer_id: voidDocument.customer_id,
            doc_type: voidDocument.doc_type,
            doc_number: newDocNumber,
            status: "draft" as DocumentStatus,
            issue_date: issueDate,
            due_date: voidDocument.due_date,
            vat_registered: voidDocument.vat_registered,
            vat_rate: voidDocument.vat_rate,
            wht_rate: voidDocument.wht_rate,
            discount_percent: voidDocument.discount_percent,
            discount_amount: voidDocument.discount_amount,
            subtotal: voidDocument.subtotal,
            vat_amount: voidDocument.vat_amount,
            total_amount: voidDocument.total_amount,
            wht_amount: voidDocument.wht_amount,
            net_payable: voidDocument.net_payable,
            note: voidDocument.note,
            customer_po_number: voidDocument.customer_po_number,
            task_name: voidDocument.task_name,
            payment_method: null,
            amount_received: null,
            paid_at: null,
            wht_certificate_no: null,
            copied_from_id: voidDocument.id,
          })
          .select("*")
          .single();

        if (newDoc) {
          recreatedId = newDoc.id;
          const sourceDoc = docsWithMeta.find((item) => item.document.id === voidDocument.id);
          recreatedIsUtility =
            sourceDoc?.line_items.some((li) => (li.line_note || "").includes("[USAGE_BILL]")) ??
            false;

          if (sourceDoc && sourceDoc.line_items.length > 0) {
            await supabase.from("document_line_items").insert(
              sourceDoc.line_items.map((li, idx) => ({
                document_id: newDoc.id,
                user_id: userId,
                item_id: li.item_id,
                item_name: li.item_name,
                line_note: li.line_note || null,
                item_sku: li.item_sku,
                item_type: li.item_type,
                unit: li.unit,
                unit_price: li.unit_price,
                quantity: li.quantity,
                base_quantity: li.base_quantity,
                discount_percent: li.discount_percent,
                discount_amount: li.discount_amount,
                qty_carton: li.qty_carton,
                carton_unit: li.carton_unit,
                source_document_id: li.source_document_id,
                source_line_item_id: li.source_line_item_id,
                source_section: (li as { source_section?: number | null }).source_section ?? null,
                line_total: li.line_total,
                image_url: li.image_url || null,
                sort_order: idx,
              })),
            );
          }

          if (
            voidDocument.doc_type === "billing_note" &&
            sourceDoc &&
            sourceDoc.billing_invoices.length > 0
          ) {
            await supabase.from("billing_note_invoices").insert(
              sourceDoc.billing_invoices.map((bn) => ({
                billing_note_id: newDoc.id,
                invoice_id: bn.invoice_id,
                user_id: userId,
                invoice_number: bn.invoice_number,
                issue_date: bn.issue_date || null,
                subtotal: bn.subtotal,
                vat_amount: bn.vat_amount,
                total_amount: bn.total_amount,
              })),
            );
          }
        }
      }

      toast.success(voidAndRecreate ? "ยกเลิกและสร้างสำเนาใหม่สำเร็จ" : "ยกเลิกเอกสารสำเร็จ");
      warmPdfAfterFinalize(voidDocument.id);
      setVoidModalOpen(false);
      setVoidDocument(null);

      if (recreatedId && recreatedIsUtility) {
        navigate(`/documents/${recreatedId}/edit-utility`);
        return;
      }

      fetchDealData();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "เกิดข้อผิดพลาด");
    } finally {
      setVoiding(false);
    }
  };

  const handleCurrentDocAction = () => {
    if (!activeDoc) return;
    if (activeDoc.document.status === "draft") {
      if (activeDoc.document.doc_type === "receipt") {
        // Draft receipt: reopen the payment modal prefilled from the saved draft.
        const sourceId = activeDoc.document.converted_from_id;
        const source = sourceId
          ? nonVoidedDocs.find((item) => item.document.id === sourceId)?.document || null
          : null;
        if (!source) {
          toast.error("ไม่พบเอกสารอ้างอิงของใบเสร็จร่างนี้");
          return;
        }
        setEditingDraftReceipt(activeDoc.document);
        setPayDocument(source);
        setPaymentModalOpen(true);
        return;
      }
      const isUtilityBill = activeDoc.line_items.some((li) =>
        (li.line_note || "").includes("[USAGE_BILL]"),
      );
      if (isUtilityBill) {
        navigate(`/documents/${activeDoc.document.id}/edit-utility`);
        return;
      }
      if (activeDoc.document.doc_type === "delivery_note") {
        navigate(`/documents/${activeDoc.document.id}/edit`);
        return;
      }
      navigate(`/documents/${activeDoc.document.id}/edit`);
      return;
    }
    if (activeDoc.document.doc_type === "billing_note" && activeDoc.document.status !== "paid") {
      navigate(`/documents/${activeDoc.document.id}/edit`);
      return;
    }
    handleOpenVoidModal(activeDoc.document, true);
  };

  const handleUnlinkAllInvoices = async () => {
    if (!activeDoc || !userId) return;
    if (!permissions.canVoidDocuments) {
      toast.error("คุณไม่มีสิทธิ์แยกเอกสาร (ต้องมีสิทธิ์ยกเลิกเอกสาร)");
      return;
    }
    if (activeDoc.document.doc_type !== "billing_note") return;
    const billingLinks = activeDoc.billing_invoices || [];
    if (!hasActiveBillingLinks(billingLinks)) return;
    const activeLinks = billingLinks.filter((bi) => bi.released_at == null);
    const invoiceIds = activeLinks.map((bi) => bi.invoice_id).filter(Boolean);
    if (invoiceIds.length === 0) return;

    setUnlinkingInvoices(true);
    try {
      const { data, error } = await supabase.rpc("unlink_billing_note_invoices", {
        p_billing_note_id: activeDoc.document.id,
        p_user_id: userId,
      });
      if (error) throw error;

      const result = (data && typeof data === "object" ? data : null) as {
        released_invoice_ids?: unknown;
        released_link_count?: unknown;
      } | null;
      const count = Array.isArray(result?.released_invoice_ids)
        ? result.released_invoice_ids.length
        : typeof result?.released_link_count === "number"
          ? result.released_link_count
          : invoiceIds.length;
      toast.success(
        `ยกเลิก ${activeDoc.document.doc_number || "ใบวางบิล"} แล้ว — ใบแจ้งหนี้ ${count} ใบกลับไปออกบิลใหม่ได้ทันที`,
      );
      navigate("/home");
    } catch (err: unknown) {
      toast.error(getUnlinkErrorMessage(err, "แยกใบแจ้งหนี้ออกจากใบวางบิลไม่สำเร็จ"));
    } finally {
      setUnlinkingInvoices(false);
    }
  };

  const handleUnlinkAllDeliveryNotes = async () => {
    if (!activeDoc || !userId) return;
    if (!permissions.canVoidDocuments) {
      toast.error("คุณไม่มีสิทธิ์แยกใบส่งของ (ต้องมีสิทธิ์ยกเลิกเอกสาร)");
      return;
    }
    const invoiceId = activeDoc.document.id;

    const { data: links, error: linkError } = await supabase
      .from("invoice_delivery_notes")
      .select("delivery_note_id")
      .eq("invoice_id", invoiceId)
      .is("released_at", null);

    if (linkError) {
      toast.error("โหลดรายการใบส่งของไม่สำเร็จ");
      return;
    }
    const dnIds = (links || []).map((l) => l.delivery_note_id).filter(Boolean);
    if (dnIds.length === 0) return;

    const { data: dnDocs } = await supabase
      .from("documents")
      .select("id, doc_number")
      .in("id", dnIds);
    const noById = new Map((dnDocs || []).map((d) => [d.id, d.doc_number || d.id.slice(0, 8)]));
    setUnlinkDnConfirm({
      invoiceNo: activeDoc.document.doc_number || "ใบแจ้งหนี้",
      dns: dnIds.map((id: string) => ({ id, no: noById.get(id) || id.slice(0, 8) })),
    });
  };

  const handleConfirmUnlinkDeliveryNotes = async () => {
    const target = unlinkDnConfirm;
    if (!activeDoc || !userId || !target) return;
    if (!permissions.canVoidDocuments) {
      toast.error("คุณไม่มีสิทธิ์แยกใบส่งของ (ต้องมีสิทธิ์ยกเลิกเอกสาร)");
      return;
    }
    if (activeDoc.document.doc_type !== "invoice") return;

    setUnlinkingDn(true);
    try {
      const { data, error } = await supabase.rpc("unlink_invoice_delivery_notes", {
        p_invoice_id: activeDoc.document.id,
        p_user_id: userId,
        p_delivery_note_ids: target.dns.map((d) => d.id),
      });
      if (error) throw error;

      const result = (data && typeof data === "object" ? data : null) as {
        delivery_note_ids?: unknown;
        released_link_count?: unknown;
      } | null;
      const count = Array.isArray(result?.delivery_note_ids)
        ? result.delivery_note_ids.length
        : typeof result?.released_link_count === "number"
          ? result.released_link_count
          : target.dns.length;
      setUnlinkDnConfirm(null);
      toast.success(
        `แยกใบส่งของ ${count} ใบ (${target.dns.map((d) => d.no).join(", ")}) ออกจาก ${target.invoiceNo} แล้ว — ใบส่งของกลับไปออกบิลใหม่ได้ทันที`,
      );
      navigate("/home");
    } catch (err: unknown) {
      toast.error(getUnlinkErrorMessage(err, "แยกใบส่งของไม่สำเร็จ"));
    } finally {
      setUnlinkingDn(false);
    }
  };

  const handleCopyDeal = async (sourceType: DocumentType) => {
    if (!userId || !customer) return;
    if (!permissions.canCreateEditDocuments) {
      toast.error("คุณไม่มีสิทธิ์สร้างงานขาย");
      return;
    }
    const candidates = docsWithMeta
      .filter((item) => item.document.doc_type === sourceType && item.document.status !== "voided")
      .sort((a, b) => (b.document.updated_at || "").localeCompare(a.document.updated_at || ""));
    const sourceItem = candidates[0];
    if (!sourceItem) {
      toast.error("ไม่พบเอกสารประเภทนี้ในงานขาย");
      return;
    }
    setCopyingDeal(true);
    try {
      const { data: newDeal, error: dealError } = await supabase
        .from("deals")
        .insert({
          user_id: userId,
          customer_id: customer.id,
          title: deal?.title || customer.name,
        })
        .select("*")
        .single();
      if (dealError || !newDeal) throw dealError || new Error("ไม่สามารถเริ่มงานขายใหม่ได้");

      const { data: copy, error: copyError } = await copyDocumentAsDraft(
        sourceItem.document,
        userId,
        {
          issueDate: todayString(),
          dealId: newDeal.id,
          setCopiedFromId: false,
        },
      );
      if (copyError || !copy) throw copyError || new Error("ไม่สามารถคัดลอกเอกสารได้");

      setCloneChooserOpen(false);
      toast.success("เริ่มงานขายใหม่จากรายการเดิมแล้ว");
      navigate(`/deals/${newDeal.id}`);
    } catch (err: unknown) {
      toast.error(getDocNumberErrorMessage(err));
    } finally {
      setCopyingDeal(false);
    }
  };

  const handleRevertDeal = async () => {
    if (!dealId || !userId) return;
    if (!permissions.canVoidDocuments) {
      toast.error("คุณไม่มีสิทธิ์ลบงานขาย (ต้องมีสิทธิ์ยกเลิกเอกสาร)");
      return;
    }
    setReverting(true);
    try {
      await revertDeal(dealId, userId);
      toast.success("ลบงานขายนี้แล้ว");
      navigate("/home");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "เกิดข้อผิดพลาด");
      setReverting(false);
    }
  };

  const customerLockingDocs = useMemo(
    () => findCustomerLockingDocs(docsWithMeta.map((item) => item.document)),
    [docsWithMeta],
  );
  const draftDocCount = useMemo(
    () => docsWithMeta.filter((item) => item.document.status === "draft").length,
    [docsWithMeta],
  );
  const sentQuotations = useMemo(
    () =>
      docsWithMeta
        .filter((item) => item.document.doc_type === "quotation" && item.document.status === "sent")
        .map((item) => item.document),
    [docsWithMeta],
  );

  const handleChangeCustomer = async (target: Customer) => {
    if (!dealId || !deal || changingCustomer) return;
    if (!permissions.canCreateEditDocuments) {
      toast.error("คุณไม่มีสิทธิ์เปลี่ยนลูกค้า");
      return;
    }
    if (target.id === deal.customer_id) {
      setCustomerPickerOpen(false);
      setPendingCustomer(null);
      return;
    }
    if (customerLockingDocs.length > 0) return;
    setChangingCustomer(true);
    try {
      const { error: dealErr } = await supabase
        .from("deals")
        .update({ customer_id: target.id })
        .eq("id", dealId);
      if (dealErr) throw dealErr;

      // Drafts follow the deal to the new customer; issued/voided documents
      // keep pointing at the old customer for audit integrity.
      const draftIds = docsWithMeta
        .filter((item) => item.document.status === "draft")
        .map((item) => item.document.id);
      if (draftIds.length > 0) {
        const { error: docErr } = await supabase
          .from("documents")
          .update({ customer_id: target.id })
          .in("id", draftIds);
        if (docErr) throw docErr;
      }

      toast.success(`เปลี่ยนลูกค้าเป็น ${target.name} แล้ว`);
      setCustomerPickerOpen(false);
      setPendingCustomer(null);
      fetchDealData();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "เปลี่ยนลูกค้าไม่สำเร็จ");
    } finally {
      setChangingCustomer(false);
    }
  };

  const handleSetManualStage = async (value: string | null) => {
    if (!dealId || stageOverrideBusy) return;
    if (!permissions.canCreateEditDocuments) {
      toast.error("คุณไม่มีสิทธิ์เปลี่ยนสถานะงานขาย");
      return;
    }
    const next = value || null;
    if ((deal?.manual_stage ?? null) === next) return;
    setStageOverrideBusy(true);
    try {
      const { error } = await supabase
        .from("deals")
        .update({ manual_stage: next })
        .eq("id", dealId);
      if (error) throw error;
      toast.success(
        next
          ? "ตั้งค่าสถานะเองแล้ว — หน้าหลักจะจัดกลุ่มตามที่เลือก"
          : "รีเซ็ตสถานะเป็นอัตโนมัติแล้ว",
      );
      fetchDealData();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "ตั้งค่าสถานะไม่สำเร็จ");
    } finally {
      setStageOverrideBusy(false);
    }
  };

  const nonVoidedDocs = useMemo(
    () => docsWithMeta.filter((item) => item.document.status !== "voided"),
    [docsWithMeta],
  );

  const voidedDocs = useMemo(
    () => docsWithMeta.filter((item) => item.document.status === "voided"),
    [docsWithMeta],
  );

  // Document history = this deal's own documents + documents from source
  // deals that this deal's invoices billed. Borrowed documents are
  // display-only cards; deal logic (money, stages, actions) uses
  // nonVoidedDocs only.
  const historyDocs = useMemo(
    () =>
      [...nonVoidedDocs, ...borrowedDocs].sort((a, b) =>
        (a.document.created_at || "").localeCompare(b.document.created_at || ""),
      ),
    [nonVoidedDocs, borrowedDocs],
  );

  // Billing cross-references (best-effort): this deal's documents billed in
  // another deal's invoice (source deals), or other deals' documents combined
  // into this deal's invoice (billing-run deals).
  const [billingRefs, setBillingRefs] = useState<{
    billedIn: BillingRef | null;
    /** Documents of this deal whose obligation lives in another deal. */
    billedInDocIds: string[];
    sourceDeals: Array<{ dealId: string; dealNumber: string | null; invoiceNumber: string | null }>;
    /** Invoices on this deal held by an active billing note (counted through the note). */
    heldInvoiceIds: string[];
  }>({ billedIn: null, billedInDocIds: [], sourceDeals: [], heldInvoiceIds: [] });

  useEffect(() => {
    if (!userId || !deal || nonVoidedDocs.length === 0) {
      setBillingRefs({ billedIn: null, billedInDocIds: [], sourceDeals: [], heldInvoiceIds: [] });
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const refs = await fetchWorkspaceBillingRefs(userId);
        if (cancelled) return;
        let billedIn: BillingRef | null = null;
        const billedInDocIds = new Set<string>();
        const heldInvoiceIds = new Set<string>();
        for (const item of nonVoidedDocs) {
          const ref = refs.get(item.document.id);
          if (!ref) continue;
          if (
            ref.kind === "billing_note" &&
            ref.invoiceStatus !== "draft" &&
            ref.invoiceStatus !== "voided"
          ) {
            heldInvoiceIds.add(item.document.id);
          }
          if (ref.dealId !== deal.id) {
            billedInDocIds.add(item.document.id);
            if (!billedIn) billedIn = ref;
          }
        }
        const myInvoiceIds = nonVoidedDocs
          .filter((item) => item.document.doc_type === "invoice")
          .map((item) => item.document.id);
        const sourceDeals = myInvoiceIds.length
          ? await fetchSourceDealsForInvoices(userId, myInvoiceIds, deal.id)
          : [];
        if (cancelled) return;
        setBillingRefs({
          billedIn,
          billedInDocIds: [...billedInDocIds],
          sourceDeals,
          heldInvoiceIds: [...heldInvoiceIds],
        });
      } catch {
        if (!cancelled) {
          setBillingRefs({
            billedIn: null,
            billedInDocIds: [],
            sourceDeals: [],
            heldInvoiceIds: [],
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, deal, nonVoidedDocs]);

  const nextStepDocs = useMemo<PageNextStepDoc[]>(
    () =>
      nonVoidedDocs.map((item) => ({
        ...item.document,
        line_items: item.line_items,
        billing_invoice_ids: item.billing_invoices.map((link) => link.invoice_id),
      })),
    [nonVoidedDocs],
  );

  const nextStepCapabilities = useMemo<DealNextStepCapabilities>(
    () => ({
      canSendDocumentType: (docType) => canSendDocumentType(permissions, docType),
      canRecordPayments: permissions.canRecordPayments,
    }),
    [permissions],
  );

  const nextStepPlan = useMemo(
    () =>
      buildDealNextStepPlan<PageNextStepDoc>({
        documents: nextStepDocs,
        manualStage: deal?.manual_stage ?? null,
        permissions: nextStepCapabilities,
        unavailableDocIds: billingRefs.billedInDocIds,
      }),
    [
      nextStepDocs,
      deal?.manual_stage,
      nextStepCapabilities,
      billingRefs.billedInDocIds,
    ],
  );

  // Management card / draft-edit target: the document the next step acts on,
  // otherwise the newest unresolved document, otherwise the newest document.
  const activeDoc = useMemo(() => {
    const primaryId = nextStepPlan.primaryAction?.doc.id;
    if (primaryId) {
      const found = nonVoidedDocs.find((item) => item.document.id === primaryId);
      if (found) return found;
    }
    const unresolved = nonVoidedDocs.filter((item) => item.stage !== "done");
    if (unresolved.length > 0) return unresolved[unresolved.length - 1];
    return nonVoidedDocs[nonVoidedDocs.length - 1] || null;
  }, [nextStepPlan.primaryAction, nonVoidedDocs]);

  const activeDocId = activeDoc?.document.id ?? null;
  const activeDocType = activeDoc?.document.doc_type ?? null;
  const activeDocStatus = activeDoc?.document.status ?? null;

  // Unlink-button gating: fetch active links / receipts / linked invoice
  // statuses for the active document so unsafe states never offer an unlink
  // the transactional RPC would reject.
  useEffect(() => {
    if (
      !activeDocId ||
      !activeDocType ||
      activeDocStatus === "voided" ||
      (activeDocType !== "invoice" && activeDocType !== "billing_note")
    ) {
      setUnlinkSafety(EMPTY_UNLINK_SAFETY);
      return;
    }
    const docId = activeDocId;
    const docType = activeDocType;

    let cancelled = false;
    setUnlinkSafety(EMPTY_UNLINK_SAFETY);

    const checkUnlinkSafety = async () => {
      try {
        if (docType === "invoice") {
          const [dnResult, billingLinkResult, receiptLinkResult, receiptDocResult] =
            await Promise.all([
              supabase
                .from("invoice_delivery_notes")
                .select("invoice_id", { count: "exact", head: true })
                .eq("invoice_id", docId)
                .is("released_at", null),
              supabase
                .from("billing_note_invoices")
                .select("id")
                .eq("invoice_id", docId)
                .is("released_at", null)
                .limit(1),
              supabase
                .from("receipt_invoices")
                .select("receipt_id")
                .eq("invoice_id", docId)
                .limit(20),
              supabase
                .from("documents")
                .select("id")
                .eq("doc_type", "receipt")
                .eq("converted_from_id", docId)
                .neq("status", "voided")
                .limit(1),
            ]);

          let hasActiveReceipt = (receiptDocResult.data?.length ?? 0) > 0;
          const receiptIds = (receiptLinkResult.data || [])
            .map((row) => row.receipt_id)
            .filter(Boolean);
          if (!hasActiveReceipt && receiptIds.length > 0) {
            const { data: receipts } = await supabase
              .from("documents")
              .select("id")
              .in("id", receiptIds)
              .eq("doc_type", "receipt")
              .neq("status", "voided")
              .limit(1);
            hasActiveReceipt = (receipts?.length ?? 0) > 0;
          }

          if (!cancelled) {
            setUnlinkSafety({
              hasActiveDnLinks: (dnResult.count ?? 0) > 0,
              hasActiveBillingLinks: (billingLinkResult.data?.length ?? 0) > 0,
              hasActiveReceipt,
              linkedInvoiceStatuses: [],
            });
          }
          return;
        }

        // Billing note: active links, linked invoice statuses, receipts on
        // the note or any linked invoice.
        const { data: linkRows } = await supabase
          .from("billing_note_invoices")
          .select("invoice_id")
          .eq("billing_note_id", docId)
          .is("released_at", null);
        const invoiceIds = Array.from(
          new Set(
            (linkRows || [])
              .map((row) => row.invoice_id)
              .filter((id): id is string => Boolean(id)),
          ),
        );

        let linkedInvoiceStatuses: string[] = [];
        if (invoiceIds.length > 0) {
          const { data: invoices } = await supabase
            .from("documents")
            .select("id, status")
            .in("id", invoiceIds);
          const statusById = new Map(
            (invoices || []).map((row) => [row.id, String(row.status)]),
          );
          linkedInvoiceStatuses = invoiceIds.map((id) => statusById.get(id) ?? "__missing__");
        }

        const sourceIds = [docId, ...invoiceIds];
        const { data: receiptDocs } = await supabase
          .from("documents")
          .select("id")
          .eq("doc_type", "receipt")
          .neq("status", "voided")
          .in("converted_from_id", sourceIds)
          .limit(1);
        let hasActiveReceipt = (receiptDocs?.length ?? 0) > 0;

        if (!hasActiveReceipt) {
          const receiptIdSet = new Set<string>();
          const { data: bySource } = await supabase
            .from("receipt_invoices")
            .select("receipt_id")
            .eq("source_billing_note_id", docId)
            .limit(20);
          for (const row of bySource || []) {
            if (row.receipt_id) receiptIdSet.add(row.receipt_id);
          }
          if (invoiceIds.length > 0) {
            const { data: byInvoice } = await supabase
              .from("receipt_invoices")
              .select("receipt_id")
              .in("invoice_id", invoiceIds)
              .limit(50);
            for (const row of byInvoice || []) {
              if (row.receipt_id) receiptIdSet.add(row.receipt_id);
            }
          }
          if (receiptIdSet.size > 0) {
            const { data: receipts } = await supabase
              .from("documents")
              .select("id")
              .in("id", Array.from(receiptIdSet))
              .eq("doc_type", "receipt")
              .neq("status", "voided")
              .limit(1);
            hasActiveReceipt = (receipts?.length ?? 0) > 0;
          }
        }

        if (!cancelled) {
          setUnlinkSafety({
            hasActiveDnLinks: false,
            hasActiveBillingLinks: invoiceIds.length > 0,
            hasActiveReceipt,
            linkedInvoiceStatuses,
          });
        }
      } catch {
        if (!cancelled) setUnlinkSafety(EMPTY_UNLINK_SAFETY);
      }
    };

    checkUnlinkSafety();
    return () => {
      cancelled = true;
    };
  }, [activeDocId, activeDocType, activeDocStatus]);

  const amountDoc = useMemo(() => {
    // Shared selector (BN > INV > TIR > QT > DN) — same result as home.
    const picked = pickAmountDocument(nonVoidedDocs.map((item) => item.document));
    return picked ? (nonVoidedDocs.find((item) => item.document.id === picked.id) ?? null) : null;
  }, [nonVoidedDocs]);

  const availableCloneTypes = useMemo(
    () =>
      (
        [
          { type: "quotation" as DocumentType, label: "ใบเสนอราคา" },
          { type: "invoice" as DocumentType, label: "ใบแจ้งหนี้" },
          { type: "delivery_note" as DocumentType, label: "ใบส่งของ" },
        ] as const
      ).filter(({ type }) =>
        docsWithMeta.some(
          (item) => item.document.doc_type === type && item.document.status !== "voided",
        ),
      ),
    [docsWithMeta],
  );

  const firstItemDoc = useMemo(
    () => nonVoidedDocs.find((item) => item.line_items.some((li) => !isGroupTitleLine(li))) || null,
    [nonVoidedDocs],
  );

  const itemSummary = useMemo(
    () => buildItemSummary(firstItemDoc?.line_items || []),
    [firstItemDoc],
  );

  const latestQuotation = useMemo(
    () =>
      [...nonVoidedDocs].reverse().find((item) => item.document.doc_type === "quotation") || null,
    [nonVoidedDocs],
  );

  const deliveryProgress = useMemo(() => {
    if (!latestQuotation) return null;

    const quote = latestQuotation.document;
    const quoteLines = latestQuotation.line_items;
    if (quoteLines.length === 0) return null;

    const deliveredByLine = new Map<string, number>();
    const pendingByLine = new Map<string, number>();

    for (const item of nonVoidedDocs) {
      const doc = item.document;
      if (doc.doc_type !== "delivery_note") continue;
      if (doc.status === "voided") continue;

      for (const line of item.line_items) {
        if (line.source_document_id !== quote.id || !line.source_line_item_id) continue;
        if (doc.status === "sent" || doc.status === "converted") {
          deliveredByLine.set(
            line.source_line_item_id,
            round3((deliveredByLine.get(line.source_line_item_id) || 0) + line.quantity),
          );
        } else if (doc.status === "draft") {
          pendingByLine.set(
            line.source_line_item_id,
            round3((pendingByLine.get(line.source_line_item_id) || 0) + line.quantity),
          );
        }
      }
    }

    const rows = quoteLines.map((line) => {
      const delivered = deliveredByLine.get(line.id) || 0;
      const pending = pendingByLine.get(line.id) || 0;
      const remaining = round3(line.quantity - delivered);
      return { line, delivered, pending, remaining, over: delivered > line.quantity };
    });

    const totalQuoted = round3(rows.reduce((sum, row) => sum + row.line.quantity, 0));
    const totalDelivered = round3(rows.reduce((sum, row) => sum + row.delivered, 0));
    const totalPending = round3(rows.reduce((sum, row) => sum + row.pending, 0));
    const allDelivered = rows.every((row) => row.delivered >= row.line.quantity);
    const hasOverDelivery = rows.some((row) => row.over);

    return {
      quotation: quote,
      rows,
      totalQuoted,
      totalDelivered,
      totalPending,
      allDelivered,
      hasOverDelivery,
    };
  }, [latestQuotation, nonVoidedDocs]);

  // A deal is done only when real work closed it. A lone converted paper
  // (its downstream lives in another deal or was deleted) or a lone
  // adjustment note must not close the deal by itself.
  const allDone = nextStepPlan.isDone;
  const hasPaidDocs = nonVoidedDocs.some((item) => item.document.status === "paid");
  const dnAction = useMemo(() => {
    if (!latestQuotation || latestQuotation.document.status !== "sent") return null;
    const draftDn = nonVoidedDocs.find(
      (item) => item.document.doc_type === "delivery_note" && item.document.status === "draft",
    );
    const sentCount = nonVoidedDocs.filter(
      (item) => item.document.doc_type === "delivery_note" && item.document.status === "sent",
    ).length;
    const allDelivered = deliveryProgress?.allDelivered ?? false;

    if (draftDn) {
      return {
        kind: "draft" as const,
        label: `แก้ไขร่าง ${draftDn.document.doc_number || ""}`.trim(),
        badge: "ร่างค้าง",
        disabled: false,
        target: { type: "document" as const, id: draftDn.document.id },
      };
    }
    if (allDelivered) {
      return {
        kind: "done" as const,
        label: "ส่งครบแล้ว",
        badge: sentCount > 0 ? `· มี ${sentCount} ฉบับ` : null,
        disabled: true,
        target: null,
      };
    }
    return {
      kind: "open_form" as const,
      label: "ออกใบส่งของ",
      badge: sentCount > 0 ? `· มี ${sentCount} ฉบับ` : null,
      disabled: false,
      target: { type: "form" as const, quotationId: latestQuotation.document.id },
    };
  }, [latestQuotation, nonVoidedDocs, deliveryProgress]);
  const title = deal?.title || customer?.name || "งานขาย";
  const isOverdue = nextStepPlan.isOverdue;
  const workflow = nextStepPlan.stage;
  const lifecyclePosition =
    workflow.phase === "done"
      ? DEAL_PHASE_ORDER.length
      : DEAL_PHASE_ORDER.indexOf(workflow.phase) + 1;
  const docByPhase = useMemo(() => {
    const map = new Map<DealPhase, Document>();
    for (const item of nonVoidedDocs) {
      const doc = item.document;
      const phase: DealPhase | null =
        doc.doc_type === "quotation"
          ? "quote"
          : doc.doc_type === "delivery_note"
            ? "deliver"
            : doc.doc_type === "invoice"
              ? "invoice"
              : ["billing_note", "receipt", "credit_note", "debit_note"].includes(doc.doc_type)
                ? "collect"
                : null;
      if (phase) map.set(phase, doc);
    }
    const closingDoc =
      [...nonVoidedDocs].reverse().find((item) => item.document.doc_type === "receipt")?.document ??
      [...nonVoidedDocs].reverse().find((item) => item.document.status === "paid")?.document ??
      map.get("collect") ??
      map.get("invoice");
    if (closingDoc) map.set("done", closingDoc);
    return map;
  }, [nonVoidedDocs]);
  const amountLabel =
    amountDoc?.document.doc_type === "billing_note"
      ? "ยอดที่ต้องรับ"
      : amountDoc?.document.doc_type === "invoice"
        ? "ยอดในใบแจ้งหนี้"
        : amountDoc?.document.doc_type === "receipt"
          ? "ยอดที่รับแล้ว"
          : "ยอดในใบเสนอราคา";

  // The invoices still waiting to be paid — the list the billing note would
  // offer: the sent invoices that are not already in a billing note (the
  // billing-note form skips the locked and the voided-linked ones the same
  // way).
  const unpaidInvoices = useMemo(() => {
    const lockedByNonVoidedBillingNote = new Set<string>();
    for (const item of docsWithMeta) {
      const note = item.document;
      if (note.doc_type !== "billing_note" || note.status === "voided") continue;
      for (const link of item.billing_invoices) {
        if (link.invoice_id) lockedByNonVoidedBillingNote.add(link.invoice_id);
      }
    }
    for (const heldId of billingRefs.heldInvoiceIds) {
      lockedByNonVoidedBillingNote.add(heldId);
    }
    return docsWithMeta
      .map((item) => item.document)
      .filter(
        (doc) =>
          doc.doc_type === "invoice" &&
          (doc.status === "sent" || doc.status === "overdue") &&
          !lockedByNonVoidedBillingNote.has(doc.id),
      );
  }, [docsWithMeta, billingRefs.heldInvoiceIds]);

  const unpaidInvoicesFacts = useMemo(() => {
    if (unpaidInvoices.length === 0) return undefined;
    const total = unpaidInvoices.reduce((sum, doc) => sum + (doc.total_amount || 0), 0);
    return `${unpaidInvoices.length} ใบแจ้งหนี้ค้างชำระ · ฿${formatCurrency(total)}`;
  }, [unpaidInvoices]);

  const mainAction: MainAction = useMemo(() => {
    if (nextStepPlan.isDone) return { type: "done", label: "เสร็จสิ้น" };
    return nextStepPlan.primaryAction;
  }, [nextStepPlan.isDone, nextStepPlan.primaryAction]);

  const optionalAction: MainAction = nextStepPlan.secondaryAction;

  const actionHint = useMemo(() => {
    const hintDoc = nextStepPlan.primaryAction?.doc ?? activeDoc?.document ?? null;
    if (!hintDoc?.doc_number) return "";
    if (hintDoc.due_date) {
      return `ครบกำหนด ${docDate.date(hintDoc.due_date)} • ${hintDoc.doc_number}`;
    }
    return hintDoc.doc_number;
  }, [nextStepPlan.primaryAction, activeDoc, docDate]);

  /** One place that performs a next-step action — cards and buttons share it. */
  function runAction(action: Exclude<NonNullable<MainAction>, { type: "done" }>) {
    if (action.type === "send_draft") handleSendDraft(action.doc);
    if (action.type === "confirm_receipt") setConfirmingReceiptDoc(action.doc);
    if (action.type === "convert")
      createDocument("invoice_from_quotation", { quotationId: action.doc.id });
    if (action.type === "delivery_from_quote")
      createDocument("delivery_note_from_quotation", { quotationId: action.doc.id });
    if (action.type === "invoice_from_dns") {
      const dnIds = action.dnIds && action.dnIds.length > 0 ? action.dnIds : [action.doc.id];
      if (dnIds.length > 1) {
        createDocument("invoice_from_delivery_notes", { dnIds: dnIds.join(",") });
      } else {
        createDocument("invoice_from_delivery_notes", { dnId: dnIds[0] });
      }
    }
    if (action.type === "billing") createDocument("billing_note", { dealId });
    if (action.type === "collect") handleOpenPaymentModal(action.doc);
  }

  /** What each next step actually does — shown on its own card. */

  const iconForAction = (type: string) => {
    if (type === "delivery_from_quote") return Truck;
    if (type === "billing") return ReceiptText;
    if (type === "collect" || type === "confirm_receipt") return Wallet;
    if (type === "invoice_from_dns") return FileStack;
    return FileText;
  };

  /**
   * The next-step choice. Two options ⇒ cards ("this or that"); one ⇒ the
   * caller renders its normal primary button.
   *
   * Order is fixed by the workflow, not by which action is primary: the
   * invoice/billing path always reads first (left), the delivery/payment path
   * second (right) — so the pair does not flip once a delivery is recorded.
   */
  const nextStepOptions: NextStepOption[] = (() => {
    const build = (
      action: Exclude<NonNullable<MainAction>, { type: "done" }>,
      isNextStep: boolean,
    ): NextStepOption => {
      const secondaryCopy = isNextStep ? {} : getSecondaryActionCopy(action.variant);
      return {
        key: `${action.type}-${action.doc.id}`,
        label: action.label,
        // "collect" means two different things: recording payment against an
        // issued billing note (the full path — nothing skipped), or collecting
        // straight against an invoice (skips the billing note). The card must
        // say which one it is.
        description:
          action.type === "collect" && action.doc.doc_type === "billing_note"
            ? "บันทึกรับเงินตามใบวางบิล ระบบจะสร้างใบเสร็จให้โดยอัตโนมัติ"
            : (ACTION_DESCRIPTIONS[action.type] ?? ""),
        icon: iconForAction(action.type),
        // The next step is the app's primary blue; a semantic shortcut that
        // skips a step says which one it skips.
        tag: isNextStep ? NEXT_STEP_TAG : secondaryCopy.tag,
        consequence: isNextStep ? undefined : secondaryCopy.consequence,
        emphasis: isNextStep ? "primary" : undefined,
        // The billing note would cover every invoice still waiting to be paid.
        facts: action.type === "billing" ? unpaidInvoicesFacts : undefined,
        danger: "danger" in action && action.danger === true,
        loading: actionLoadingId === action.doc.id,
        onClick: () => runAction(action),
      };
    };

    if (!mainAction || mainAction.type === "done") return [];

    const entries: Array<{
      action: Exclude<NonNullable<MainAction>, { type: "done" }>;
      isNextStep: boolean;
      option: NextStepOption;
    }> = [{ action: mainAction, isNextStep: true, option: build(mainAction, true) }];
    if (optionalAction) {
      entries.push({
        action: optionalAction,
        isNextStep: false,
        option: build(optionalAction, false),
      });
    }

    // The operational path (delivery / payment) reads first, the paperwork
    // path (invoice / billing note) second. The sides follow the path, not
    // which action happens to be the next step, so the pair does not move
    // when the deal's state changes.
    const operationalSide = (type: string) =>
      type === "delivery_from_quote" || type === "collect";
    if (
      entries.length === 2 &&
      !operationalSide(entries[0].action.type) &&
      operationalSide(entries[1].action.type)
    ) {
      [entries[0], entries[1]] = [entries[1], entries[0]];
    }
    return entries.map((entry) => entry.option);
  })();

  // Active billing notes hold their linked invoices. Count those invoices
  // through the note (never alongside it); cross-deal holds arrive through the
  // workspace billing-ref map. Unlinked sent invoices stay counted.
  const billingCoveredInvoiceIds = useMemo(() => {
    const ids = new Set<string>(billingRefs.heldInvoiceIds);
    for (const item of docsWithMeta) {
      const note = item.document;
      if (note.doc_type !== "billing_note") continue;
      if (note.status === "draft" || note.status === "voided") continue;
      for (const link of item.billing_invoices) {
        if (link.invoice_id) ids.add(link.invoice_id);
      }
    }
    return ids;
  }, [docsWithMeta, billingRefs.heldInvoiceIds]);

  const financialSummary = useMemo(
    () =>
      computeDealFinancialSummary(
        nonVoidedDocs.map((item) => item.document),
        amountDoc?.document ?? null,
        { invoiceIdsInBillingNote: billingCoveredInvoiceIds },
      ),
    [amountDoc, nonVoidedDocs, billingCoveredInvoiceIds],
  );

  const financialSummaryBadge = getFinancialSummaryBadge(financialSummary);
  const financialSummaryBadgeClass =
    financialSummaryBadge.tone === "neutral"
      ? "bg-ink-50 text-ink-500"
      : financialSummaryBadge.tone === "warning"
        ? "bg-warning-soft text-warning-text"
        : financialSummaryBadge.tone === "info"
          ? "bg-primary-soft text-primary-deep"
          : "bg-success-soft text-success-text";

  const summaryStats = useMemo(() => {
    const stats = computeDealCompletionStats(
      nonVoidedDocs.map((item) => item.document),
      financialSummary,
    );
    const lastPaid = stats.lastPaid
      ? (nonVoidedDocs.find((item) => item.document.id === stats.lastPaid!.id) ?? null)
      : null;
    return {
      totalCollected: stats.totalCollected,
      lastPaid,
      docCount: stats.docCount,
    };
  }, [nonVoidedDocs, financialSummary]);

  const billedInBranchOption: NextStepOption | null = billingRefs.billedIn
    ? {
        key: "billed-in",
        label: billingRefs.billedIn.invoiceStatus === "paid" ? "ดูงานที่รวมบิล" : "ไปงานที่รวมบิล",
        description:
          billingRefs.billedIn.invoiceStatus === "paid"
            ? "งานนี้ชำระเงินในงานที่รวมบิลแล้ว — เปิดงานนั้นเพื่อดูใบเสร็จ"
            : billingRefs.billedIn.kind === "billing_note"
              ? "งานนี้อยู่ในใบวางบิลของงานขายอื่น — ติดตามการรับเงินที่นั่น"
              : "งานนี้ถูกรวมออกบิลในงานขายอื่น — ติดตามการรับเงินที่นั่น",
        icon: ExternalLink,
        tag: billingRefs.billedIn.invoiceStatus === "paid" ? "ชำระแล้ว" : "ติดตาม",
        emphasis: "primary",
        onClick: () => navigate(`/deals/${billingRefs.billedIn!.dealId}`),
      }
    : null;

  // Billed-in deals collect in the other deal. The branch replaces the next
  // step only when there is no local pending obligation; a multi-document
  // source deal keeps its local next step and reaches the billing deal from
  // the banners above.
  const showBilledInBranch =
    Boolean(billingRefs.billedIn) && (!mainAction || mainAction.type === "done");

  const displayWorkflow = useMemo(
    () =>
      showBilledInBranch && billingRefs.billedIn
        ? {
            ...workflow,
            stageLabel: "รวมบิลในงานอื่น",
            stageHint: `ติดตามที่ ${billingRefs.billedIn.dealNumber || billingRefs.billedIn.invoiceNumber || "งานขายอื่น"}`,
          }
        : workflow,
    [showBilledInBranch, billingRefs.billedIn, workflow],
  );

  // First-run teaching: show the draft → sent → paid model only while the
  // deal has never progressed past drafts. Hides on its own afterwards.
  const showConceptStrip =
    !allDone && nonVoidedDocs.every((item) => item.document.status === "draft");

  if (authLoading || loading) {
    return (
      <AppShell title="งานขาย" showBack>
        <div className="space-y-3 animate-pulse">
          <div className="h-16 rounded-card bg-line-faint" />
          <div className="h-44 rounded-card bg-line-faint" />
          <div className="h-72 rounded-card bg-line-faint" />
          <div className="h-24 rounded-card bg-line-faint" />
        </div>
      </AppShell>
    );
  }

  if (!deal) {
    return (
      <AppShell title="งานขาย" showBack>
        {loadError ? (
          <div className="space-y-3 py-10 text-center">
            <p className="text-body font-medium text-danger-text">โหลดงานขายไม่สำเร็จ</p>
            <p className="text-label text-ink-500">{loadError}</p>
            <Button
              variant="secondary"
              onClick={() => {
                setLoadError(null);
                setLoading(true);
                fetchDealData();
              }}
            >
              ลองอีกครั้ง
            </Button>
          </div>
        ) : (
          <EmptyState
            title="ไม่พบข้อมูลงานขายนี้"
            description="งานขายนี้อาจถูกลบหรือคุณไม่มีสิทธิ์เข้าถึง"
          />
        )}
      </AppShell>
    );
  }

  return (
    <AppShell
      title={title}
      showBack
      typeScale="large"
      action={
        <div className="flex shrink-0 items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={nonVoidedDocs.length === 0}
            onClick={() => {
              if (nonVoidedDocs.length === 1) {
                handleOpenPreview(nonVoidedDocs[0].document);
              } else if (nonVoidedDocs.length > 1) {
                setShowDocList(true);
              }
            }}
          >
            <Printer size={14} className="mr-1" />
            พิมพ์เอกสาร
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setCloneChooserOpen(true)}>
            <Copy size={14} className="mr-1" />
            งานขายใหม่
          </Button>
        </div>
      }
    >
      <div className="flex flex-col space-y-3">
        <DealHeader
          model={{
            deal,
            customer,
            title,
            itemSummary,
            workflow: displayWorkflow,
            isOverdue,
            overdueDueDate: nextStepPlan.overdueDocument?.due_date ?? null,
            amount: amountDoc ? getDocumentAmount(amountDoc.document) : 0,
            amountLabel,
            billingRefs,
            nonVoidedDocs,
            allDone,
            permissions,
          }}
          stageOverrideBusy={stageOverrideBusy}
          customerPickerLoading={pickerLoading}
          onOpenSummary={() => setSummaryOpen(true)}
          onChangeCustomer={() => void openCustomerPicker()}
          onSetManualStage={handleSetManualStage}
        />
        <TabList
          idPrefix="deal-tab"
          ariaLabel="ส่วนของงานขาย"
          value={activeTab}
          onChange={setActiveTab}
          tabs={[
            { value: "main", label: "เอกสาร" },
            {
              value: "activity",
              label: activities.length > 0 ? `กิจกรรม (${activities.length})` : "กิจกรรม",
            },
          ]}
        />

        {activeTab === "main" ? (
          <div
            role="tabpanel"
            id="deal-tabpanel-main"
            aria-labelledby="deal-tab-main"
            className="space-y-3"
          >
            <Card>
              <div className="mb-4 flex items-center justify-between gap-3">
                <div className="text-label font-semibold text-ink-500">ขั้นตอน</div>
                <div className="text-label text-ink-400">
                  {lifecyclePosition}/{DEAL_PHASE_ORDER.length}
                </div>
              </div>
              {billingRefs.billedIn ? (
                <div className="mb-3 flex flex-wrap items-center gap-2 rounded-control border border-primary-border bg-primary-soft px-3 py-2 text-label text-primary-deep">
                  <FileStack className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    งานนี้รวมบิลในงานขาย{" "}
                    <button
                      type="button"
                      onClick={() => navigate(`/deals/${billingRefs.billedIn!.dealId}`)}
                      className="font-semibold hover:underline"
                    >
                      {billingRefs.billedIn.dealNumber ||
                        billingRefs.billedIn.invoiceNumber ||
                        "งานขายอื่น"}
                    </button>{" "}
                    · {invoicePaymentLabel(billingRefs.billedIn.invoiceStatus)}
                  </span>
                </div>
              ) : null}
              {showConceptStrip ? <DealConceptStrip /> : null}
              <DealLifecycle
                phase={workflow.phase}
                skipped={workflow.skipped}
                canSelect={(phase) => docByPhase.has(phase)}
                onSelect={(phase) => {
                  const doc = docByPhase.get(phase);
                  if (doc) navigate(`/documents/${doc.id}`);
                }}
              />{" "}
              <div className="mt-4">
                {billedInBranchOption && showBilledInBranch ? (
                  <NextStepPanel options={[billedInBranchOption]} />
                ) : mainAction && mainAction.type !== "done" ? (
                  <>
                    {actionHint ? (
                      <div
                        className={`mb-2 flex items-center gap-1.5 text-label ${isOverdue ? "text-danger-text" : "text-ink-500"}`}
                      >
                        <Clock className="h-3.5 w-3.5 shrink-0" />
                        <span>{actionHint}</span>
                      </div>
                    ) : null}
                    <NextStepPanel options={nextStepOptions} />
                    {activeDoc?.document.status === "draft" && (
                      <Button
                        variant="secondary"
                        className="mt-2 w-full justify-center py-3 text-body"
                        onClick={handleCurrentDocAction}
                      >
                        แก้ไขฉบับร่าง
                      </Button>
                    )}
                  </>
                ) : mainAction?.type === "done" ? null : nonVoidedDocs.length === 0 ? (
                  <div className="rounded-control bg-paper-field px-3 py-2 text-center">
                    <div className="text-label leading-5 text-ink-600">
                      เอกสารทั้งหมดถูกยกเลิกแล้ว — ออกเอกสารใหม่เพื่อเริ่มงานต่อ
                    </div>
                    {canSendDocumentType(permissions, "quotation") && (
                      <Button
                        variant="secondary"
                        className="mt-2 w-full justify-center"
                        onClick={() => createDocument("quotation", { dealId })}
                      >
                        ออกใบเสนอราคาใหม่
                      </Button>
                    )}
                  </div>
                ) : (
                  <div className="rounded-control bg-paper-field px-3 py-2 text-center text-label leading-5 text-ink-600">
                    {activeDoc && !allDone
                      ? "รอผู้จัดการดำเนินการต่อ เอกสารนี้ถูกบันทึกเป็นฉบับร่างแล้ว"
                      : "ไม่มีการดำเนินการที่ต้องทำตอนนี้"}
                  </div>
                )}
              </div>
            </Card>
            {!allDone &&
              (() => {
                const pendingDrafts = docsWithMeta.filter(
                  (item) => item.document.status === "draft",
                );
                if (pendingDrafts.length === 0) return null;
                return (
                  <Card className="border-warning-border bg-warning-soft">
                    <div className="flex items-start gap-3">
                      <FileText className="mt-0.5 h-4 w-4 shrink-0 text-warning-text" />
                      <div className="min-w-0 flex-1">
                        <div className="text-body font-semibold text-warning-text">
                          มีฉบับร่างค้าง {pendingDrafts.length} รายการ
                        </div>
                        <p className="mt-1 text-label leading-5 text-warning-text">
                          ฉบับร่างจะทำให้งานขายยังไม่ปิด — เปิดส่งต่อ หรือลบออกหากไม่ต้องใช้
                        </p>
                        <div className="mt-2 space-y-1">
                          {pendingDrafts.map((item) => (
                            <button
                              key={item.document.id}
                              type="button"
                              onClick={() => navigate(`/documents/${item.document.id}`)}
                              className="block w-full rounded-control border border-warning-border bg-white px-3 py-2 text-left text-label font-medium text-ink-900 transition-colors hover:bg-warning-soft"
                            >
                              {DOC_TYPE_LABELS[item.document.doc_type]?.th ||
                                item.document.doc_type}
                              {item.document.doc_number ? ` · ${item.document.doc_number}` : ""}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </Card>
                );
              })()}
            {allDone && summaryStats && (
              <Card className="border-success-border bg-success-soft">
                <div className="flex items-start gap-3">
                  <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success-text" />
                  <div className="min-w-0 flex-1">
                    <div className="text-body font-semibold text-success-text">งานขายเสร็จสิ้น</div>
                    <div className="mt-1 space-y-0.5 text-label leading-5 text-success-text">
                      <div>รับเงินแล้ว ฿{formatCurrency(summaryStats.totalCollected)}</div>
                      {summaryStats.lastPaid && (
                        <div>
                          ชำระเมื่อ{" "}
                          {docDate.date(
                            summaryStats.lastPaid.document.paid_at ||
                              summaryStats.lastPaid.document.issue_date,
                          )}
                          {summaryStats.lastPaid.document.payment_method && (
                            <>
                              {" "}
                              •{" "}
                              {PAYMENT_METHOD_LABELS[summaryStats.lastPaid.document.payment_method]}
                            </>
                          )}
                        </div>
                      )}
                      <div>{summaryStats.docCount} เอกสาร</div>
                    </div>
                  </div>
                </div>
                {availableCloneTypes.length > 0 && (
                  <div className="mt-3 border-t border-success-border pt-3">
                    <Button
                      variant="secondary"
                      className="w-full justify-center"
                      onClick={() => setCloneChooserOpen(true)}
                    >
                      <Copy className="mr-1.5 h-4 w-4" />
                      สร้างงานขายเหมือนงานนี้
                    </Button>
                  </div>
                )}
              </Card>
            )}
            {deliveryProgress && (
              <Card
                className={` ${deliveryProgress.hasOverDelivery ? "border-warning-border bg-warning-soft" : ""}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <PackageCheck className="h-4 w-4 text-accent-teal" />
                      <div className="text-body font-semibold text-ink-900">
                        ความคืบหน้าการส่งของจากใบเสนอราคา
                      </div>
                    </div>
                    <div className="mt-1 text-label leading-5 text-ink-500">
                      {deliveryProgress.quotation.doc_number || "ใบเสนอราคา"} • ส่งแล้ว{" "}
                      {formatQty(deliveryProgress.totalDelivered)} / เสนอราคา{" "}
                      {formatQty(deliveryProgress.totalQuoted)}
                      {deliveryProgress.totalPending > 0
                        ? ` • ร่างค้าง ${formatQty(deliveryProgress.totalPending)}`
                        : ""}
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-1 text-label font-medium ${allDone ? "bg-paid-bg text-paid-text" : deliveryProgress.allDelivered ? "bg-success-soft text-success-text" : deliveryProgress.hasOverDelivery ? "bg-warning-soft text-warning-text" : "bg-primary-soft text-primary-deep"}`}
                  >
                    {allDone
                      ? "ชำระแล้ว"
                      : deliveryProgress.allDelivered
                        ? "ส่งครบแล้ว"
                        : deliveryProgress.hasOverDelivery
                          ? "มีส่งเกิน"
                          : "กำลังส่ง"}
                  </span>
                </div>

                <div className="mt-3 space-y-2">
                  {deliveryProgress.rows.slice(0, 4).map((row) => (
                    <div
                      key={row.line.id}
                      className="rounded-control border border-white/70 bg-white/70 px-3 py-2"
                    >
                      <div className="flex items-start justify-between gap-3 text-label">
                        <div className="min-w-0">
                          <div className="truncate font-medium text-ink-900">
                            {row.line.item_name}
                          </div>
                          <div className="mt-0.5 text-ink-500">
                            ส่งแล้ว {formatQty(row.delivered)} / {formatQty(row.line.quantity)}{" "}
                            {row.line.unit}
                            {row.pending > 0 ? ` • ร่างค้าง ${formatQty(row.pending)}` : ""}
                          </div>
                        </div>
                        <div
                          className={`shrink-0 text-right font-medium ${row.remaining < 0 ? "text-warning-text" : "text-ink-700"}`}
                        >
                          คงเหลือ {formatQty(row.remaining)} {row.line.unit}
                        </div>
                      </div>
                    </div>
                  ))}
                  {deliveryProgress.rows.length > 4 && (
                    <div className="text-center text-label text-ink-500">
                      และอีก {deliveryProgress.rows.length - 4} รายการ
                    </div>
                  )}
                </div>

                {allDone && !deliveryProgress.allDelivered && (
                  <p className="mt-2 text-label leading-4 text-ink-400">
                    ชำระแล้ว — จำนวนที่เหลือเป็นเพียงบันทึกการส่ง ระบบจะไม่ออกเอกสารเพิ่มจากส่วนนี้
                    (หากบันทึกจำนวนผิด ให้ยกเลิกใบส่งของแล้วออกฉบับใหม่)
                  </p>
                )}

                {!allDone && dnAction && (
                  <div className="mt-3 grid gap-2">
                    <Button
                      variant="secondary"
                      tone={dnAction.disabled ? "slate" : "teal"}
                      disabled={dnAction.disabled}
                      className="w-full justify-center"
                      onClick={() => {
                        if (dnAction.disabled || !dnAction.target) return;
                        if (dnAction.target.type === "form") {
                          createDocument("delivery_note_from_quotation", {
                            quotationId: dnAction.target.quotationId,
                          });
                        } else {
                          navigate(`/documents/${dnAction.target.id}`);
                        }
                      }}
                    >
                      {dnAction.label}
                      {dnAction.badge && (
                        <span
                          className={`ml-2 inline-flex items-center rounded-full px-2 py-0.5 text-label font-medium ${dnAction.disabled ? "bg-white/70 text-ink-500" : "bg-white/70 text-accent-teal"}`}
                        >
                          {dnAction.badge}
                        </span>
                      )}
                    </Button>
                  </div>
                )}
              </Card>
            )}
            <FinancialSummaryCard summary={financialSummary}>
              <div
                className={`rounded-full px-2.5 py-1 text-label font-medium ${financialSummaryBadgeClass}`}
              >
                {financialSummaryBadge.label}
              </div>
            </FinancialSummaryCard>
            <DealDocumentHistory
              items={historyDocs}
              voidedDocs={voidedDocs}
              docsWithMeta={docsWithMeta}
              activeDocId={activeDoc?.document.id}
              onOpenPreview={handleOpenPreview}
            />
            <DealManagementCard
              activeDoc={activeDoc}
              allDone={allDone}
              hasPaidDocs={hasPaidDocs}
              canUnlinkInvoices={canUnlinkBillingNoteInvoices({
                docType: activeDoc?.document.doc_type ?? "",
                status: activeDoc?.document.status ?? "",
                hasActiveLinks: unlinkSafety.hasActiveBillingLinks,
                linkedInvoiceStatuses: unlinkSafety.linkedInvoiceStatuses,
                hasActiveReceipt: unlinkSafety.hasActiveReceipt,
              })}
              canUnlinkDeliveryNotes={canUnlinkInvoiceDeliveryNotes({
                docType: activeDoc?.document.doc_type ?? "",
                status: activeDoc?.document.status ?? "",
                hasActiveDnLinks: unlinkSafety.hasActiveDnLinks,
                hasActiveReceipt: unlinkSafety.hasActiveReceipt,
                hasActiveBillingNoteLink: unlinkSafety.hasActiveBillingLinks,
              })}
              unlinkingInvoices={unlinkingInvoices}
              permissions={permissions}
              isDevMode={isDevMode}
              docNumberOverride={docNumberOverride}
              onDocNumberChange={setDocNumberOverride}
              onPrimaryAction={handleCurrentDocAction}
              onUnlinkInvoices={handleUnlinkAllInvoices}
              onUnlinkDeliveryNotes={handleUnlinkAllDeliveryNotes}
              onCreateCreditNote={handleCreateCreditNote}
              onCreateDebitNote={() => createDocument("debit_note", { dealId })}
              onDevDelete={() => setRevertConfirmOpen(true)}
            />
          </div>
        ) : (
          <div
            role="tabpanel"
            id="deal-tabpanel-activity"
            aria-labelledby="deal-tab-activity"
            className="space-y-3"
          >
            {activities.length === 0 && (
              <Card>
                <EmptyState
                  title="ยังไม่มีความเคลื่อนไหว"
                  description="กิจกรรมทั้งหมดในงานขายนี้จะแสดงที่นี่"
                />
              </Card>
            )}
            {activities.length > 0 && (
              <Card>
                <div className="mb-3 flex items-center gap-2">
                  <Clock className="h-4 w-4 text-ink-400" />
                  <div>
                    <div className="text-label font-semibold text-ink-500">ประวัติการดำเนินงาน</div>
                    <div className="mt-0.5 text-label text-ink-500">
                      ใครทำอะไรกับงานขายนี้และเมื่อไหร่
                    </div>
                  </div>
                </div>
                <div className="space-y-3">
                  {(showAllActivities ? activities : activities.slice(0, 5)).map((activity) => {
                    const amount = activity.metadata?.amount;
                    return (
                      <div key={activity.id} className="flex gap-3">
                        <div className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            <span className="text-label font-medium text-ink-900">
                              {activity.description}
                            </span>
                            <span className="text-label text-ink-400">
                              {activityDateTime(activity.created_at)}
                            </span>
                          </div>
                          {activity.metadata?.status === "voided" &&
                          (activity.metadata?.voided_reason || "").trim() ? (
                            <div className="mt-1 text-label text-danger-text">
                              เหตุผล: {(activity.metadata?.voided_reason || "").trim()}
                            </div>
                          ) : null}
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-label text-ink-500">
                            <span>
                              {activity.actor_name} · {activity.actor_role}
                            </span>
                            {activity.metadata?.doc_type && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-paper-field px-2 py-0.5 text-label font-medium text-ink-600">
                                {DOC_TYPE_LABELS[activity.metadata.doc_type as DocumentType]?.th ||
                                  activity.metadata.doc_type}
                                {activity.metadata.doc_number
                                  ? ` · ${activity.metadata.doc_number}`
                                  : ""}
                              </span>
                            )}
                            {typeof amount === "number" ? ` · ฿${formatCurrency(amount)}` : ""}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                {activities.length > 5 && (
                  <button
                    type="button"
                    onClick={() => setShowAllActivities((v) => !v)}
                    className="mt-3 inline-flex items-center gap-1 text-label font-medium text-primary hover:text-primary-700"
                  >
                    {showAllActivities ? (
                      <>
                        <ChevronUp className="h-3.5 w-3.5" />
                        แสดงน้อยลง
                      </>
                    ) : (
                      <>
                        <ChevronDown className="h-3.5 w-3.5" />
                        ดูเพิ่มเติม ({activities.length - 5} รายการ)
                      </>
                    )}
                  </button>
                )}
              </Card>
            )}

            {dealId && userId && (
              <DealNotes
                dealId={dealId}
                userId={userId}
                authorName={userEmail.split("@")[0] || "คุณ"}
                authorRole={workspaceRole || "owner"}
              />
            )}
          </div>
        )}
      </div>

      <Modal
        open={!!sendConfirmDoc}
        onClose={() => setSendConfirmDoc(null)}
        title="ยืนยันการส่งเอกสาร"
      >
        {sendConfirmDoc && (
          <div className="space-y-4">
            <div className="rounded-control border border-warning-border bg-warning-soft px-3 py-2 text-label leading-5 text-warning-text">
              <span className="font-semibold">{sendConfirmDoc.doc_number || "เอกสาร"}</span>{" "}
              จะถูกล็อคหลังส่ง หากผิดต้องยกเลิกและออกใหม่
            </div>
            <p className="text-body text-ink-600">ยืนยันส่งเอกสารนี้ให้ลูกค้าหรือไม่?</p>
            <div className="flex gap-2 justify-end">
              <Button variant="secondary" onClick={() => setSendConfirmDoc(null)}>
                ยกเลิก
              </Button>
              <Button
                onClick={async () => {
                  const target = sendConfirmDoc;
                  setSendConfirmDoc(null);
                  await performSend(target);
                }}
                loading={actionLoadingId === sendConfirmDoc.id}
              >
                ส่งเอกสาร
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={showDocList} onClose={() => setShowDocList(false)} title="เลือกเอกสาร">
        <div className="divide-y divide-line-faint">
          {nonVoidedDocs.map((item) => {
            const doc = item.document;
            return (
              <button
                key={doc.id}
                type="button"
                onClick={() => {
                  handleOpenPreview(doc);
                  setShowDocList(false);
                }}
                className="w-full flex items-center justify-between gap-2 px-3 py-2.5 hover:bg-paper-field transition-colors text-left"
              >
                <div className="min-w-0">
                  <div className="text-body font-medium text-ink-900">
                    {documentTypeLabel(doc.doc_type, doc.vat_registered).thai}
                  </div>
                  <div className="text-label text-ink-500">
                    {doc.doc_number || "ยังไม่มีเลขเอกสาร"} · {docDate.date(doc.issue_date)}
                  </div>
                </div>
                <ExternalLink size={14} className="shrink-0 text-ink-300" />
              </button>
            );
          })}
        </div>
      </Modal>

      <Modal
        open={cloneChooserOpen}
        onClose={() => setCloneChooserOpen(false)}
        title="สร้างงานขายเหมือนงานนี้"
      >
        <div className="space-y-2">
          <p className="text-body text-ink-600">
            เลือกเอกสารที่ต้องการคัดลอกรายการจาก ระบบจะสร้างงานขายใหม่พร้อมฉบับร่างให้แก้ไข
          </p>
          {availableCloneTypes.map(({ type, label }) => (
            <Button
              key={type}
              variant="secondary"
              className="w-full justify-center"
              loading={copyingDeal}
              onClick={() => handleCopyDeal(type)}
            >
              เริ่มจาก{label}
            </Button>
          ))}
        </div>
      </Modal>

      <Modal
        open={voidModalOpen}
        onClose={() => setVoidModalOpen(false)}
        title={voidAndRecreate ? "แก้ไขโดยออกฉบับใหม่" : "ยกเลิกเอกสาร"}
      >
        <div className="space-y-3">
          {voidDocument && (
            <div className="rounded-control border border-line bg-paper-field px-3 py-2 text-body text-ink-700">
              เอกสารเดิม:{" "}
              <span className="font-semibold text-ink-900">
                {voidDocument.doc_number ||
                  documentTypeLabel(voidDocument.doc_type, voidDocument.vat_registered).thai}
              </span>
            </div>
          )}
          <p className="text-body text-ink-600">
            {voidAndRecreate
              ? "ระบบจะเก็บเอกสารเดิมไว้เป็นประวัติ และสร้างฉบับใหม่ให้แก้ไข โดยฉบับใหม่จะใช้เลขที่เอกสารใหม่"
              : "คุณแน่ใจว่าต้องการยกเลิกเอกสารนี้? สินค้าจะถูกคืนสต็อก"}
          </p>
          {voidAndRecreate && voidDocument && voidDocument.doc_type === "invoice" && (
            <div className="rounded-control border border-warning-border bg-warning-soft px-3 py-2 text-label leading-5 text-warning-text">
              หากเอกสารนี้ผูกกับใบวางบิล ใบเสร็จ หรือใบส่งของ
              ระบบจะปลดสถานะที่เกี่ยวข้องตามกฎการยกเลิกเดิม และเก็บประวัติไว้ตรวจสอบย้อนหลัง
            </div>
          )}
          <Input
            label="เหตุผลการยกเลิก"
            value={voidReason}
            onChange={(e) => setVoidReason(e.target.value)}
            placeholder={voidAndRecreate ? "เช่น ลูกค้าขอปรับยอด / ออกผิดรายละเอียด" : "ไม่บังคับ"}
            required={voidAndRecreate}
          />
          <div className="flex gap-2">
            {voidAndRecreate ? (
              <>
                <Button
                  variant="secondary"
                  className="flex-1"
                  onClick={() => setVoidAndRecreate(false)}
                >
                  ยกเลิกอย่างเดียว
                </Button>
                <Button
                  variant="primary"
                  className="flex-1"
                  onClick={handleConfirmVoid}
                  loading={voiding}
                >
                  {voiding ? "กำลังยกเลิก..." : "แก้ไขโดยออกฉบับใหม่"}
                </Button>
              </>
            ) : (
              <>
                <Button
                  variant="secondary"
                  className="flex-1"
                  onClick={() => {
                    setVoidModalOpen(false);
                  }}
                >
                  ปิด
                </Button>
                <Button
                  variant="danger"
                  className="flex-1"
                  onClick={handleConfirmVoid}
                  loading={voiding}
                >
                  {voiding ? "กำลังยกเลิก..." : "ยืนยันการยกเลิก"}
                </Button>
              </>
            )}
          </div>
        </div>
      </Modal>

      <Modal
        open={!!unlinkDnConfirm}
        onClose={() => {
          if (!unlinkingDn) setUnlinkDnConfirm(null);
        }}
        title="แยกใบส่งของออกจากใบแจ้งหนี้"
      >
        {unlinkDnConfirm && (
          <div className="space-y-3">
            <div className="rounded-control border border-warning-border bg-warning-soft px-3 py-2 text-label leading-5 text-warning-text">
              <span className="font-semibold">{unlinkDnConfirm.invoiceNo}</span>{" "}
              จะถูกยกเลิกและเก็บไว้เป็นประวัติ ใบส่งของ {unlinkDnConfirm.dns.length}{" "}
              ใบจะถูกแยกออกและกลับไปออกบิลใหม่ได้ทันที ระบบจะคืนสต็อกจากใบแจ้งหนี้ (ถ้ามี)
              และปรับสถานะเอกสารต้นทางให้อัตโนมัติ
            </div>
            <ul className="divide-y divide-line-faint rounded-control border border-line">
              {unlinkDnConfirm.dns.map((dn) => (
                <li key={dn.id} className="px-3 py-2 text-body text-ink-700">
                  ใบส่งของ <span className="font-medium text-ink-900">{dn.no}</span>
                </li>
              ))}
            </ul>
            <p className="text-body text-ink-600">
              ยืนยันแยกใบส่งของเหล่านี้ออกจากใบแจ้งหนี้หรือไม่?
            </p>
            <div className="flex gap-2">
              <Button
                variant="secondary"
                className="flex-1"
                onClick={() => setUnlinkDnConfirm(null)}
                disabled={unlinkingDn}
              >
                ยกเลิก
              </Button>
              <Button
                variant="danger"
                className="flex-1"
                onClick={handleConfirmUnlinkDeliveryNotes}
                loading={unlinkingDn}
              >
                {unlinkingDn ? "กำลังแยก..." : "ยืนยันการแยก"}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {payDocument && (
        <PaymentModal
          open={paymentModalOpen}
          onClose={() => {
            setPaymentModalOpen(false);
            setPayDocument(null);
            setEditingDraftReceipt(null);
          }}
          sourceDoc={payDocument}
          draftReceipt={editingDraftReceipt}
          dealId={dealId}
          businessToday={businessToday}
          onSaved={() => {
            setPayDocument(null);
            setEditingDraftReceipt(null);
            fetchDealData();
          }}
        />
      )}

      <Modal
        open={!!confirmingReceiptDoc}
        onClose={() => setConfirmingReceiptDoc(null)}
        title="ยืนยันการรับเงิน"
      >
        {confirmingReceiptDoc && (
          <div className="space-y-4">
            <div className="rounded-control bg-paper-field border border-card-border px-4 py-3 text-body space-y-2">
              <div className="flex justify-between gap-3">
                <span className="text-ink-500">ใบเสร็จ</span>
                <span className="font-medium">{confirmingReceiptDoc.doc_number || "-"}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-ink-500">วันที่รับเงิน</span>
                <span>{docDate.date(confirmingReceiptDoc.issue_date)}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-ink-500">ยอดรับสุทธิ</span>
                <span className="font-semibold">
                  ฿{formatCurrency(confirmingReceiptDoc.net_payable)}
                </span>
              </div>
            </div>
            <p className="text-label leading-5 text-ink-500">
              ยืนยันแล้วระบบจะบันทึกยอดรับเงิน ปรับสถานะเอกสารอ้างอิงเป็นชำระแล้ว
              และนับเป็นรายได้ของงวดนี้
            </p>
            <div className="flex gap-2 justify-end">
              <Button variant="secondary" onClick={() => setConfirmingReceiptDoc(null)}>
                ยกเลิก
              </Button>
              <Button onClick={handleConfirmDraftReceipt} loading={paying}>
                ยืนยันการรับเงิน
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <DealSummarySheet
        open={summaryOpen}
        onClose={() => setSummaryOpen(false)}
        dealNumber={(deal as any)?.deal_number || null}
        customerName={customer?.name}
        documents={docsWithMeta.map((item) => item.document)}
        activities={activities}
        fallbackSource={amountDoc?.document ?? null}
        invoiceIdsInBillingNote={billingCoveredInvoiceIds}
      />
      <Modal
        open={revertConfirmOpen}
        onClose={() => setRevertConfirmOpen(false)}
        title="ยืนยันการลบงานขาย (Dev)"
      >
        <div className="space-y-4">
          <div className="rounded-control border border-danger-border bg-danger-soft px-3 py-2.5 text-body text-danger-text">
            การดำเนินการนี้จะลบงานขายนี้<strong>อย่างถาวร</strong> รวมถึง:
            <ul className="mt-1.5 list-disc pl-5 text-label space-y-0.5">
              <li>ยกเลิกเอกสารทุกฉบับ (คืนสต็อกหากมีการตัด)</li>
              <li>ลบเอกสารและรายการสินค้าทั้งหมด</li>
              <li>ลบงานขายนี้จากระบบ</li>
            </ul>
          </div>
          <p className="text-label text-ink-500">เฉพาะ Dev mode เท่านั้น ไม่สามารถกู้คืนได้</p>
          <div className="flex gap-2 justify-end">
            <Button variant="secondary" onClick={() => setRevertConfirmOpen(false)}>
              ยกเลิก
            </Button>
            <Button
              variant="danger"
              onClick={handleRevertDeal}
              disabled={reverting}
              loading={reverting}
            >
              {reverting ? "กำลังลบ..." : "ลบงานขายนี้"}
            </Button>
          </div>
        </div>
      </Modal>
      <CustomerPickerModal
        open={customerPickerOpen}
        customers={pickerCustomers ?? []}
        selectedCustomerId={deal?.customer_id ?? null}
        onSelect={(selected) => setPendingCustomer(selected)}
        onClose={() => setCustomerPickerOpen(false)}
        onCreate={addPickerCustomer}
      />

      <Modal
        open={pendingCustomer !== null}
        onClose={() => setPendingCustomer(null)}
        title="ยืนยันการเปลี่ยนลูกค้า"
      >
        {pendingCustomer && deal && (
          <div className="space-y-4">
            {customerLockingDocs.length > 0 ? (
              <div className="rounded-control border border-danger-border bg-danger-soft px-3 py-2.5 text-body text-danger-text">
                ไม่สามารถเปลี่ยนลูกค้าได้ เพราะมีเอกสารที่ออกแล้วผูกกับลูกค้าเดิม:
                <ul className="mt-1.5 list-disc pl-5 text-label space-y-0.5">
                  {customerLockingDocs.slice(0, 5).map((doc) => (
                    <li key={doc.id}>
                      {DOC_TYPE_LABELS[doc.doc_type]?.th || doc.doc_type} {doc.doc_number || ""} (
                      {STATUS_LABELS[doc.status] || doc.status})
                    </li>
                  ))}
                  {customerLockingDocs.length > 5 && (
                    <li>และอีก {customerLockingDocs.length - 5} ฉบับ</li>
                  )}
                </ul>
                <div className="mt-1.5">ต้องยกเลิกเอกสารเหล่านี้ก่อน จึงจะเปลี่ยนลูกค้าได้</div>
              </div>
            ) : (
              <>
                <div className="flex items-center gap-2 text-body text-ink-700">
                  <span className="font-medium">{customer?.name}</span>
                  <span className="text-ink-400">→</span>
                  <span className="font-medium text-primary">{pendingCustomer.name}</span>
                </div>
                <ul className="rounded-control border border-card-border bg-paper-tint px-3 py-2.5 text-label text-ink-600 space-y-1">
                  <li>ข้อมูลงาน โน้ต และกิจกรรมทั้งหมดจะยังอยู่ครบ</li>
                  <li>
                    {draftDocCount > 0
                      ? `เอกสารฉบับร่าง ${draftDocCount} ฉบับจะย้ายไปที่ลูกค้าใหม่`
                      : "ไม่มีเอกสารฉบับร่างที่ต้องย้าย"}
                  </li>
                  {sentQuotations.length > 0 && (
                    <li className="text-warning-text">
                      ใบเสนอราคาที่ส่งแล้ว {sentQuotations.length} ฉบับจะยังผูกกับลูกค้าเดิม —
                      หากส่งให้ลูกค้าผิดตัว ควรยกเลิกแล้วออกใหม่
                    </li>
                  )}
                </ul>
              </>
            )}
            <div className="flex gap-2 justify-end">
              <Button variant="secondary" onClick={() => setPendingCustomer(null)}>
                {customerLockingDocs.length > 0 ? "ปิด" : "ยกเลิก"}
              </Button>
              {customerLockingDocs.length === 0 && (
                <Button
                  onClick={() => handleChangeCustomer(pendingCustomer)}
                  disabled={changingCustomer}
                  loading={changingCustomer}
                >
                  {changingCustomer ? "กำลังเปลี่ยน..." : "ยืนยันเปลี่ยนลูกค้า"}
                </Button>
              )}
            </div>
          </div>
        )}
      </Modal>
    </AppShell>
  );
}
