import { describe, expect, it } from "vitest";
import {
  buildDealNextStepPlan,
  getMostUrgentDocument,
  getOverdueDocument,
  getSecondaryActionCopy,
  isDashboardDealDone,
  isDealWorkflowComplete,
  isDocWorkflowResolved,
  type DealNextStepCapabilities,
  type DealNextStepDoc,
} from "../../src/lib/dealNextStep";
import type { DocumentLineItem, DocumentStatus, DocumentType } from "../../src/types";

function line(
  id: string,
  quantity: number,
  sourceDocumentId: string | null = null,
  sourceLineItemId: string | null = null,
): DocumentLineItem {
  return {
    id,
    quantity,
    source_document_id: sourceDocumentId,
    source_line_item_id: sourceLineItemId,
  } as unknown as DocumentLineItem;
}

type DocOverrides = Partial<Omit<DealNextStepDoc, "doc_type" | "status" | "line_items">> & {
  doc_type: DocumentType;
  status: DocumentStatus;
  line_items?: DocumentLineItem[] | undefined;
};

function doc(id: string, overrides: DocOverrides): DealNextStepDoc {
  const { line_items, ...rest } = overrides;
  return {
    id,
    doc_number: id,
    doc_type: overrides.doc_type,
    status: overrides.status,
    line_items: "line_items" in overrides ? line_items : [],
    due_date: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    converted_from_id: null,
    billing_invoice_ids: [],
    ...rest,
  };
}

const ALL_CAPS: DealNextStepCapabilities = {
  canSendDocumentType: () => true,
  canRecordPayments: true,
};

function capabilities(overrides: Partial<DealNextStepCapabilities>): DealNextStepCapabilities {
  return { ...ALL_CAPS, ...overrides };
}

describe("deal completion rules", () => {
  it("treats a partially invoiced quotation as still open", () => {
    const quote = doc("q-1", {
      doc_type: "quotation",
      status: "sent",
      line_items: [line("ql-1", 10)],
    });
    const partialInv = doc("inv-1", {
      doc_type: "invoice",
      status: "paid",
      line_items: [
        line("inv-marker", 0, quote.id, null),
        line("inv-line-1", 4, quote.id, "ql-1"),
      ],
      updated_at: "2026-12-02T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({ documents: [quote, partialInv] });

    expect(isDocWorkflowResolved(quote)).toBe(false);
    expect(plan.isDone).toBe(false);
    expect(isDealWorkflowComplete([quote, partialInv])).toBe(false);
    expect(isDashboardDealDone([quote, partialInv])).toBe(false);
  });

  it("completes a deal once the quotation is converted and the invoice is paid", () => {
    const quote = doc("q-1", {
      doc_type: "quotation",
      status: "converted",
      line_items: [line("ql-1", 10)],
    });
    const fullInv = doc("inv-1", {
      doc_type: "invoice",
      status: "paid",
      line_items: [
        line("inv-marker", 0, quote.id, null),
        line("inv-line-1", 10, quote.id, "ql-1"),
      ],
      updated_at: "2026-12-02T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({ documents: [quote, fullInv] });

    expect(isDocWorkflowResolved(quote)).toBe(true);
    expect(plan.isDone).toBe(true);
    expect(isDealWorkflowComplete([quote, fullInv])).toBe(true);
    expect(isDashboardDealDone([quote, fullInv])).toBe(true);
    expect(plan.primaryAction).toBeNull();
    expect(plan.secondaryAction).toBeNull();
  });

  it("keeps the deal-page guard on lone converted adjustments while Home marks resolved deals done", () => {
    expect(
      isDealWorkflowComplete([doc("q-1", { doc_type: "quotation", status: "converted" })]),
    ).toBe(false);
    // Baseline Home marks a lone converted/adjustment deal done so it never
    // stays active forever with no action.
    expect(
      isDashboardDealDone([doc("q-1", { doc_type: "quotation", status: "converted" })]),
    ).toBe(true);
    expect(
      isDashboardDealDone([doc("cn-1", { doc_type: "credit_note", status: "issued" })]),
    ).toBe(true);
    expect(
      isDealWorkflowComplete([doc("cn-1", { doc_type: "credit_note", status: "issued" })]),
    ).toBe(false);
    expect(
      isDashboardDealDone([
        doc("inv-1", { doc_type: "invoice", status: "paid" }),
        doc("cn-1", { doc_type: "credit_note", status: "issued" }),
      ]),
    ).toBe(true);
  });

  it("keeps an empty dashboard deal done while the deal workflow requires real documents", () => {
    expect(isDashboardDealDone([])).toBe(true);
    expect(isDealWorkflowComplete([])).toBe(false);
  });
});

describe("quotation remainder continuation", () => {
  it("offers convert while a partial quotation invoice is still sent, even though the invoice is newer", () => {
    const quote = doc("q-1", {
      doc_type: "quotation",
      status: "sent",
      line_items: [line("ql-1", 10)],
    });
    const partialInv = doc("inv-1", {
      doc_type: "invoice",
      status: "sent",
      line_items: [
        line("inv-marker", 0, quote.id, null),
        line("inv-line-1", 4, quote.id, "ql-1"),
      ],
      updated_at: "2026-12-02T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({
      documents: [quote, partialInv],
      permissions: ALL_CAPS,
    });

    expect(plan.isDone).toBe(false);
    expect(plan.stage.queue).toBe("progress");
    expect(plan.stage.stageLabel).toBe("รอวางบิล");
    expect(plan.primaryAction).toMatchObject({
      type: "billing",
      label: "ออกใบวางบิล",
      doc: { id: "inv-1" },
    });
    expect(plan.secondaryAction).toMatchObject({
      type: "convert",
      label: "ออกใบแจ้งหนี้ต่อ",
      doc: { id: "q-1" },
    });
  });

  it("clearly offers convert as the next step once the partial invoice is paid", () => {
    const quote = doc("q-1", {
      doc_type: "quotation",
      status: "sent",
      line_items: [line("ql-1", 10)],
    });
    const partialInv = doc("inv-1", {
      doc_type: "invoice",
      status: "paid",
      line_items: [
        line("inv-marker", 0, quote.id, null),
        line("inv-line-1", 4, quote.id, "ql-1"),
      ],
      updated_at: "2026-12-02T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({ documents: [quote, partialInv] });

    expect(plan.isDone).toBe(false);
    expect(plan.stage.phase).toBe("quote");
    expect(plan.primaryAction).toMatchObject({
      type: "convert",
      label: "ออกใบแจ้งหนี้ต่อ",
      doc: { id: "q-1" },
    });
    expect(plan.secondaryAction).toMatchObject({
      type: "delivery_from_quote",
      label: "ส่งของก่อน แล้วออกใบแจ้งหนี้ภายหลัง",
      doc: { id: "q-1" },
    });
  });

  it("offers collect on a partially paid invoice and the quotation continuation alongside", () => {
    const quote = doc("q-1", {
      doc_type: "quotation",
      status: "sent",
      line_items: [line("ql-1", 10)],
    });
    const partialInv = doc("inv-1", {
      doc_type: "invoice",
      status: "partially_paid",
      line_items: [
        line("inv-marker", 0, quote.id, null),
        line("inv-line-1", 4, quote.id, "ql-1"),
      ],
      updated_at: "2026-12-02T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({ documents: [quote, partialInv] });

    expect(plan.stage.queue).toBe("partial");
    expect(plan.stage.stageLabel).toBe("ชำระบางส่วน");
    expect(plan.primaryAction).toMatchObject({
      type: "collect",
      label: "รับชำระเพิ่ม",
      doc: { id: "inv-1" },
    });
    expect(plan.secondaryAction).toMatchObject({
      type: "convert",
      label: "ออกใบแจ้งหนี้ต่อ",
      doc: { id: "q-1" },
    });
  });

  it("keeps delivery-activity semantics when a partially invoiced quotation has converted DNs", () => {
    const quote = doc("q-1", {
      doc_type: "quotation",
      status: "sent",
      line_items: [line("ql-1", 10)],
    });
    const delivered = doc("dn-1", {
      doc_type: "delivery_note",
      status: "converted",
      converted_from_id: quote.id,
      line_items: [line("dn-line-1", 4, quote.id, "ql-1")],
    });
    const partialInv = doc("inv-1", {
      doc_type: "invoice",
      status: "paid",
      line_items: [line("inv-line-1", 4, quote.id, "ql-1")],
      updated_at: "2026-12-02T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({ documents: [quote, delivered, partialInv] });

    expect(plan.isDone).toBe(false);
    expect(plan.primaryAction).toMatchObject({
      type: "delivery_from_quote",
      label: "บันทึกการส่งของ",
      doc: { id: "q-1" },
    });
    expect(plan.secondaryAction).toMatchObject({
      type: "convert",
      label: "ออกใบแจ้งหนี้โดยไม่บันทึกการส่ง",
      doc: { id: "q-1" },
    });
  });

  it("still offers convert for a legacy sent quotation without line items", () => {
    const quote = doc("q-1", { doc_type: "quotation", status: "sent" });
    const plan = buildDealNextStepPlan({ documents: [quote] });

    expect(plan.primaryAction).toMatchObject({
      type: "convert",
      label: "ออกใบแจ้งหนี้ต่อ",
    });
    expect(plan.secondaryAction).toMatchObject({
      type: "delivery_from_quote",
      label: "ส่งของก่อน แล้วออกใบแจ้งหนี้ภายหลัง",
    });
  });
});

describe("delivery-note billing and multiple open documents", () => {
  it("makes the DN invoice action primary when sent DNs await billing and a newer invoice exists", () => {
    const sentDn = doc("dn-1", { doc_type: "delivery_note", status: "sent" });
    const newerInv = doc("inv-1", {
      doc_type: "invoice",
      status: "sent",
      created_at: "2026-12-02T00:00:00Z",
      updated_at: "2026-12-02T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({ documents: [sentDn, newerInv] });

    expect(plan.stage.stageLabel).toBe("รอออกใบแจ้งหนี้");
    expect(plan.stage.queue).toBe("wait_invoice");
    expect(plan.stage.phase).toBe("invoice");
    expect(plan.pendingDns.map((d) => d.id)).toEqual(["dn-1"]);
    expect(plan.primaryAction).toMatchObject({
      type: "invoice_from_dns",
      dnIds: ["dn-1"],
      label: "ออกใบแจ้งหนี้จากใบส่งของ",
      doc: { id: "dn-1" },
    });
    // The newer invoice's billing option remains available as the secondary
    // choice, never displacing the stage's DN obligation.
    expect(plan.secondaryAction).toMatchObject({
      type: "billing",
      label: "ออกใบวางบิล",
      doc: { id: "inv-1" },
    });
  });

  it("bulk-bills every sent DN for standalone delivery notes without a quotation", () => {
    const dn1 = doc("dn-1", { doc_type: "delivery_note", status: "sent" });
    const dn2 = doc("dn-2", {
      doc_type: "delivery_note",
      status: "sent",
      created_at: "2026-12-02T00:00:00Z",
      updated_at: "2026-12-02T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({ documents: [dn1, dn2] });

    expect(plan.isDone).toBe(false);
    expect(plan.stage.queue).toBe("wait_invoice");
    expect(plan.pendingDns.map((d) => d.id)).toEqual(["dn-1", "dn-2"]);
    expect(plan.primaryAction).toMatchObject({
      type: "invoice_from_dns",
      dnIds: ["dn-1", "dn-2"],
      label: "ออกใบแจ้งหนี้จากใบส่งของ 2 ใบ",
    });
    expect(plan.secondaryAction).toBeNull();
  });

  it("surfaces the DN invoice action as secondary when a partially paid invoice leads the stage", () => {
    const partialInv = doc("inv-1", {
      doc_type: "invoice",
      status: "partially_paid",
    });
    const sentDn = doc("dn-1", {
      doc_type: "delivery_note",
      status: "sent",
      created_at: "2026-12-02T00:00:00Z",
      updated_at: "2026-12-02T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({ documents: [partialInv, sentDn] });

    expect(plan.stage.queue).toBe("partial");
    expect(plan.primaryAction).toMatchObject({
      type: "collect",
      label: "รับชำระเพิ่ม",
      doc: { id: "inv-1" },
    });
    expect(plan.secondaryAction).toMatchObject({
      type: "invoice_from_dns",
      dnIds: ["dn-1"],
      label: "ออกใบแจ้งหนี้จากใบส่งของ",
    });
  });

  it("keeps partial-payment priority over a waiting billing note while offering the note second", () => {
    const partialInv = doc("inv-1", {
      doc_type: "invoice",
      status: "partially_paid",
    });
    const sentNote = doc("bn-1", {
      doc_type: "billing_note",
      status: "sent",
      created_at: "2026-12-02T00:00:00Z",
      updated_at: "2026-12-02T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({ documents: [partialInv, sentNote] });

    expect(plan.stage.queue).toBe("partial");
    expect(plan.stage.stageLabel).toBe("ชำระบางส่วน");
    expect(plan.primaryAction).toMatchObject({
      type: "collect",
      label: "รับชำระเพิ่ม",
      doc: { id: "inv-1" },
    });
    expect(plan.secondaryAction).toMatchObject({
      type: "collect",
      label: "บันทึกรับเงิน",
      doc: { id: "bn-1" },
    });
  });
});

describe("overdue selection", () => {
  const today = "2026-12-17";

  it("marks the deal overdue and targets the older overdue invoice even when a newer invoice is not yet due", () => {
    const overdueInv = doc("inv-old", {
      doc_type: "invoice",
      status: "sent",
      due_date: "2026-12-01",
      created_at: "2026-11-20T00:00:00Z",
      updated_at: "2026-11-20T00:00:00Z",
    });
    const newerInv = doc("inv-new", {
      doc_type: "invoice",
      status: "sent",
      due_date: "2026-12-30",
      created_at: "2026-12-10T00:00:00Z",
      updated_at: "2026-12-10T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({
      documents: [overdueInv, newerInv],
      today,
    });

    expect(plan.isOverdue).toBe(true);
    expect(plan.overdueDocument?.id).toBe("inv-old");
    expect(getOverdueDocument([overdueInv, newerInv], today)?.id).toBe("inv-old");
    expect(getMostUrgentDocument([overdueInv, newerInv], today)?.id).toBe("inv-old");
    expect(plan.latestDocument?.id).toBe("inv-old");
    expect(plan.stage.queue).toBe("overdue");
    expect(plan.primaryAction).toMatchObject({
      type: "billing",
      label: "เกินกำหนด — ออกใบวางบิล",
      danger: true,
      doc: { id: "inv-old" },
    });
    expect(plan.secondaryAction).toMatchObject({
      type: "collect",
      label: "รับเงินโดยไม่ออกใบวางบิล",
      doc: { id: "inv-old" },
    });
  });

  it("is not overdue when every due date is still in the future", () => {
    const inv = doc("inv-1", {
      doc_type: "invoice",
      status: "sent",
      due_date: "2026-12-30",
    });
    const plan = buildDealNextStepPlan({ documents: [inv], today });
    expect(plan.isOverdue).toBe(false);
    expect(plan.overdueDocument).toBeNull();
  });

  it("does not flag a resolved sent quotation as overdue when its coverage is complete", () => {
    const quote = doc("q-1", {
      doc_type: "quotation",
      status: "sent",
      due_date: "2026-12-01",
      line_items: [line("ql-1", 10)],
    });
    const fullDn = doc("dn-1", {
      doc_type: "delivery_note",
      status: "converted",
      converted_from_id: quote.id,
      line_items: [line("dl-1", 10, quote.id, "ql-1")],
    });
    expect(isDocWorkflowResolved(quote, [quote, fullDn])).toBe(true);
    expect(getOverdueDocument([quote, fullDn], today)).toBeNull();
    const plan = buildDealNextStepPlan({ documents: [quote, fullDn], today });
    expect(plan.isOverdue).toBe(false);
  });
});

describe("single-document regressions", () => {
  it("sent invoice offers billing and the collect shortcut", () => {
    const inv = doc("inv-1", { doc_type: "invoice", status: "sent" });
    const plan = buildDealNextStepPlan({ documents: [inv] });

    expect(plan.stage.stageLabel).toBe("รอวางบิล");
    expect(plan.stage.queue).toBe("progress");
    expect(plan.stage.phase).toBe("collect");
    expect(plan.primaryAction).toMatchObject({
      type: "billing",
      label: "ออกใบวางบิล",
    });
    expect(plan.secondaryAction).toMatchObject({
      type: "collect",
      label: "รับเงินโดยไม่ออกใบวางบิล",
    });
  });

  it("sent billing note offers only collect", () => {
    const note = doc("bn-1", { doc_type: "billing_note", status: "sent" });
    const plan = buildDealNextStepPlan({ documents: [note] });

    expect(plan.stage.stageLabel).toBe("รอรับเงิน");
    expect(plan.stage.queue).toBe("wait_collect");
    expect(plan.primaryAction).toMatchObject({
      type: "collect",
      label: "บันทึกรับเงิน",
      doc: { id: "bn-1" },
    });
    expect(plan.secondaryAction).toBeNull();
  });

  it("a billing note linked invoice does not create a duplicate secondary billing action", () => {
    const inv = doc("inv-1", { doc_type: "invoice", status: "sent" });
    const note = doc("bn-1", {
      doc_type: "billing_note",
      status: "sent",
      billing_invoice_ids: [inv.id],
      updated_at: "2026-12-02T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({ documents: [inv, note] });

    expect(plan.stage.queue).toBe("wait_collect");
    expect(plan.primaryAction).toMatchObject({
      type: "collect",
      label: "บันทึกรับเงิน",
      doc: { id: "bn-1" },
    });
    expect(plan.secondaryAction).toBeNull();
  });

  it("draft receipt offers receipt confirmation only", () => {
    const inv = doc("inv-1", { doc_type: "invoice", status: "sent" });
    const receipt = doc("rc-1", {
      doc_type: "receipt",
      status: "draft",
      updated_at: "2026-12-02T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({ documents: [inv, receipt] });

    expect(plan.stage.queue).toBe("wait_collect");
    expect(plan.stage.stageLabel).toBe("รอยืนยันการรับเงิน");
    expect(plan.primaryAction).toMatchObject({
      type: "confirm_receipt",
      label: "ยืนยันการรับเงิน",
      doc: { id: "rc-1" },
    });
    expect(plan.secondaryAction).toBeNull();
  });

  it("draft receipt confirmation outranks a sent billing note", () => {
    const note = doc("bn-1", { doc_type: "billing_note", status: "sent" });
    const receipt = doc("rc-1", {
      doc_type: "receipt",
      status: "draft",
      updated_at: "2026-12-02T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({ documents: [note, receipt] });

    expect(plan.stage.queue).toBe("wait_collect");
    expect(plan.stage.stageLabel).toBe("รอยืนยันการรับเงิน");
    expect(plan.primaryAction).toMatchObject({
      type: "confirm_receipt",
      label: "ยืนยันการรับเงิน",
      doc: { id: "rc-1" },
    });
    expect(plan.secondaryAction).toBeNull();
  });

  it("stranded invoice behind a draft billing note offers sending that note", () => {
    const inv = doc("inv-1", { doc_type: "invoice", status: "in_billing" });
    const draftNote = doc("bn-1", {
      doc_type: "billing_note",
      status: "draft",
      billing_invoice_ids: [inv.id],
      updated_at: "2026-12-02T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({ documents: [inv, draftNote] });

    expect(plan.primaryAction).toMatchObject({
      type: "send_draft",
      label: "ส่งใบวางบิลให้ลูกค้า",
      doc: { id: "bn-1" },
    });
    expect(plan.secondaryAction).toBeNull();
  });

  it("in_billing without a draft note offers a fresh billing note", () => {
    const inv = doc("inv-1", { doc_type: "invoice", status: "in_billing" });
    const plan = buildDealNextStepPlan({ documents: [inv] });

    expect(plan.primaryAction).toMatchObject({
      type: "billing",
      label: "ออกใบวางบิล",
      doc: { id: "inv-1" },
    });
  });

  it("draft quotation offers sending it and manual stage leaves action priority intact", () => {
    const quote = doc("q-1", { doc_type: "quotation", status: "draft" });
    const plan = buildDealNextStepPlan({
      documents: [quote],
      manualStage: "wait_collect",
    });

    expect(plan.stage.isManual).toBe(true);
    expect(plan.stage.stageLabel).toBe("รอรับเงิน");
    expect(plan.stage.queue).toBe("wait_collect");
    expect(plan.primaryAction).toMatchObject({
      type: "send_draft",
      label: "ส่งใบเสนอราคาให้ลูกค้า",
      doc: { id: "q-1" },
    });
  });

  it("paid invoice with a generated receipt is done", () => {
    const inv = doc("inv-1", { doc_type: "invoice", status: "paid" });
    const receipt = doc("rc-1", {
      doc_type: "receipt",
      status: "generated",
      updated_at: "2026-12-02T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({ documents: [inv, receipt] });

    expect(plan.isDone).toBe(true);
    expect(plan.primaryAction).toBeNull();
  });

  it("offers the paid-invoice collect shortcut on an overdue sent invoice", () => {
    const inv = doc("inv-1", {
      doc_type: "invoice",
      status: "sent",
      due_date: "2026-12-01",
    });
    const plan = buildDealNextStepPlan({ documents: [inv], today: "2026-12-17" });
    expect(plan.primaryAction?.type).toBe("billing");
    expect(plan.secondaryAction?.type).toBe("collect");
  });
});

describe("workflow permissions and documents billed elsewhere", () => {
  it("respects payment and send permission gates", () => {
    const inv = doc("inv-1", { doc_type: "invoice", status: "sent" });
    const quote = doc("q-1", { doc_type: "quotation", status: "sent" });

    expect(
      buildDealNextStepPlan({
        documents: [inv],
        permissions: capabilities({ canRecordPayments: false }),
      }).primaryAction,
    ).toBeNull();
    expect(
      buildDealNextStepPlan({
        documents: [quote],
        permissions: capabilities({ canSendDocumentType: () => false }),
      }).primaryAction,
    ).toBeNull();
  });

  it("blocks local actions for a single invoice billed in another deal", () => {
    const inv = doc("inv-1", { doc_type: "invoice", status: "sent" });
    const plan = buildDealNextStepPlan({
      documents: [inv],
      unavailableDocIds: [inv.id],
    });
    expect(plan.primaryAction).toBeNull();
    expect(plan.secondaryAction).toBeNull();
  });

  it("counts an in_billing invoice held by an active billing note as resolved when supplied as held", () => {
    const inv = doc("inv-1", { doc_type: "invoice", status: "in_billing" });
    expect(buildDealNextStepPlan({ documents: [inv] }).isDone).toBe(false);
    expect(
      buildDealNextStepPlan({ documents: [inv], billingHeldIds: [inv.id] }).isDone,
    ).toBe(true);
  });

  it("keeps local pending work visible on a multi-document source deal", () => {
    const heldInv = doc("inv-1", { doc_type: "invoice", status: "in_billing" });
    const sentDn = doc("dn-1", {
      doc_type: "delivery_note",
      status: "sent",
      created_at: "2026-12-02T00:00:00Z",
      updated_at: "2026-12-02T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({
      documents: [heldInv, sentDn],
      unavailableDocIds: [heldInv.id],
    });

    expect(plan.primaryAction).toMatchObject({
      type: "invoice_from_dns",
      dnIds: ["dn-1"],
      doc: { id: "dn-1" },
    });
  });

  it("keeps a held in_billing invoice non-success on the deal-page plan while Home marks it done", () => {
    const inv = doc("inv-1", { doc_type: "invoice", status: "in_billing" });
    expect(buildDealNextStepPlan({ documents: [inv] }).isDone).toBe(false);
    expect(isDashboardDealDone([inv], [inv.id])).toBe(true);
    expect(isDashboardDealDone([inv])).toBe(false);
  });
});

describe("coverage-aware source completion", () => {
  it("resolves a sent quotation fully billed by a recreated/sent invoice and completes once paid", () => {
    const quote = doc("q-1", {
      doc_type: "quotation",
      status: "sent",
      line_items: [line("ql-1", 10)],
    });
    const sentInv = doc("inv-1", {
      doc_type: "invoice",
      status: "sent",
      line_items: [
        line("inv-marker", 0, quote.id, null),
        line("inv-line-1", 10, quote.id, "ql-1"),
      ],
      updated_at: "2026-12-02T00:00:00Z",
    });

    expect(isDocWorkflowResolved(quote, [quote, sentInv])).toBe(true);
    const sentPlan = buildDealNextStepPlan({ documents: [quote, sentInv] });
    expect(sentPlan.isDone).toBe(false);
    expect(sentPlan.primaryAction).toMatchObject({
      type: "billing",
      label: "ออกใบวางบิล",
      doc: { id: "inv-1" },
    });
    expect(sentPlan.secondaryAction).toMatchObject({
      type: "collect",
      label: "รับเงินโดยไม่ออกใบวางบิล",
      doc: { id: "inv-1" },
    });

    const paidInv = { ...sentInv, status: "paid" as const };
    const paidPlan = buildDealNextStepPlan({ documents: [quote, paidInv] });
    expect(paidPlan.isDone).toBe(true);
    expect(paidPlan.primaryAction).toBeNull();
    expect(isDashboardDealDone([quote, paidInv])).toBe(true);
  });

  it("resolves a sent delivery note fully covered by an active invoice and suppresses duplicate billing", () => {
    const dn = doc("dn-1", {
      doc_type: "delivery_note",
      status: "sent",
      line_items: [line("dl-1", 5)],
    });
    const sentInv = doc("inv-1", {
      doc_type: "invoice",
      status: "sent",
      line_items: [
        line("inv-marker", 0, dn.id, null),
        line("inv-line-1", 5, dn.id, "dl-1"),
      ],
      updated_at: "2026-12-02T00:00:00Z",
    });

    expect(isDocWorkflowResolved(dn, [dn, sentInv])).toBe(true);
    const plan = buildDealNextStepPlan({ documents: [dn, sentInv] });
    expect(plan.pendingDns).toEqual([]);
    expect(plan.primaryAction).toMatchObject({
      type: "billing",
      label: "ออกใบวางบิล",
      doc: { id: "inv-1" },
    });
    expect(
      plan.primaryAction?.type === "invoice_from_dns" ||
        plan.secondaryAction?.type === "invoice_from_dns",
    ).toBe(false);

    const paidInv = { ...sentInv, status: "paid" as const };
    const paidPlan = buildDealNextStepPlan({ documents: [dn, paidInv] });
    expect(paidPlan.isDone).toBe(true);
    expect(paidPlan.primaryAction).toBeNull();
  });

  it("does not resolve a sent source when its line items are unknown", () => {
    const quote = doc("q-1", {
      doc_type: "quotation",
      status: "sent",
      line_items: undefined,
    });
    expect(isDocWorkflowResolved(quote, [quote])).toBe(false);
    const plan = buildDealNextStepPlan({ documents: [quote] });
    expect(plan.isDone).toBe(false);
    expect(plan.primaryAction).toMatchObject({
      type: "convert",
      label: "ออกใบแจ้งหนี้ต่อ",
      doc: { id: "q-1" },
    });

    const converted = doc("q-2", {
      doc_type: "quotation",
      status: "converted",
      line_items: undefined,
    });
    expect(isDocWorkflowResolved(converted, [converted])).toBe(true);
  });

  it("treats zero-qty legacy quotation lines as no remaining billable quantity", () => {
    const quote = doc("q-1", {
      doc_type: "quotation",
      status: "sent",
      line_items: [line("ql-1", 0)],
    });
    expect(isDocWorkflowResolved(quote, [quote])).toBe(true);
    const plan = buildDealNextStepPlan({ documents: [quote] });
    expect(plan.isDone).toBe(true);
    expect(plan.primaryAction).toBeNull();
    expect(isDashboardDealDone([quote])).toBe(true);
  });

  it("resolves a zero-line quotation covered by a positive reference-mode invoice row", () => {
    const quote = doc("q-1", {
      doc_type: "quotation",
      status: "sent",
      line_items: [],
    });
    const refInv = doc("inv-1", {
      doc_type: "invoice",
      status: "sent",
      line_items: [line("inv-ref-1", 1, quote.id, null)],
      updated_at: "2026-12-02T00:00:00Z",
    });
    expect(isDocWorkflowResolved(quote, [quote, refInv])).toBe(true);
    const plan = buildDealNextStepPlan({ documents: [quote, refInv] });
    expect(plan.primaryAction?.type).toBe("billing");
    expect(plan.secondaryAction?.type).toBe("collect");
  });

  it("treats a converted quotation with remaining quantity as resolved with no dead-end action", () => {
    const quote = doc("q-1", {
      doc_type: "quotation",
      status: "converted",
      line_items: [line("ql-1", 10)],
    });
    const partialPaid = doc("inv-1", {
      doc_type: "invoice",
      status: "paid",
      line_items: [
        line("inv-marker", 0, quote.id, null),
        line("inv-line-1", 4, quote.id, "ql-1"),
      ],
      updated_at: "2026-12-02T00:00:00Z",
    });

    expect(isDocWorkflowResolved(quote, [quote, partialPaid])).toBe(true);
    const partialPlan = buildDealNextStepPlan({ documents: [quote, partialPaid] });
    expect(partialPlan.isDone).toBe(true);
    expect(partialPlan.primaryAction).toBeNull();
    expect(partialPlan.secondaryAction).toBeNull();
    // A lone converted quotation is done on Home without any dead-end action.
    const lonePlan = buildDealNextStepPlan({ documents: [quote] });
    expect(lonePlan.primaryAction).toBeNull();
    expect(isDashboardDealDone([quote])).toBe(true);
  });

  it("treats a converted delivery note with remaining quantity as resolved with no dead-end action", () => {
    const dn = doc("dn-1", {
      doc_type: "delivery_note",
      status: "converted",
      line_items: [line("dl-1", 5)],
    });
    expect(isDocWorkflowResolved(dn, [dn])).toBe(true);
    const plan = buildDealNextStepPlan({ documents: [dn] });
    expect(plan.primaryAction).toBeNull();
    expect(plan.secondaryAction).toBeNull();
    expect(plan.pendingDns).toEqual([]);
    expect(isDashboardDealDone([dn])).toBe(true);

    const paidInv = doc("inv-1", {
      doc_type: "invoice",
      status: "paid",
      line_items: [line("inv-line-1", 5, dn.id, "dl-1")],
      updated_at: "2026-12-02T00:00:00Z",
    });
    expect(isDocWorkflowResolved(dn, [dn, paidInv])).toBe(true);
    expect(buildDealNextStepPlan({ documents: [dn, paidInv] }).isDone).toBe(true);
  });

  it("combines delivered and directly billed quotation coverage by clamping the sum to quoted quantity", () => {
    const quote = doc("q-1", {
      doc_type: "quotation",
      status: "sent",
      line_items: [line("ql-1", 10)],
    });
    const directPaid = doc("inv-1", {
      doc_type: "invoice",
      status: "paid",
      line_items: [line("inv-line-1", 6, quote.id, "ql-1")],
      updated_at: "2026-12-02T00:00:00Z",
    });
    const deliveredDn = doc("dn-1", {
      doc_type: "delivery_note",
      status: "converted",
      converted_from_id: quote.id,
      line_items: [line("dl-1", 4, quote.id, "ql-1")],
      updated_at: "2026-12-03T00:00:00Z",
    });

    expect(isDocWorkflowResolved(quote, [quote, directPaid, deliveredDn])).toBe(true);
    const plan = buildDealNextStepPlan({
      documents: [quote, directPaid, deliveredDn],
    });
    expect(plan.isDone).toBe(true);
    expect(plan.primaryAction).toBeNull();
  });

  it("still surfaces continuation for a partially billed overdue quotation", () => {
    const quote = doc("q-1", {
      doc_type: "quotation",
      status: "overdue",
      due_date: "2026-12-01",
      line_items: [line("ql-1", 10)],
    });
    const partialPaid = doc("inv-1", {
      doc_type: "invoice",
      status: "paid",
      line_items: [line("inv-line-1", 4, quote.id, "ql-1")],
      updated_at: "2026-12-02T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({
      documents: [quote, partialPaid],
      today: "2026-12-17",
    });

    expect(plan.isOverdue).toBe(true);
    expect(plan.isDone).toBe(false);
    expect(plan.primaryAction).toMatchObject({
      type: "convert",
      label: "ออกใบแจ้งหนี้ต่อ",
      doc: { id: "q-1" },
    });
  });

  it("handles multiple quotations independently by remaining coverage", () => {
    const q1 = doc("q-1", {
      doc_type: "quotation",
      status: "converted",
      line_items: [line("q1-line", 5)],
    });
    const q2 = doc("q-2", {
      doc_type: "quotation",
      status: "sent",
      line_items: [line("q2-line", 3)],
      updated_at: "2026-12-03T00:00:00Z",
    });
    const paidInv = doc("inv-1", {
      doc_type: "invoice",
      status: "paid",
      line_items: [line("inv-line", 5, q1.id, "q1-line")],
      updated_at: "2026-12-02T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({ documents: [q1, q2, paidInv] });
    expect(plan.isDone).toBe(false);
    expect(plan.primaryAction).toMatchObject({
      type: "convert",
      label: "ออกใบแจ้งหนี้ต่อ",
      doc: { id: "q-2" },
    });
  });
});

describe("draft and billing-note obligations (S1–S2)", () => {
  it("surfaces a draft delivery-note send alongside a sent DN and open quotation", () => {
    const quote = doc("q-1", {
      doc_type: "quotation",
      status: "sent",
      line_items: [line("ql-1", 10)],
    });
    const dnSent = doc("dn-1", {
      doc_type: "delivery_note",
      status: "sent",
      converted_from_id: quote.id,
      line_items: [line("dn1-line", 4, quote.id, "ql-1")],
      created_at: "2026-12-02T00:00:00Z",
      updated_at: "2026-12-02T00:00:00Z",
    });
    const dnDraft = doc("dn-2", {
      doc_type: "delivery_note",
      status: "draft",
      converted_from_id: quote.id,
      line_items: [line("dn2-line", 6, quote.id, "ql-1")],
      created_at: "2026-12-03T00:00:00Z",
      updated_at: "2026-12-03T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({ documents: [quote, dnSent, dnDraft] });

    expect(plan.stage.queue).toBe("wait_invoice");
    expect(plan.primaryAction).toMatchObject({
      type: "invoice_from_dns",
      dnIds: ["dn-1"],
      doc: { id: "dn-1" },
    });
    expect(plan.secondaryAction).toMatchObject({
      type: "send_draft",
      label: "บันทึกการส่งของ",
      doc: { id: "dn-2" },
    });
  });

  it("keeps a sent billing note's collect action reachable over quote/DN extras", () => {
    const quote = doc("q-1", {
      doc_type: "quotation",
      status: "sent",
      line_items: [line("ql-1", 5)],
    });
    const dn = doc("dn-1", {
      doc_type: "delivery_note",
      status: "sent",
      line_items: [line("dl-1", 5, quote.id, "ql-1")],
      created_at: "2026-12-02T00:00:00Z",
      updated_at: "2026-12-02T00:00:00Z",
    });
    const note = doc("bn-1", {
      doc_type: "billing_note",
      status: "sent",
      created_at: "2026-12-03T00:00:00Z",
      updated_at: "2026-12-03T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({ documents: [quote, dn, note] });

    expect(plan.stage.queue).toBe("wait_invoice");
    expect(plan.primaryAction).toMatchObject({
      type: "invoice_from_dns",
      dnIds: ["dn-1"],
    });
    expect(plan.secondaryAction).toMatchObject({
      type: "collect",
      label: "บันทึกรับเงิน",
      doc: { id: "bn-1" },
      variant: "collect_billing_note",
    });
  });

  it("keeps the paired collect shortcut ahead of a pending-DN extra on an overdue invoice", () => {
    const overdueInv = doc("inv-1", {
      doc_type: "invoice",
      status: "sent",
      due_date: "2026-12-01",
    });
    const sentDn = doc("dn-1", {
      doc_type: "delivery_note",
      status: "sent",
      updated_at: "2026-12-03T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({
      documents: [overdueInv, sentDn],
      today: "2026-12-17",
    });

    expect(plan.stage.queue).toBe("overdue");
    expect(plan.primaryAction).toMatchObject({
      type: "billing",
      label: "เกินกำหนด — ออกใบวางบิล",
      doc: { id: "inv-1" },
    });
    expect(plan.secondaryAction).toMatchObject({
      type: "collect",
      label: "รับเงินโดยไม่ออกใบวางบิล",
      doc: { id: "inv-1" },
      variant: "collect_invoice_shortcut",
    });
  });

  it("prefers the unique unlinked draft billing note on Home, but not an arbitrary one when multiple exist", () => {
    const inv = doc("inv-1", {
      doc_type: "invoice",
      status: "in_billing",
      updated_at: "2026-12-04T00:00:00Z",
    });
    const singleDraft = doc("bn-1", {
      doc_type: "billing_note",
      status: "draft",
      updated_at: "2026-12-03T00:00:00Z",
    });
    expect(
      buildDealNextStepPlan({ documents: [inv, singleDraft] }).latestDocument?.id,
    ).toBe("bn-1");

    const secondDraft = doc("bn-2", {
      doc_type: "billing_note",
      status: "draft",
      updated_at: "2026-12-02T00:00:00Z",
    });
    expect(
      buildDealNextStepPlan({ documents: [inv, singleDraft, secondDraft] }).latestDocument?.id,
    ).toBe("inv-1");
  });

  it("shows wait_send/draft for an in_billing invoice locked by a newer-updated draft billing note", () => {
    const inv = doc("inv-1", {
      doc_type: "invoice",
      status: "in_billing",
      updated_at: "2026-12-03T00:00:00Z",
    });
    const draftNote = doc("bn-1", {
      doc_type: "billing_note",
      status: "draft",
      billing_invoice_ids: [inv.id],
      updated_at: "2026-12-02T00:00:00Z",
    });
    const plan = buildDealNextStepPlan({ documents: [inv, draftNote] });

    expect(plan.latestDocument?.id).toBe("bn-1");
    expect(plan.stage.queue).toBe("wait_send");
    expect(plan.stage.stageLabel).toBe("รอส่งใบวางบิล");
    expect(plan.stage.stageHint).toBe("ฉบับร่าง");
    expect(plan.primaryAction).toMatchObject({
      type: "send_draft",
      label: "ส่งใบวางบิลให้ลูกค้า",
      doc: { id: "bn-1" },
    });
  });
});

describe("secondary action copy mapping (S3)", () => {
  it("keeps skip tags only on shortcuts, not full billing-note collects or continuations", () => {
    expect(getSecondaryActionCopy("collect_invoice_shortcut")).toEqual({
      tag: "ข้ามใบวางบิล",
      consequence: "เก็บเงินตามใบแจ้งหนี้ทีละใบ ไม่มีเอกสารรวมยอด",
    });
    expect(getSecondaryActionCopy("convert_shortcut")).toEqual({
      tag: "ข้ามใบส่งของ",
      consequence: "ออกใบแจ้งหนี้โดยไม่บันทึกการส่งของ",
    });
    expect(getSecondaryActionCopy("collect_billing_note")).toEqual({});
    expect(getSecondaryActionCopy("convert_continuation")).toEqual({});
    expect(getSecondaryActionCopy("collect_partial")).toEqual({});
    expect(getSecondaryActionCopy("delivery_shortcut")).toEqual({});
    expect(getSecondaryActionCopy(undefined)).toEqual({});
  });

  it("assigns semantic variants to secondary actions", () => {
    const partialQuote = doc("q-1", {
      doc_type: "quotation",
      status: "sent",
      line_items: [line("ql-1", 10)],
    });
    const partialInv = doc("inv-1", {
      doc_type: "invoice",
      status: "sent",
      line_items: [
        line("inv-marker", 0, partialQuote.id, null),
        line("inv-line-1", 4, partialQuote.id, "ql-1"),
      ],
      updated_at: "2026-12-02T00:00:00Z",
    });
    expect(
      buildDealNextStepPlan({ documents: [partialQuote, partialInv] }).secondaryAction,
    ).toMatchObject({ type: "convert", variant: "convert_continuation" });

    const sentInvoice = doc("inv-2", { doc_type: "invoice", status: "sent" });
    expect(buildDealNextStepPlan({ documents: [sentInvoice] }).secondaryAction).toMatchObject({
      type: "collect",
      variant: "collect_invoice_shortcut",
    });

    const quoteWithDn = doc("q-2", {
      doc_type: "quotation",
      status: "sent",
      line_items: [line("ql-2", 10)],
    });
    const convertedDn = doc("dn-2", {
      doc_type: "delivery_note",
      status: "converted",
      converted_from_id: quoteWithDn.id,
      line_items: [line("dl-2", 4, quoteWithDn.id, "ql-2")],
      updated_at: "2026-12-02T00:00:00Z",
    });
    expect(
      buildDealNextStepPlan({ documents: [quoteWithDn, convertedDn] }).secondaryAction,
    ).toMatchObject({ type: "convert", variant: "convert_shortcut" });

    const sentQuote = doc("q-3", { doc_type: "quotation", status: "sent" });
    expect(buildDealNextStepPlan({ documents: [sentQuote] }).secondaryAction).toMatchObject({
      type: "delivery_from_quote",
      variant: "delivery_shortcut",
    });
  });
});
