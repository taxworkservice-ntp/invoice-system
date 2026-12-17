import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import {
  ensureTestUser,
  signInTestUser,
  resetWorkspace,
  getTestUserId,
  client,
} from "./harness";
import {
  createCustomer,
  createDeal,
  createDocument,
  createLineItems,
  createItem,
  getItem,
  getDocumentAdmin,
  getLineItems,
  docNum,
  uid,
} from "./fixtures";
import {
  buildInvoiceLineRecords,
  type InvoiceInputLine,
  type InvoiceSource,
} from "../../src/lib/invoiceFromSources";

/**
 * Regression suite for the transactional workflow RPCs:
 *  - create_billing_note_with_links
 *  - create_invoice_from_sources (+ deduct_stock_for_document)
 *  - confirm_draft_receipt
 *  - save_adjustment_note (+ return_stock_for_credit_note)
 *  - revert_invoice_sources
 */

const today = () => new Date().toISOString().slice(0, 10);

/** Source-line seed for the real client-side invoice payload builder. */
type SourceLineSeed = {
  id: string;
  item_name: string;
  item_type?: string;
  unit?: string;
  unit_price: number;
  /** Quantity to bill on this invoice (may be partial). */
  quantity: number;
  /** Full quantity on the source document (defaults to billed quantity). */
  source_quantity?: number;
  source_unit_price?: number;
  line_note?: string | null;
  item_sku?: string | null;
  discount_percent?: number;
  discount_amount?: number;
};

function buildSource(
  doc: { id: string; doc_number?: string | null },
  lines: SourceLineSeed[],
): InvoiceSource {
  const label = doc.doc_number || doc.id.slice(0, 8);
  return {
    id: doc.id,
    refItemName: `อ้างอิง ${label}`,
    refLineNote: null,
    detailHeaderName: `เอกสาร ${label}`,
    detailHeaderNote: null,
    lines: lines.map<InvoiceInputLine>((line) => ({
      source_line_item_id: line.id,
      item_name: line.item_name,
      line_note: line.line_note ?? null,
      item_sku: line.item_sku ?? null,
      item_type: line.item_type ?? "product",
      unit: line.unit ?? "piece",
      unit_price: line.unit_price,
      quantity: line.quantity,
      discount_percent: line.discount_percent ?? 0,
      discount_amount: line.discount_amount ?? 0,
      source_delivered_qty: line.source_quantity ?? line.quantity,
      source_unit_price: line.source_unit_price ?? line.unit_price,
    })),
  };
}

/** Build the exact p_lines payload the real forms send (incl. markers). */
function buildPayload(opts: {
  mode: "detail" | "reference";
  sources: InvoiceSource[];
  itemIdBySourceLine?: Record<string, string>;
  manualLines?: InvoiceInputLine[];
}) {
  const records = buildInvoiceLineRecords({
    mode: opts.mode,
    sources: opts.sources,
    manualLines: opts.manualLines ?? [],
  });
  return records.map((record) => {
    // Stock deduction tests inject the catalog item id on detail rows only;
    // the zero-qty group marker stays without item_id.
    const itemId = record.source_line_item_id
      ? opts.itemIdBySourceLine?.[record.source_line_item_id]
      : undefined;
    return itemId ? { ...record, item_id: itemId } : record;
  });
}

async function countDocuments(docType: string) {
  const { data } = await client
    .from("documents")
    .select("id")
    .eq("user_id", getTestUserId())
    .eq("doc_type", docType);
  return (data || []).length;
}

describe("transactional workflow RPCs", () => {
  beforeAll(async () => {
    await ensureTestUser();
    await signInTestUser();
  });
  beforeEach(async () => {
    await resetWorkspace();
  });

  describe("create_billing_note_with_links", () => {
    it("creates the billing note, a deal, and flips invoices to in_billing atomically", async () => {
      const cust = await createCustomer();
      const oldDeal = await createDeal(cust.id);
      const inv = await createDocument({
        id: uid(),
        deal_id: oldDeal.id,
        customer_id: cust.id,
        doc_type: "invoice",
        doc_number: docNum("INV"),
        status: "sent",
        issue_date: today(),
        subtotal: 1000,
        vat_amount: 70,
        total_amount: 1070,
        net_payable: 1070,
      });

      const { data, error } = await client.rpc("create_billing_note_with_links", {
        p_user_id: getTestUserId(),
        p_document: {
          customer_id: cust.id,
          doc_number: docNum("BN"),
          status: "draft",
          issue_date: today(),
          subtotal: 1000,
          vat_amount: 70,
          total_amount: 1070,
          wht_amount: 0,
          net_payable: 1070,
        },
        p_invoice_ids: [inv.id],
      });
      expect(error).toBeNull();
      const record = Array.isArray(data) ? data[0] : data;
      expect(record.document_id).toBeTruthy();
      expect(record.deal_id).toBeTruthy();

      const bn = await getDocumentAdmin(record.document_id);
      expect(bn.doc_type).toBe("billing_note");
      expect(bn.status).toBe("draft");
      expect(bn.deal_id).toBe(record.deal_id);

      const updatedInvoice = await getDocumentAdmin(inv.id);
      expect(updatedInvoice.status).toBe("in_billing");
      expect(updatedInvoice.deal_id).toBe(record.deal_id);
    });

    it("rolls back completely when an invoice is already held by an active billing note", async () => {
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const inv = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "invoice",
        doc_number: docNum("INV"),
        status: "sent",
        issue_date: today(),
        subtotal: 100,
        vat_amount: 7,
        total_amount: 107,
        net_payable: 107,
      });

      const payload = {
        p_user_id: getTestUserId(),
        p_document: {
          customer_id: cust.id,
          doc_number: docNum("BN"),
          status: "draft",
          issue_date: today(),
          subtotal: 100,
          vat_amount: 7,
          total_amount: 107,
          wht_amount: 0,
          net_payable: 107,
        },
        p_invoice_ids: [inv.id],
      };

      const first = await client.rpc("create_billing_note_with_links", payload);
      expect(first.error).toBeNull();

      const before = await countDocuments("billing_note");
      const second = await client.rpc("create_billing_note_with_links", payload);
      expect(second.error).not.toBeNull();
      // The invoice is now 'in_billing', so the status guard rejects the
      // re-billing attempt before the link check is reached.
      expect(second.error!.message).toContain("ไม่พร้อมวางบิล");

      // Atomic rollback: no second billing note was persisted.
      expect(await countDocuments("billing_note")).toBe(before);
    });

    it("combines invoices from multiple deals — invoices stay in their deals", async () => {
      const cust = await createCustomer();
      const dealA = await createDeal(cust.id);
      const dealB = await createDeal(cust.id);
      const invoices: any[] = [];
      for (const deal of [dealA, dealB]) {
        invoices.push(
          await createDocument({
            id: uid(),
            deal_id: deal.id,
            customer_id: cust.id,
            doc_type: "invoice",
            doc_number: docNum("INV"),
            status: "sent",
            issue_date: today(),
            subtotal: 500,
            vat_amount: 35,
            total_amount: 535,
            net_payable: 535,
          }),
        );
      }

      const { data, error } = await client.rpc("create_billing_note_with_links", {
        p_user_id: getTestUserId(),
        p_document: { customer_id: cust.id, doc_number: docNum("BN"), issue_date: today() },
        p_invoice_ids: invoices.map((inv) => inv.id),
      });
      expect(error).toBeNull();
      const record = Array.isArray(data) ? data[0] : data;

      // Billing note lives on a NEW deal, not either source deal.
      expect(record.deal_id).not.toBe(dealA.id);
      expect(record.deal_id).not.toBe(dealB.id);

      // Invoices keep their original deals and are in_billing.
      expect((await getDocumentAdmin(invoices[0].id)).deal_id).toBe(dealA.id);
      expect((await getDocumentAdmin(invoices[1].id)).deal_id).toBe(dealB.id);
      expect((await getDocumentAdmin(invoices[0].id)).status).toBe("in_billing");
      expect((await getDocumentAdmin(invoices[1].id)).status).toBe("in_billing");

      const { data: links } = await client
        .from("billing_note_invoices")
        .select("*")
        .eq("billing_note_id", record.document_id);
      expect(links || []).toHaveLength(2);
    });

    it("rejects an invoice that belongs to a different customer", async () => {
      const cust = await createCustomer();
      const otherCust = await createCustomer("Other Customer");
      const inv = await createDocument({
        id: uid(),
        customer_id: cust.id,
        doc_type: "invoice",
        doc_number: docNum("INV"),
        status: "sent",
        issue_date: today(),
        total_amount: 107,
        net_payable: 107,
      });

      const { error } = await client.rpc("create_billing_note_with_links", {
        p_user_id: getTestUserId(),
        p_document: { customer_id: otherCust.id, doc_number: docNum("BN"), issue_date: today() },
        p_invoice_ids: [inv.id],
      });
      expect(error).not.toBeNull();
      expect(error!.message).toContain("ลูกค้าอื่น");
    });

    it("keeps doc_number NULL on plain draft save when auto_doc_number is false and persists form fields", async () => {
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const inv = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "invoice",
        doc_number: docNum("INV"),
        status: "sent",
        issue_date: today(),
      });
      const orphan = await createDocument({
        id: uid(),
        deal_id: null,
        customer_id: cust.id,
        doc_type: "invoice",
        doc_number: docNum("INV"),
        status: "sent",
        issue_date: today(),
      });

      const { data, error } = await client.rpc("create_billing_note_with_links", {
        p_user_id: getTestUserId(),
        p_document: {
          customer_id: cust.id,
          deal_id: null,
          doc_number: null,
          auto_doc_number: false,
          issue_date: today(),
          due_date: today(),
          wht_rate: 3,
          subtotal: 100,
          vat_amount: 7,
          total_amount: 107,
          wht_amount: 3,
          net_payable: 104,
          note: "draft note",
          customer_po_number: "PO-1",
          task_name: "Task-1",
        },
        p_invoice_ids: [inv.id, orphan.id],
      });
      expect(error).toBeNull();
      const record = Array.isArray(data) ? data[0] : data;

      // Shared deal of the selected invoices (the other invoice had no deal).
      expect(record.deal_id).toBe(deal.id);
      const bn = await getDocumentAdmin(record.document_id);
      expect(bn.doc_number).toBeNull();
      expect(Number(bn.wht_rate)).toBe(3);
      expect(Number(bn.net_payable)).toBe(104);
      expect(bn.note).toBe("draft note");
      expect(bn.customer_po_number).toBe("PO-1");
      expect(bn.task_name).toBe("Task-1");
      expect(bn.deal_id).toBe(deal.id);

      // Deal-less invoice adopted the note's deal; the existing deal stays.
      expect((await getDocumentAdmin(inv.id)).deal_id).toBe(deal.id);
      expect((await getDocumentAdmin(inv.id)).status).toBe("in_billing");
      expect((await getDocumentAdmin(orphan.id)).deal_id).toBe(deal.id);
      expect((await getDocumentAdmin(orphan.id)).status).toBe("in_billing");
    });
  });

  describe("update_billing_note_with_links", () => {
    async function createInvoice(
      customerId: string,
      dealId: string | null,
      opts: { status?: string; docNumber?: string } = {},
    ) {
      return createDocument({
        id: uid(),
        deal_id: dealId,
        customer_id: customerId,
        doc_type: "invoice",
        doc_number: opts.docNumber || docNum("INV"),
        status: opts.status || "sent",
        issue_date: today(),
        subtotal: 100,
        vat_amount: 7,
        total_amount: 107,
        net_payable: 107,
      });
    }

    async function createDraft(customerId: string, invoiceIds: string[], extra: Record<string, any> = {}) {
      const { data, error } = await client.rpc("create_billing_note_with_links", {
        p_user_id: getTestUserId(),
        p_document: {
          customer_id: customerId,
          doc_number: docNum("BN"),
          issue_date: today(),
          subtotal: 100,
          vat_amount: 7,
          total_amount: 107,
          wht_amount: 0,
          net_payable: 107,
          ...extra,
        },
        p_invoice_ids: invoiceIds,
      });
      if (error) throw error;
      return (Array.isArray(data) ? data[0] : data) as { deal_id: string; document_id: string };
    }

    async function linkInvoiceIds(billingNoteId: string) {
      const { data } = await client
        .from("billing_note_invoices")
        .select("invoice_id, released_at")
        .eq("billing_note_id", billingNoteId);
      return (data || []).map((row: any) => row.invoice_id).sort();
    }

    it("updates draft fields, adds/removes links, restores sent, admits deal-less and never re-parents", async () => {
      const cust = await createCustomer();
      const dealA = await createDeal(cust.id);
      const dealC = await createDeal(cust.id);
      const invA = await createInvoice(cust.id, dealA.id);
      const invC = await createInvoice(cust.id, dealC.id);
      const invOrphan = await createInvoice(cust.id, null);

      const note = await createDraft(cust.id, [invA.id], { deal_id: dealA.id });
      expect((await getDocumentAdmin(invA.id)).status).toBe("in_billing");

      const { data, error } = await client.rpc("update_billing_note_with_links", {
        p_user_id: getTestUserId(),
        p_document: {
          id: note.document_id,
          customer_id: cust.id,
          doc_number: docNum("BN-EDIT"),
          issue_date: today(),
          due_date: today(),
          vat_registered: true,
          vat_rate: 7,
          wht_rate: 3,
          subtotal: 200,
          vat_amount: 14,
          total_amount: 214,
          wht_amount: 6,
          net_payable: 208,
          note: "edited",
          customer_po_number: "PO-EDIT",
          task_name: "Task-EDIT",
        },
        p_invoice_ids: [invC.id, invOrphan.id],
      });
      expect(error).toBeNull();
      const record = Array.isArray(data) ? data[0] : data;
      // Omitting deal_id on edit keeps the existing note's deal.
      expect(record.deal_id).toBe(dealA.id);
      expect(record.document_id).toBe(note.document_id);

      const bn = await getDocumentAdmin(note.document_id);
      expect(bn.status).toBe("draft");
      expect(bn.deal_id).toBe(dealA.id);
      expect(bn.doc_number).toContain("BN-EDIT");
      expect(Number(bn.wht_rate)).toBe(3);
      expect(Number(bn.subtotal)).toBe(200);
      expect(Number(bn.wht_amount)).toBe(6);
      expect(Number(bn.net_payable)).toBe(208);
      expect(bn.note).toBe("edited");
      expect(bn.customer_po_number).toBe("PO-EDIT");
      expect(bn.task_name).toBe("Task-EDIT");

      // Removed invoice restored to sent in its own deal; kept/add link set.
      expect(await linkInvoiceIds(note.document_id)).toEqual([invC.id, invOrphan.id].sort());
      const invAAfter = await getDocumentAdmin(invA.id);
      expect(invAAfter.status).toBe("sent");
      expect(invAAfter.deal_id).toBe(dealA.id);

      const invCAfter = await getDocumentAdmin(invC.id);
      expect(invCAfter.status).toBe("in_billing");
      expect(invCAfter.deal_id).toBe(dealC.id);

      // Deal-less invoice adopted the billing note's deal.
      const invOrphanAfter = await getDocumentAdmin(invOrphan.id);
      expect(invOrphanAfter.status).toBe("in_billing");
      expect(invOrphanAfter.deal_id).toBe(dealA.id);
    });

    it("never downgrades paid invoices on deselect and keeps kept paid invoices linked", async () => {
      const cust = await createCustomer();
      const dealA = await createDeal(cust.id);
      const dealB = await createDeal(cust.id);
      const invRemovedPaid = await createInvoice(cust.id, dealA.id);
      const invKeptPaid = await createInvoice(cust.id, dealB.id);
      const invKept = await createInvoice(cust.id, dealB.id);

      const note = await createDraft(cust.id, [invRemovedPaid.id, invKeptPaid.id, invKept.id], {
        deal_id: dealA.id,
      });
      await client.from("documents").update({ status: "paid" }).eq("id", invRemovedPaid.id);
      await client.from("documents").update({ status: "paid" }).eq("id", invKeptPaid.id);

      const { error } = await client.rpc("update_billing_note_with_links", {
        p_user_id: getTestUserId(),
        p_document: {
          id: note.document_id,
          customer_id: cust.id,
          doc_number: docNum("BN"),
          issue_date: today(),
          due_date: today(),
          subtotal: 200,
          vat_amount: 14,
          total_amount: 214,
          wht_amount: 0,
          net_payable: 214,
        },
        p_invoice_ids: [invKeptPaid.id, invKept.id],
      });
      expect(error).toBeNull();

      expect(await linkInvoiceIds(note.document_id)).toEqual([invKeptPaid.id, invKept.id].sort());
      const removed = await getDocumentAdmin(invRemovedPaid.id);
      expect(removed.status).toBe("paid");
      expect(removed.deal_id).toBe(dealA.id);
      expect((await getDocumentAdmin(invKeptPaid.id)).status).toBe("paid");
      expect((await getDocumentAdmin(invKept.id)).status).toBe("in_billing");
    });

    it("rejects editing a non-draft (paid) billing note without changing it", async () => {
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const inv = await createInvoice(cust.id, deal.id);
      const note = await createDraft(cust.id, [inv.id], { deal_id: deal.id });
      await client.from("documents").update({ status: "paid" }).eq("id", note.document_id);

      const { error } = await client.rpc("update_billing_note_with_links", {
        p_user_id: getTestUserId(),
        p_document: {
          id: note.document_id,
          customer_id: cust.id,
          doc_number: docNum("BN-REJECT"),
          issue_date: today(),
          due_date: today(),
          subtotal: 999,
          vat_amount: 0,
          total_amount: 999,
          wht_amount: 0,
          net_payable: 999,
        },
        p_invoice_ids: [inv.id],
      });
      expect(error).not.toBeNull();
      expect(error!.message).toContain("ฉบับร่าง");

      const bn = await getDocumentAdmin(note.document_id);
      expect(bn.status).toBe("paid");
      expect(Number(bn.subtotal)).not.toBe(999);
      expect(await linkInvoiceIds(note.document_id)).toEqual([inv.id]);
      expect((await getDocumentAdmin(inv.id)).status).toBe("in_billing");
    });

    it("rejects an invoice already held by another active billing note before writing anything", async () => {
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const invA = await createInvoice(cust.id, deal.id);
      const invHeld = await createInvoice(cust.id, deal.id);
      const invB = await createInvoice(cust.id, deal.id);

      const other = await createDraft(cust.id, [invHeld.id], { deal_id: deal.id });
      const note = await createDraft(cust.id, [invA.id], { deal_id: deal.id });

      const { error } = await client.rpc("update_billing_note_with_links", {
        p_user_id: getTestUserId(),
        p_document: {
          id: note.document_id,
          customer_id: cust.id,
          doc_number: docNum("BN-REJECT"),
          issue_date: today(),
          due_date: today(),
          subtotal: 999,
          vat_amount: 0,
          total_amount: 999,
          wht_amount: 0,
          net_payable: 999,
        },
        p_invoice_ids: [invA.id, invHeld.id, invB.id],
      });
      // This fails the validation loop (invHeld is in_billing) before the
      // note UPDATE / link replacement, so it proves no partial writes on
      // validation failure. See the next test for a post-write rollback.
      expect(error).not.toBeNull();

      const bn = await getDocumentAdmin(note.document_id);
      expect(Number(bn.subtotal)).not.toBe(999);
      expect(await linkInvoiceIds(note.document_id)).toEqual([invA.id]);
      expect(await linkInvoiceIds(other.document_id)).toEqual([invHeld.id]);
      expect((await getDocumentAdmin(invA.id)).status).toBe("in_billing");
      expect((await getDocumentAdmin(invHeld.id)).status).toBe("in_billing");
      expect((await getDocumentAdmin(invB.id)).status).toBe("sent");
    });

    it("rolls back created deal and note update when the doc_number collides mid-transaction", async () => {
      const cust = await createCustomer();
      const duplicateNumber = docNum("BN-DUP");
      await createDocument({
        id: uid(),
        deal_id: null,
        customer_id: cust.id,
        doc_type: "billing_note",
        doc_number: duplicateNumber,
        status: "draft",
        issue_date: today(),
        subtotal: 1,
        vat_amount: 0,
        total_amount: 1,
        wht_amount: 0,
        net_payable: 1,
      });

      const targetNumber = docNum("BN-TARGET");
      const target = await createDocument({
        id: uid(),
        deal_id: null,
        customer_id: cust.id,
        doc_type: "billing_note",
        doc_number: targetNumber,
        status: "draft",
        issue_date: today(),
        subtotal: 1,
        vat_amount: 0,
        total_amount: 1,
        wht_amount: 0,
        net_payable: 1,
      });
      // Deal-less invoice makes the RPC resolve/create a new deal before it
      // updates the note — that UPDATE then fails on the duplicate number.
      const invOrphan = await createInvoice(cust.id, null);

      const countDeals = async () => {
        const { data, error } = await client
          .from("deals")
          .select("id")
          .eq("user_id", getTestUserId());
        if (error) throw error;
        return (data || []).length;
      };
      const dealsBefore = await countDeals();

      const { error } = await client.rpc("update_billing_note_with_links", {
        p_user_id: getTestUserId(),
        p_document: {
          id: target.id,
          customer_id: cust.id,
          doc_number: duplicateNumber,
          issue_date: today(),
          due_date: today(),
          subtotal: 999,
          vat_amount: 0,
          total_amount: 999,
          wht_amount: 0,
          net_payable: 999,
        },
        p_invoice_ids: [invOrphan.id],
      });
      expect(error).not.toBeNull();

      // The deal inserted during deal resolution was rolled back with the
      // failed note UPDATE; the note, link and invoice are untouched.
      expect(await countDeals()).toBe(dealsBefore);
      const bn = await getDocumentAdmin(target.id);
      expect(bn.deal_id).toBeNull();
      expect(bn.doc_number).toBe(targetNumber);
      expect(Number(bn.subtotal)).toBe(1);
      expect(await linkInvoiceIds(target.id)).toEqual([]);
      const invAfter = await getDocumentAdmin(invOrphan.id);
      expect(invAfter.status).toBe("sent");
      expect(invAfter.deal_id).toBeNull();
    });
  });

  describe("create_invoice_from_sources", () => {
    async function setupSentQuotation() {
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const qt = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "quotation",
        doc_number: docNum("QT"),
        status: "sent",
        issue_date: today(),
      });
      await createLineItems([
        {
          document_id: qt.id,
          user_id: getTestUserId(),
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 10,
          line_total: 1000,
          sort_order: 0,
        },
      ]);
      const qtLine = (await getLineItems(qt.id))[0];
      return { cust, deal, qt, qtLine };
    }

    function invoiceLines(qt: any, qtLine: any, quantity: number, itemId?: string | null) {
      return buildPayload({
        mode: "detail",
        sources: [
          buildSource(qt, [
            {
              id: qtLine.id,
              item_name: qtLine.item_name,
              item_type: qtLine.item_type,
              unit: qtLine.unit,
              unit_price: Number(qtLine.unit_price),
              quantity,
              source_quantity: Number(qtLine.quantity),
              source_unit_price: Number(qtLine.unit_price),
            },
          ]),
        ],
        itemIdBySourceLine: itemId ? { [qtLine.id]: itemId } : undefined,
      }) as any[];
    }

    it("bills partially (quotation stays sent), then fully (quotation converts) and deducts stock", async () => {
      const item = await createItem(100);
      const { cust, deal, qt, qtLine } = await setupSentQuotation();
      // Attach the catalog item to the quotation line for stock deduction.
      await client.from("document_line_items").update({ item_id: item.id }).eq("id", qtLine.id);

      const base = {
        p_user_id: getTestUserId(),
        p_document: {
          doc_type: "invoice",
          status: "sent",
          customer_id: cust.id,
          deal_id: deal.id,
          doc_number: docNum("INV"),
          issue_date: today(),
          vat_registered: false,
          vat_rate: 7,
          wht_rate: 0,
          subtotal: 0,
          vat_amount: 0,
          total_amount: 0,
          wht_amount: 0,
          net_payable: 0,
        },
      };

      const first = await client.rpc("create_invoice_from_sources", {
        ...base,
        p_lines: invoiceLines(qt, qtLine, 4, item.id),
        p_source_ids: [qt.id],
      });
      expect(first.error).toBeNull();
      const firstRecord = Array.isArray(first.data) ? first.data[0] : first.data;

      expect((await getDocumentAdmin(qt.id)).status).toBe("sent");
      expect((await getDocumentAdmin(firstRecord.document_id)).status).toBe("sent");
      expect((await getItem(item.id)).stock_count).toBe(96); // stock deducted in-RPC
      // The real detail payload carries a qty-0 group marker; it must not
      // count as coverage (source stays sent above).
      const firstLines = await getLineItems(firstRecord.document_id);
      expect(
        firstLines.some(
          (line) =>
            line.source_document_id === qt.id &&
            line.source_line_item_id === null &&
            Number(line.quantity) === 0,
        ),
      ).toBe(true);
      expect(
        firstLines.some(
          (line) =>
            line.source_document_id === qt.id &&
            line.source_line_item_id === qtLine.id &&
            Number(line.quantity) === 4,
        ),
      ).toBe(true);

      const second = await client.rpc("create_invoice_from_sources", {
        ...base,
        p_document: { ...base.p_document, doc_number: docNum("INV") },
        p_lines: invoiceLines(qt, qtLine, 6, item.id),
        p_source_ids: [qt.id],
      });
      expect(second.error).toBeNull();
      expect((await getDocumentAdmin(qt.id)).status).toBe("converted");
      expect((await getItem(item.id)).stock_count).toBe(90);
    });

    it("rejects over-billing and persists nothing", async () => {
      const { cust, deal, qt, qtLine } = await setupSentQuotation();
      const before = await countDocuments("invoice");

      const { error } = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: {
          doc_type: "invoice",
          status: "sent",
          customer_id: cust.id,
          deal_id: deal.id,
          doc_number: docNum("INV"),
          issue_date: today(),
        },
        p_lines: invoiceLines(qt, qtLine, 11),
        p_source_ids: [qt.id],
      });

      expect(error).not.toBeNull();
      expect(error!.message).toContain("มากกว่ายอดคงเหลือ");
      expect(await countDocuments("invoice")).toBe(before);
      expect((await getDocumentAdmin(qt.id)).status).toBe("sent");
    });

    it("bills a delivery note, links it, converts it, and cascades the quotation", async () => {
      const { cust, deal, qt, qtLine } = await setupSentQuotation();
      const dn = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "delivery_note",
        doc_number: docNum("DN"),
        status: "sent",
        issue_date: today(),
        converted_from_id: qt.id,
      });
      await createLineItems([
        {
          document_id: dn.id,
          user_id: getTestUserId(),
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 10,
          line_total: 1000,
          source_document_id: qt.id,
          source_line_item_id: qtLine.id,
          sort_order: 0,
        },
      ]);
      const dnLine = (await getLineItems(dn.id))[0];

      const { data, error } = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: {
          doc_type: "invoice",
          status: "sent",
          customer_id: cust.id,
          deal_id: deal.id,
          doc_number: docNum("INV"),
          issue_date: today(),
        },
        p_lines: buildPayload({
          mode: "detail",
          sources: [
            buildSource(dn, [
              {
                id: dnLine.id,
                item_name: dnLine.item_name,
                item_type: dnLine.item_type,
                unit: dnLine.unit,
                unit_price: 100,
                quantity: 10,
                source_quantity: 10,
              },
            ]),
          ],
        }) as any[],
        p_source_ids: [dn.id],
      });
      expect(error).toBeNull();
      const record = Array.isArray(data) ? data[0] : data;

      const { data: links } = await client
        .from("invoice_delivery_notes")
        .select("*")
        .eq("invoice_id", record.document_id);
      expect(links || []).toHaveLength(1);
      expect((await getDocumentAdmin(dn.id)).status).toBe("converted");
      expect((await getDocumentAdmin(qt.id)).status).toBe("converted");
    });

    it("keeps a delivery note sent on partial detail billing and cascades the quotation only when fully billed", async () => {
      const { cust, deal, qt, qtLine } = await setupSentQuotation();
      const dn = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "delivery_note",
        doc_number: docNum("DN"),
        status: "sent",
        issue_date: today(),
        converted_from_id: qt.id,
      });
      await createLineItems([
        {
          document_id: dn.id,
          user_id: getTestUserId(),
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 10,
          line_total: 1000,
          sort_order: 0,
          source_document_id: qt.id,
          source_line_item_id: qtLine.id,
        },
      ]);
      const dnLine = (await getLineItems(dn.id))[0];

      const baseDocument = {
        doc_type: "invoice",
        status: "sent",
        customer_id: cust.id,
        deal_id: deal.id,
        issue_date: today(),
      };
      const detailLines = (quantity: number) =>
        buildPayload({
          mode: "detail",
          sources: [
            buildSource(dn, [
              {
                id: dnLine.id,
                item_name: dnLine.item_name,
                unit_price: 100,
                quantity,
                source_quantity: 10,
              },
            ]),
          ],
        }) as any[];

      const first = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: { ...baseDocument, doc_number: docNum("INV") },
        p_lines: detailLines(4),
        p_source_ids: [dn.id],
      });
      expect(first.error).toBeNull();
      const firstRecord = Array.isArray(first.data) ? first.data[0] : first.data;
      const storedFirst = await getLineItems(firstRecord.document_id);
      expect(
        storedFirst.some(
          (line) =>
            line.source_document_id === dn.id &&
            line.source_line_item_id === null &&
            Number(line.quantity) === 0,
        ),
      ).toBe(true);
      // Partial detail billing: DN stays sent and the quotation cascade does
      // not fire early.
      expect((await getDocumentAdmin(dn.id)).status).toBe("sent");
      expect((await getDocumentAdmin(qt.id)).status).toBe("sent");

      const second = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: { ...baseDocument, doc_number: docNum("INV") },
        p_lines: detailLines(6),
        p_source_ids: [dn.id],
      });
      expect(second.error).toBeNull();
      expect((await getDocumentAdmin(dn.id)).status).toBe("converted");
      expect((await getDocumentAdmin(qt.id)).status).toBe("converted");
    });

    it("does not cascade-convert a quotation when a fully billed DN covers only part of the quote", async () => {
      const { cust, deal, qt, qtLine } = await setupSentQuotation();
      const dn = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "delivery_note",
        doc_number: docNum("DN"),
        status: "sent",
        issue_date: today(),
        converted_from_id: qt.id,
      });
      await createLineItems([
        {
          document_id: dn.id,
          user_id: getTestUserId(),
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 4,
          line_total: 400,
          sort_order: 0,
          source_document_id: qt.id,
          source_line_item_id: qtLine.id,
        },
      ]);
      const dnLine = (await getLineItems(dn.id))[0];
      const lines = buildPayload({
        mode: "detail",
        sources: [
          buildSource(dn, [
            {
              id: dnLine.id,
              item_name: dnLine.item_name,
              item_type: dnLine.item_type,
              unit: dnLine.unit,
              unit_price: 100,
              quantity: 4,
              source_quantity: 4,
              source_unit_price: 100,
            },
          ]),
        ],
      }) as any[];

      const created = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: {
          doc_type: "invoice",
          status: "sent",
          customer_id: cust.id,
          deal_id: deal.id,
          doc_number: docNum("INV"),
          issue_date: today(),
        },
        p_lines: lines,
        p_source_ids: [dn.id],
      });
      expect(created.error).toBeNull();
      // The DN itself is fully billed, but only 4 of the quotation's 10
      // units are covered: the fixed cascade must leave the quote `sent`.
      expect((await getDocumentAdmin(dn.id)).status).toBe("converted");
      expect((await getDocumentAdmin(qt.id)).status).toBe("sent");
    });

    it("rejects reference-mode rows without reference_full_coverage and persists nothing", async () => {
      const { cust, deal, qt, qtLine } = await setupSentQuotation();
      const before = await countDocuments("invoice");
      const refLines = buildPayload({
        mode: "reference",
        sources: [
          buildSource(qt, [
            {
              id: qtLine.id,
              item_name: qtLine.item_name,
              unit_price: 100,
              quantity: 10,
              source_quantity: 10,
            },
          ]),
        ],
      }) as any[];

      const rejected = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: {
          doc_type: "invoice",
          status: "sent",
          customer_id: cust.id,
          deal_id: deal.id,
          doc_number: docNum("INV"),
          issue_date: today(),
        },
        p_lines: refLines,
        p_source_ids: [qt.id],
      });
      expect(rejected.error).not.toBeNull();
      expect(rejected.error!.message).toContain(
        "โหมดอ้างอิงออกได้เฉพาะเมื่อออกบิลเต็มจำนวนเอกสารต้นทาง",
      );
      expect(await countDocuments("invoice")).toBe(before);
      expect((await getDocumentAdmin(qt.id)).status).toBe("sent");

      const accepted = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: {
          doc_type: "invoice",
          status: "sent",
          customer_id: cust.id,
          deal_id: deal.id,
          doc_number: docNum("INV"),
          issue_date: today(),
          reference_full_coverage: true,
        },
        p_lines: refLines,
        p_source_ids: [qt.id],
      });
      expect(accepted.error).toBeNull();
      expect((await getDocumentAdmin(qt.id)).status).toBe("converted");
    });

    it("rejects reference mode after partial detail billing and mixed reference/detail rows for one source", async () => {
      const { cust, deal, qt, qtLine } = await setupSentQuotation();
      const detailLines = buildPayload({
        mode: "detail",
        sources: [
          buildSource(qt, [
            {
              id: qtLine.id,
              item_name: qtLine.item_name,
              unit_price: 100,
              quantity: 4,
              source_quantity: 10,
            },
          ]),
        ],
      }) as any[];
      const first = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: {
          doc_type: "invoice",
          status: "sent",
          customer_id: cust.id,
          deal_id: deal.id,
          doc_number: docNum("INV"),
          issue_date: today(),
        },
        p_lines: detailLines,
        p_source_ids: [qt.id],
      });
      expect(first.error).toBeNull();
      expect((await getDocumentAdmin(qt.id)).status).toBe("sent");

      const before = await countDocuments("invoice");
      const partialRefLines = buildPayload({
        mode: "reference",
        sources: [
          buildSource(qt, [
            {
              id: qtLine.id,
              item_name: qtLine.item_name,
              unit_price: 100,
              quantity: 6,
              source_quantity: 10,
            },
          ]),
        ],
      }) as any[];
      const rejectedRef = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: {
          doc_type: "invoice",
          status: "sent",
          customer_id: cust.id,
          deal_id: deal.id,
          doc_number: docNum("INV"),
          issue_date: today(),
          reference_full_coverage: true,
        },
        p_lines: partialRefLines,
        p_source_ids: [qt.id],
      });
      expect(rejectedRef.error).not.toBeNull();
      expect(rejectedRef.error!.message).toContain("มีการออกบิลไปแล้วบางส่วน");
      expect(await countDocuments("invoice")).toBe(before);
      expect((await getDocumentAdmin(qt.id)).status).toBe("sent");

      // A fresh quotation: mixing reference and detail rows for the same
      // source in one invoice is rejected as well.
      const fresh = await setupSentQuotation();
      const freshDetail = buildPayload({
        mode: "detail",
        sources: [
          buildSource(fresh.qt, [
            {
              id: fresh.qtLine.id,
              item_name: fresh.qtLine.item_name,
              unit_price: 100,
              quantity: 10,
              source_quantity: 10,
            },
          ]),
        ],
      }) as any[];
      const freshRef = buildPayload({
        mode: "reference",
        sources: [
          buildSource(fresh.qt, [
            {
              id: fresh.qtLine.id,
              item_name: fresh.qtLine.item_name,
              unit_price: 100,
              quantity: 10,
              source_quantity: 10,
            },
          ]),
        ],
      }) as any[];
      const mixed = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: {
          doc_type: "invoice",
          status: "sent",
          customer_id: fresh.cust.id,
          deal_id: fresh.deal.id,
          doc_number: docNum("INV"),
          issue_date: today(),
          reference_full_coverage: true,
        },
        p_lines: [...freshDetail, ...freshRef],
        p_source_ids: [fresh.qt.id],
      });
      expect(mixed.error).not.toBeNull();
      expect(mixed.error!.message).toContain(
        "ไม่สามารถใช้โหมดอ้างอิงร่วมกับรายการรายละเอียดของเอกสารต้นทางเดียวกันได้",
      );
      expect((await getDocumentAdmin(fresh.qt.id)).status).toBe("sent");
    });

    it("combines delivery notes from multiple deals — DNs stay in their deals", async () => {
      const cust = await createCustomer();
      const dealA = await createDeal(cust.id);
      const dealB = await createDeal(cust.id);
      const dns: any[] = [];
      const lines: any[] = [];
      for (const deal of [dealA, dealB]) {
        const dn = await createDocument({
          id: uid(),
          deal_id: deal.id,
          customer_id: cust.id,
          doc_type: "delivery_note",
          doc_number: docNum("DN"),
          status: "sent",
          issue_date: today(),
        });
        await createLineItems([
          {
            document_id: dn.id,
            user_id: getTestUserId(),
            item_name: "Widget",
            item_type: "product",
            unit: "piece",
            unit_price: 100,
            quantity: 5,
            line_total: 500,
            sort_order: 0,
          },
        ]);
        const dnLine = (await getLineItems(dn.id))[0];
        dns.push(dn);
        lines.push({
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 5,
          line_total: 500,
          source_document_id: dn.id,
          source_line_item_id: dnLine.id,
          sort_order: lines.length,
        });
      }

      const { data, error } = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: {
          doc_type: "invoice",
          status: "sent",
          customer_id: cust.id,
          deal_id: null,
          doc_number: docNum("INV"),
          issue_date: today(),
          title: cust.name,
        },
        p_lines: lines,
        p_source_ids: dns.map((dn) => dn.id),
      });
      expect(error).toBeNull();
      const record = Array.isArray(data) ? data[0] : data;

      // Invoice lives on a NEW deal, not either source deal.
      expect(record.deal_id).toBeTruthy();
      expect(record.deal_id).not.toBe(dealA.id);
      expect(record.deal_id).not.toBe(dealB.id);

      // DNs stay in their original deals, fully billed → converted.
      expect((await getDocumentAdmin(dns[0].id)).deal_id).toBe(dealA.id);
      expect((await getDocumentAdmin(dns[1].id)).deal_id).toBe(dealB.id);
      expect((await getDocumentAdmin(dns[0].id)).status).toBe("converted");
      expect((await getDocumentAdmin(dns[1].id)).status).toBe("converted");

      const { data: links } = await client
        .from("invoice_delivery_notes")
        .select("*")
        .eq("invoice_id", record.document_id);
      expect(links || []).toHaveLength(2);
    });

    it("rejects a delivery note that belongs to a different customer", async () => {
      const cust = await createCustomer();
      const otherCust = await createCustomer("Other Customer");
      const dn = await createDocument({
        id: uid(),
        customer_id: otherCust.id,
        doc_type: "delivery_note",
        doc_number: docNum("DN"),
        status: "sent",
        issue_date: today(),
      });
      await createLineItems([
        {
          document_id: dn.id,
          user_id: getTestUserId(),
          item_name: "Widget",
          unit: "piece",
          unit_price: 100,
          quantity: 1,
          line_total: 100,
          sort_order: 0,
        },
      ]);
      const dnLine = (await getLineItems(dn.id))[0];

      const { error } = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: {
          doc_type: "invoice",
          status: "sent",
          customer_id: cust.id,
          deal_id: null,
          doc_number: docNum("INV"),
          issue_date: today(),
        },
        p_lines: [
          {
            item_name: "Widget",
            unit: "piece",
            unit_price: 100,
            quantity: 1,
            line_total: 100,
            source_document_id: dn.id,
            source_line_item_id: dnLine.id,
            sort_order: 0,
          },
        ],
        p_source_ids: [dn.id],
      });
      expect(error).not.toBeNull();
      expect(error!.message).toContain("different customer");
    });

    it("marks a delivery note converted when billed in reference mode, and restores it on void", async () => {
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const dn = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "delivery_note",
        doc_number: docNum("DN"),
        status: "sent",
        issue_date: today(),
      });
      await createLineItems([
        {
          document_id: dn.id,
          user_id: getTestUserId(),
          item_name: "ค่าบริการรายเดือน",
          item_type: "service",
          unit: "เดือน",
          unit_price: 120,
          quantity: 1,
          line_total: 120,
          sort_order: 0,
        },
      ]);

      const dnLine = (await getLineItems(dn.id))[0];

      // Ref-mode: one summary invoice line per delivery note, no source_line_item_id.
      const refLines = buildPayload({
        mode: "reference",
        sources: [
          buildSource(dn, [
            {
              id: dnLine.id,
              item_name: "ค่าบริการรายเดือน",
              item_type: "service",
              unit: "เดือน",
              unit_price: 120,
              quantity: 1,
              source_quantity: 1,
            },
          ]),
        ],
      }) as any[];
      expect(refLines).toHaveLength(1);
      expect(refLines[0]).toMatchObject({
        source_document_id: dn.id,
        source_line_item_id: null,
        quantity: 1,
      });

      const { data, error } = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: {
          doc_type: "invoice",
          status: "sent",
          customer_id: cust.id,
          deal_id: null,
          doc_number: docNum("INV"),
          issue_date: today(),
          title: `ออกบิลรวม ${cust.name}`,
          reference_full_coverage: true,
        },
        p_lines: refLines,
        p_source_ids: [dn.id],
      });
      expect(error).toBeNull();
      const record = Array.isArray(data) ? data[0] : data;

      // DN is fully billed in ref-mode -> converted (cannot be billed twice).
      expect((await getDocumentAdmin(dn.id)).status).toBe("converted");

      // Voiding the invoice and reverting releases the DN back to unbilled.
      await client.from("documents").update({ status: "voided" }).eq("id", record.document_id);
      const { error: revertError } = await client.rpc("revert_invoice_sources", {
        p_invoice_id: record.document_id,
        p_user_id: getTestUserId(),
      });
      expect(revertError).toBeNull();
      expect((await getDocumentAdmin(dn.id)).status).toBe("sent");
    });
  });

  describe("revert_invoice_sources", () => {
    it("restores both quotations when a multi-source invoice is voided", async () => {
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const lines: any[] = [];
      const sourceIds: string[] = [];
      for (const name of ["A", "B"]) {
        const qt = await createDocument({
          id: uid(),
          deal_id: deal.id,
          customer_id: cust.id,
          doc_type: "quotation",
          doc_number: docNum("QT"),
          status: "sent",
          issue_date: today(),
        });
        await createLineItems([
          {
            document_id: qt.id,
            user_id: getTestUserId(),
            item_name: `Item ${name}`,
            item_type: "product",
            unit: "piece",
            unit_price: 100,
            quantity: 5,
            line_total: 500,
            sort_order: 0,
          },
        ]);
        const qtLine = (await getLineItems(qt.id))[0];
        lines.push({
          item_name: `Item ${name}`,
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 5,
          line_total: 500,
          source_document_id: qt.id,
          source_line_item_id: qtLine.id,
          sort_order: lines.length,
        });
        sourceIds.push(qt.id);
      }

      const { data, error } = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: {
          doc_type: "invoice",
          status: "sent",
          customer_id: cust.id,
          deal_id: deal.id,
          doc_number: docNum("INV"),
          issue_date: today(),
        },
        p_lines: lines,
        p_source_ids: sourceIds,
      });
      expect(error).toBeNull();
      const record = Array.isArray(data) ? data[0] : data;
      expect((await getDocumentAdmin(sourceIds[0])).status).toBe("converted");
      expect((await getDocumentAdmin(sourceIds[1])).status).toBe("converted");

      // Void the invoice, then restore its sources.
      const { error: voidError } = await client
        .from("documents")
        .update({ status: "voided" })
        .eq("id", record.document_id);
      expect(voidError).toBeNull();

      const { error: revertError } = await client.rpc("revert_invoice_sources", {
        p_invoice_id: record.document_id,
        p_user_id: getTestUserId(),
      });
      expect(revertError).toBeNull();

      expect((await getDocumentAdmin(sourceIds[0])).status).toBe("sent");
      expect((await getDocumentAdmin(sourceIds[1])).status).toBe("sent");
    });

    it("keeps a quotation converted while another active invoice still bills it fully", async () => {
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const qt = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "quotation",
        doc_number: docNum("QT"),
        status: "sent",
        issue_date: today(),
      });
      await createLineItems([
        {
          document_id: qt.id,
          user_id: getTestUserId(),
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 10,
          line_total: 1000,
          sort_order: 0,
        },
      ]);
      const qtLine = (await getLineItems(qt.id))[0];
      const qtLineRef = { source_document_id: qt.id, source_line_item_id: qtLine.id };

      // Active invoice bills the full quantity.
      const active = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "invoice",
        doc_number: docNum("INV"),
        status: "sent",
        issue_date: today(),
      });
      await createLineItems([
        {
          document_id: active.id,
          user_id: getTestUserId(),
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 10,
          line_total: 1000,
          sort_order: 0,
          ...qtLineRef,
        },
      ]);
      // A second invoice that references the same line, then voided.
      const doomed = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "invoice",
        doc_number: docNum("INV"),
        status: "sent",
        issue_date: today(),
      });
      await createLineItems([
        {
          document_id: doomed.id,
          user_id: getTestUserId(),
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 5,
          line_total: 500,
          sort_order: 0,
          ...qtLineRef,
        },
      ]);
      const { error: voidError } = await client
        .from("documents")
        .update({ status: "voided" })
        .eq("id", doomed.id);
      expect(voidError).toBeNull();

      // Start from the converted state this test is about.
      const { error: convertError } = await client
        .from("documents")
        .update({ status: "converted" })
        .eq("id", qt.id);
      expect(convertError).toBeNull();

      const { error: revertError } = await client.rpc("revert_invoice_sources", {
        p_invoice_id: doomed.id,
        p_user_id: getTestUserId(),
      });
      expect(revertError).toBeNull();

      // The active invoice still fully covers the quotation.
      expect((await getDocumentAdmin(qt.id)).status).toBe("converted");
    });

    it("restores a delivery note to sent when one of two active partial invoices is voided", async () => {
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const dn = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "delivery_note",
        doc_number: docNum("DN"),
        status: "sent",
        issue_date: today(),
      });
      await createLineItems([
        {
          document_id: dn.id,
          user_id: getTestUserId(),
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 10,
          line_total: 1000,
          sort_order: 0,
        },
      ]);
      const dnLine = (await getLineItems(dn.id))[0];
      const detailPayload = (quantity: number) =>
        buildPayload({
          mode: "detail",
          sources: [
            buildSource(dn, [
              {
                id: dnLine.id,
                item_name: "Widget",
                unit_price: 100,
                quantity,
                source_quantity: 10,
              },
            ]),
          ],
        }) as any[];
      const baseDocument = {
        doc_type: "invoice",
        status: "sent",
        customer_id: cust.id,
        deal_id: deal.id,
        issue_date: today(),
      };

      const invoiceA = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: { ...baseDocument, doc_number: docNum("INV") },
        p_lines: detailPayload(5),
        p_source_ids: [dn.id],
      });
      expect(invoiceA.error).toBeNull();
      const recordA = Array.isArray(invoiceA.data) ? invoiceA.data[0] : invoiceA.data;
      expect((await getDocumentAdmin(dn.id)).status).toBe("sent");

      const invoiceB = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: { ...baseDocument, doc_number: docNum("INV") },
        p_lines: detailPayload(5),
        p_source_ids: [dn.id],
      });
      expect(invoiceB.error).toBeNull();
      const recordB = Array.isArray(invoiceB.data) ? invoiceB.data[0] : invoiceB.data;
      expect((await getDocumentAdmin(dn.id)).status).toBe("converted");

      // Void A: B's active link remains, but B only bills 5 of 10 → the DN
      // must restore to sent (old link-presence check kept it converted).
      const { error: voidError } = await client
        .from("documents")
        .update({ status: "voided" })
        .eq("id", recordA.document_id);
      expect(voidError).toBeNull();
      const { error: revertError } = await client.rpc("revert_invoice_sources", {
        p_invoice_id: recordA.document_id,
        p_user_id: getTestUserId(),
      });
      expect(revertError).toBeNull();
      expect((await getDocumentAdmin(dn.id)).status).toBe("sent");

      // Void B as well: no active coverage remains; DN stays sent.
      const { error: voidBError } = await client
        .from("documents")
        .update({ status: "voided" })
        .eq("id", recordB.document_id);
      expect(voidBError).toBeNull();
      const { error: revertBError } = await client.rpc("revert_invoice_sources", {
        p_invoice_id: recordB.document_id,
        p_user_id: getTestUserId(),
      });
      expect(revertBError).toBeNull();
      expect((await getDocumentAdmin(dn.id)).status).toBe("sent");
    });

    it("keeps a quotation converted when an active reference invoice remains after voiding another invoice", async () => {
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const qt = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "quotation",
        doc_number: docNum("QT"),
        status: "sent",
        issue_date: today(),
      });
      await createLineItems([
        {
          document_id: qt.id,
          user_id: getTestUserId(),
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 10,
          line_total: 1000,
          sort_order: 0,
        },
      ]);
      const qtLine = (await getLineItems(qt.id))[0];

      // Active reference-mode invoice fully covers the quotation.
      const refLines = buildPayload({
        mode: "reference",
        sources: [
          buildSource(qt, [
            {
              id: qtLine.id,
              item_name: "Widget",
              unit_price: 100,
              quantity: 10,
              source_quantity: 10,
            },
          ]),
        ],
      }) as any[];
      const refInvoice = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: {
          doc_type: "invoice",
          status: "sent",
          customer_id: cust.id,
          deal_id: deal.id,
          doc_number: docNum("INV"),
          issue_date: today(),
          reference_full_coverage: true,
        },
        p_lines: refLines,
        p_source_ids: [qt.id],
      });
      expect(refInvoice.error).toBeNull();
      expect((await getDocumentAdmin(qt.id)).status).toBe("converted");

      // A legacy/direct partial detail invoice also references the quote.
      const legacyPartial = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "invoice",
        doc_number: docNum("INV"),
        status: "sent",
        issue_date: today(),
      });
      await createLineItems([
        {
          document_id: legacyPartial.id,
          user_id: getTestUserId(),
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 5,
          line_total: 500,
          sort_order: 0,
          source_document_id: qt.id,
          source_line_item_id: qtLine.id,
        },
      ]);

      const { error: voidError } = await client
        .from("documents")
        .update({ status: "voided" })
        .eq("id", legacyPartial.id);
      expect(voidError).toBeNull();
      const { error: revertError } = await client.rpc("revert_invoice_sources", {
        p_invoice_id: legacyPartial.id,
        p_user_id: getTestUserId(),
      });
      expect(revertError).toBeNull();

      // Reference invoice is still active and covers the whole quotation.
      expect((await getDocumentAdmin(qt.id)).status).toBe("converted");
    });

    it("keeps a delivery note converted when an active reference invoice remains after voiding a detail invoice", async () => {
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const dn = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "delivery_note",
        doc_number: docNum("DN"),
        status: "converted",
        issue_date: today(),
      });
      await createLineItems([
        {
          document_id: dn.id,
          user_id: getTestUserId(),
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 10,
          line_total: 1000,
          sort_order: 0,
        },
      ]);
      const dnLine = (await getLineItems(dn.id))[0];

      // Active reference-mode invoice (legacy/direct row without a link) —
      // a positive summary row for the whole DN.
      const activeRef = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "invoice",
        doc_number: docNum("INV"),
        status: "sent",
        issue_date: today(),
      });
      await createLineItems([
        {
          document_id: activeRef.id,
          user_id: getTestUserId(),
          item_name: `ใบส่งของ ${dn.doc_number}`,
          item_type: "service",
          unit: "",
          unit_price: 1000,
          quantity: 1,
          line_total: 1000,
          sort_order: 0,
          source_document_id: dn.id,
          source_line_item_id: null,
        },
      ]);

      // Another legacy/direct partial detail invoice on the same DN.
      const legacyDetail = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "invoice",
        doc_number: docNum("INV"),
        status: "sent",
        issue_date: today(),
      });
      await createLineItems([
        {
          document_id: legacyDetail.id,
          user_id: getTestUserId(),
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 5,
          line_total: 500,
          sort_order: 0,
          source_document_id: dn.id,
          source_line_item_id: dnLine.id,
        },
      ]);

      const { error: voidError } = await client
        .from("documents")
        .update({ status: "voided" })
        .eq("id", legacyDetail.id);
      expect(voidError).toBeNull();
      const { error: revertError } = await client.rpc("revert_invoice_sources", {
        p_invoice_id: legacyDetail.id,
        p_user_id: getTestUserId(),
      });
      expect(revertError).toBeNull();

      // The active positive reference row still covers the whole DN.
      expect((await getDocumentAdmin(dn.id)).status).toBe("converted");
    });

    it("restores a quotation converted only through the DN cascade when its DN is no longer fully billed", async () => {
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const qt = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "quotation",
        doc_number: docNum("QT"),
        status: "sent",
        issue_date: today(),
      });
      await createLineItems([
        {
          document_id: qt.id,
          user_id: getTestUserId(),
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 10,
          line_total: 1000,
          sort_order: 0,
        },
      ]);
      const qtLine = (await getLineItems(qt.id))[0];
      const dn = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "delivery_note",
        doc_number: docNum("DN"),
        status: "sent",
        issue_date: today(),
        converted_from_id: qt.id,
      });
      await createLineItems([
        {
          document_id: dn.id,
          user_id: getTestUserId(),
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 10,
          line_total: 1000,
          sort_order: 0,
          source_document_id: qt.id,
          source_line_item_id: qtLine.id,
        },
      ]);
      const dnLine = (await getLineItems(dn.id))[0];
      const detailLines = buildPayload({
        mode: "detail",
        sources: [
          buildSource(dn, [
            {
              id: dnLine.id,
              item_name: "Widget",
              unit_price: 100,
              quantity: 10,
              source_quantity: 10,
            },
          ]),
        ],
      }) as any[];
      const created = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: {
          doc_type: "invoice",
          status: "sent",
          customer_id: cust.id,
          deal_id: deal.id,
          doc_number: docNum("INV"),
          issue_date: today(),
        },
        p_lines: detailLines,
        p_source_ids: [dn.id],
      });
      expect(created.error).toBeNull();
      const record = Array.isArray(created.data) ? created.data[0] : created.data;
      expect((await getDocumentAdmin(dn.id)).status).toBe("converted");
      expect((await getDocumentAdmin(qt.id)).status).toBe("converted");

      const { error: voidError } = await client
        .from("documents")
        .update({ status: "voided" })
        .eq("id", record.document_id);
      expect(voidError).toBeNull();
      const { error: revertError } = await client.rpc("revert_invoice_sources", {
        p_invoice_id: record.document_id,
        p_user_id: getTestUserId(),
      });
      expect(revertError).toBeNull();
      expect((await getDocumentAdmin(dn.id)).status).toBe("sent");
      expect((await getDocumentAdmin(qt.id)).status).toBe("sent");
    });

    it("leaves a quotation sent when a partial-delivery cascade invoice is voided and reverted", async () => {
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const qt = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "quotation",
        doc_number: docNum("QT"),
        status: "sent",
        issue_date: today(),
      });
      await createLineItems([
        {
          document_id: qt.id,
          user_id: getTestUserId(),
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 10,
          line_total: 1000,
          sort_order: 0,
        },
      ]);
      const qtLine = (await getLineItems(qt.id))[0];
      const dn = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "delivery_note",
        doc_number: docNum("DN"),
        status: "sent",
        issue_date: today(),
        converted_from_id: qt.id,
      });
      await createLineItems([
        {
          document_id: dn.id,
          user_id: getTestUserId(),
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 4,
          line_total: 400,
          sort_order: 0,
          source_document_id: qt.id,
          source_line_item_id: qtLine.id,
        },
      ]);
      const dnLine = (await getLineItems(dn.id))[0];
      const created = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: {
          doc_type: "invoice",
          status: "sent",
          customer_id: cust.id,
          deal_id: deal.id,
          doc_number: docNum("INV"),
          issue_date: today(),
        },
        p_lines: buildPayload({
          mode: "detail",
          sources: [
            buildSource(dn, [
              {
                id: dnLine.id,
                item_name: dnLine.item_name,
                item_type: dnLine.item_type,
                unit: dnLine.unit,
                unit_price: 100,
                quantity: 4,
                source_quantity: 4,
                source_unit_price: 100,
              },
            ]),
          ],
        }) as any[],
        p_source_ids: [dn.id],
      });
      expect(created.error).toBeNull();
      const record = Array.isArray(created.data) ? created.data[0] : created.data;
      expect((await getDocumentAdmin(dn.id)).status).toBe("converted");
      expect((await getDocumentAdmin(qt.id)).status).toBe("sent");

      const { error: voidError } = await client
        .from("documents")
        .update({ status: "voided" })
        .eq("id", record.document_id);
      expect(voidError).toBeNull();
      const { error: revertError } = await client.rpc("revert_invoice_sources", {
        p_invoice_id: record.document_id,
        p_user_id: getTestUserId(),
      });
      expect(revertError).toBeNull();
      expect((await getDocumentAdmin(dn.id)).status).toBe("sent");
      expect((await getDocumentAdmin(qt.id)).status).toBe("sent");
    });

    it("tracks multiple delivery-note cascades and restores the quotation when one DN reverts", async () => {
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const qt = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "quotation",
        doc_number: docNum("QT"),
        status: "sent",
        issue_date: today(),
      });
      await createLineItems([
        {
          document_id: qt.id,
          user_id: getTestUserId(),
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 10,
          line_total: 1000,
          sort_order: 0,
        },
      ]);

      const dns: any[] = [];
      const dnLines: any[] = [];
      for (let index = 0; index < 2; index++) {
        const dn = await createDocument({
          id: uid(),
          deal_id: deal.id,
          customer_id: cust.id,
          doc_type: "delivery_note",
          doc_number: docNum("DN"),
          status: "sent",
          issue_date: today(),
          converted_from_id: qt.id,
        });
        await createLineItems([
          {
            document_id: dn.id,
            user_id: getTestUserId(),
            item_name: `Widget ${index + 1}`,
            item_type: "product",
            unit: "piece",
            unit_price: 100,
            quantity: 5,
            line_total: 500,
            sort_order: 0,
          },
        ]);
        dns.push(dn);
        dnLines.push((await getLineItems(dn.id))[0]);
      }

      const createDetail = async (dnIndex: number) => {
        const dn = dns[dnIndex];
        const line = dnLines[dnIndex];
        const result = await client.rpc("create_invoice_from_sources", {
          p_user_id: getTestUserId(),
          p_document: {
            doc_type: "invoice",
            status: "sent",
            customer_id: cust.id,
            deal_id: deal.id,
            doc_number: docNum("INV"),
            issue_date: today(),
          },
          p_lines: buildPayload({
            mode: "detail",
            sources: [
              buildSource(dn, [
                {
                  id: line.id,
                  item_name: line.item_name,
                  unit_price: 100,
                  quantity: 5,
                  source_quantity: 5,
                },
              ]),
            ],
          }) as any[],
          p_source_ids: [dn.id],
        });
        expect(result.error).toBeNull();
        return Array.isArray(result.data) ? result.data[0] : result.data;
      };

      const firstInvoice = await createDetail(0);
      expect((await getDocumentAdmin(dns[0].id)).status).toBe("converted");
      expect((await getDocumentAdmin(dns[1].id)).status).toBe("sent");
      // Not all DNs converted yet → quotation stays sent.
      expect((await getDocumentAdmin(qt.id)).status).toBe("sent");

      await createDetail(1);
      expect((await getDocumentAdmin(dns[1].id)).status).toBe("converted");
      expect((await getDocumentAdmin(qt.id)).status).toBe("converted");

      const { error: voidError } = await client
        .from("documents")
        .update({ status: "voided" })
        .eq("id", firstInvoice.document_id);
      expect(voidError).toBeNull();
      const { error: revertError } = await client.rpc("revert_invoice_sources", {
        p_invoice_id: firstInvoice.document_id,
        p_user_id: getTestUserId(),
      });
      expect(revertError).toBeNull();
      expect((await getDocumentAdmin(dns[0].id)).status).toBe("sent");
      expect((await getDocumentAdmin(dns[1].id)).status).toBe("converted");
      expect((await getDocumentAdmin(qt.id)).status).toBe("sent");
    });
  });

  describe("confirm_draft_receipt", () => {
    async function setupPaidFlow() {
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const inv = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "invoice",
        doc_number: docNum("INV"),
        status: "sent",
        issue_date: today(),
        subtotal: 1000,
        vat_amount: 70,
        total_amount: 1070,
        net_payable: 1070,
      });
      return { cust, deal, inv };
    }

    async function createDraftReceipt(inv: any, subtotal: number, net: number) {
      return createDocument({
        id: uid(),
        deal_id: inv.deal_id,
        customer_id: inv.customer_id,
        doc_type: "receipt",
        doc_number: docNum("RC"),
        status: "draft",
        issue_date: today(),
        converted_from_id: inv.id,
        vat_registered: true,
        vat_rate: 7,
        wht_rate: 0,
        subtotal,
        vat_amount: Math.round(subtotal * 0.07 * 100) / 100,
        total_amount: subtotal + Math.round(subtotal * 0.07 * 100) / 100,
        wht_amount: 0,
        net_payable: net,
        amount_received: net,
      });
    }

    it("applies the payment, links the receipt, and blocks double confirmation", async () => {
      const { inv } = await setupPaidFlow();
      const receipt = await createDraftReceipt(inv, 400, 428);

      const first = await client.rpc("confirm_draft_receipt", {
        p_receipt_id: receipt.id,
        p_user_id: getTestUserId(),
      });
      expect(first.error).toBeNull();

      const source = await getDocumentAdmin(inv.id);
      expect(source.status).toBe("partially_paid");
      expect(Number(source.amount_received)).toBe(428);
      expect((await getDocumentAdmin(receipt.id)).status).toBe("generated");

      const { data: links } = await client
        .from("receipt_invoices")
        .select("*")
        .eq("receipt_id", receipt.id);
      expect(links || []).toHaveLength(1);

      const second = await client.rpc("confirm_draft_receipt", {
        p_receipt_id: receipt.id,
        p_user_id: getTestUserId(),
      });
      expect(second.error).not.toBeNull();
      expect(second.error!.message).toContain("ถูกยืนยันไปแล้ว");
      expect(Number((await getDocumentAdmin(inv.id)).amount_received)).toBe(428);
    });

    it("rejects over-payment without changing the source", async () => {
      const { inv } = await setupPaidFlow();
      const receipt = await createDraftReceipt(inv, 2000, 2140);

      const { error } = await client.rpc("confirm_draft_receipt", {
        p_receipt_id: receipt.id,
        p_user_id: getTestUserId(),
      });
      expect(error).not.toBeNull();
      expect(error!.message).toContain("เกินยอดค้างชำระ");

      const source = await getDocumentAdmin(inv.id);
      expect(source.status).toBe("sent");
      expect(source.amount_received).toBeNull();
      expect((await getDocumentAdmin(receipt.id)).status).toBe("draft");
    });
  });

  describe("save_adjustment_note", () => {
    async function setupPaidInvoice() {
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const item = await createItem(100);
      const inv = await createDocument({
        id: uid(),
        deal_id: deal.id,
        customer_id: cust.id,
        doc_type: "invoice",
        doc_number: docNum("INV"),
        status: "paid",
        issue_date: today(),
        subtotal: 1000,
        vat_amount: 70,
        total_amount: 1070,
        net_payable: 1070,
      });
      await createLineItems([
        {
          document_id: inv.id,
          user_id: getTestUserId(),
          item_id: item.id,
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 10,
          base_quantity: 10,
          line_total: 1000,
          sort_order: 0,
        },
      ]);
      return { cust, deal, inv, item };
    }

    it("issues a credit note, returns stock, and enforces the over-credit limit server-side", async () => {
      const { cust, deal, inv, item } = await setupPaidInvoice();

      const cnPayload = {
        p_user_id: getTestUserId(),
        p_document: {
          doc_type: "credit_note",
          status: "issued",
          deal_id: deal.id,
          customer_id: cust.id,
          doc_number: docNum("CN"),
          issue_date: today(),
          vat_registered: true,
          vat_rate: 7,
          wht_rate: 0,
          subtotal: 100,
          vat_amount: 7,
          total_amount: 107,
          wht_amount: 0,
          net_payable: 107,
          converted_from_id: inv.id,
        },
        p_lines: [
          {
            item_id: item.id,
            item_name: "Widget",
            item_type: "product",
            unit: "piece",
            unit_price: 10,
            quantity: 10,
            discount_percent: 0,
            discount_amount: 0,
            line_total: 100,
            sort_order: 0,
          },
        ],
      };

      const { data: savedId, error } = await client.rpc("save_adjustment_note", cnPayload);
      expect(error).toBeNull();
      const cnId = typeof savedId === "string" ? savedId : (savedId as any)[0];

      expect((await getDocumentAdmin(cnId)).status).toBe("issued");
      expect((await getItem(item.id)).stock_count).toBe(110); // stock returned in-RPC

      // Server-side over-credit guard: bypassing the client pre-check fails.
      const before = await countDocuments("credit_note");
      const over = await client.rpc("save_adjustment_note", {
        ...cnPayload,
        p_document: { ...cnPayload.p_document, doc_number: docNum("CN"), total_amount: 5000 },
      });
      expect(over.error).not.toBeNull();
      expect(over.error!.message).toContain("เกินกว่าที่จะลดได้");
      expect(await countDocuments("credit_note")).toBe(before);
    });

    it("saves and re-edits a draft without touching stock", async () => {
      const { cust, deal, inv, item } = await setupPaidInvoice();
      const stockBefore = (await getItem(item.id)).stock_count;

      const draft = await client.rpc("save_adjustment_note", {
        p_user_id: getTestUserId(),
        p_document: {
          doc_type: "credit_note",
          status: "draft",
          deal_id: deal.id,
          customer_id: cust.id,
          doc_number: docNum("CN"),
          issue_date: today(),
          vat_registered: false,
          vat_rate: 7,
          wht_rate: 0,
          subtotal: 50,
          vat_amount: 0,
          total_amount: 50,
          wht_amount: 0,
          net_payable: 50,
          converted_from_id: inv.id,
        },
        p_lines: [
          {
            item_id: item.id,
            item_name: "Widget",
            item_type: "product",
            unit: "piece",
            unit_price: 5,
            quantity: 10,
            discount_percent: 0,
            discount_amount: 0,
            line_total: 50,
            sort_order: 0,
          },
        ],
      });
      expect(draft.error).toBeNull();
      const draftId = typeof draft.data === "string" ? draft.data : (draft.data as any)[0];
      expect((await getItem(item.id)).stock_count).toBe(stockBefore);

      // Draft edit: replace the lines in place.
      const edit = await client.rpc("save_adjustment_note", {
        p_user_id: getTestUserId(),
        p_document: {
          id: draftId,
          doc_type: "credit_note",
          status: "draft",
          issue_date: today(),
          subtotal: 20,
          vat_amount: 0,
          total_amount: 20,
          wht_amount: 0,
          net_payable: 20,
          note: "แก้ไขร่าง",
        },
        p_lines: [
          {
            item_id: item.id,
            item_name: "Widget",
            item_type: "product",
            unit: "piece",
            unit_price: 2,
            quantity: 10,
            discount_percent: 0,
            discount_amount: 0,
            line_total: 20,
            sort_order: 0,
          },
        ],
      });
      expect(edit.error).toBeNull();
      const lines = await getLineItems(draftId);
      expect(lines).toHaveLength(1);
      expect(Number(lines[0].line_total)).toBe(20);
      expect((await getItem(item.id)).stock_count).toBe(stockBefore);
    });
  });
});
