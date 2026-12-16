import { describe, expect, it } from "vitest";
import {
  buildDealNextStepPlan,
  getMostUrgentDocument,
  getOverdueDocument,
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
  line_items?: DocumentLineItem[];
};

function doc(id: string, overrides: DocOverrides): DealNextStepDoc {
  const { line_items = [], ...rest } = overrides;
  return {
    id,
    doc_number: id,
    doc_type: overrides.doc_type,
    status: overrides.status,
    line_items,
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

  it("does not let a lone converted paper or adjustment note close the deal", () => {
    expect(
      isDealWorkflowComplete([doc("q-1", { doc_type: "quotation", status: "converted" })]),
    ).toBe(false);
    expect(
      isDashboardDealDone([doc("q-1", { doc_type: "quotation", status: "converted" })]),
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
});
