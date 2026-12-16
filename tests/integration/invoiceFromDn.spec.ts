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
  getDocumentAdmin,
  getLineItems,
  docNum,
  uid,
} from "./fixtures";
import {
  buildInvoiceLineRecords,
  type InvoiceSource,
} from "../../src/lib/invoiceFromSources";

describe("invoice from DN: variance snapshot + partial billing", () => {
  beforeAll(async () => {
    await ensureTestUser();
    await signInTestUser();
  });
  beforeEach(async () => {
    await resetWorkspace();
  });

  async function setupDn(cust: any, deal: any) {
    const dn = await createDocument({
      id: uid(),
      deal_id: deal.id,
      customer_id: cust.id,
      doc_type: "delivery_note",
      doc_number: docNum("DN"),
      status: "sent",
      issue_date: new Date().toISOString().slice(0, 10),
    });
    await createLineItems([
      {
        document_id: dn.id,
        user_id: getTestUserId(),
        item_name: "Box",
        unit: "piece",
        unit_price: 100,
        quantity: 10, // delivered
        line_total: 1000,
        sort_order: 0,
      },
    ]);
    const lines = await getLineItems(dn.id);
    return { dn, dnLine: lines[0] };
  }

  function detailPayload(opts: {
    dn: any;
    dnLine: any;
    quantity: number;
    unitPrice: number;
    sourceDeliveredQty: number;
    showDnVariance: boolean;
  }) {
    const source: InvoiceSource = {
      id: opts.dn.id,
      refItemName: `ใบส่งของ ${opts.dn.doc_number}`,
      refLineNote: null,
      detailHeaderName: `ใบส่งของ ${opts.dn.doc_number}`,
      detailHeaderNote: null,
      lines: [
        {
          source_line_item_id: opts.dnLine.id,
          item_name: "Box",
          item_type: "product",
          unit: "piece",
          unit_price: opts.unitPrice,
          quantity: opts.quantity,
          source_delivered_qty: opts.sourceDeliveredQty,
          source_unit_price: 100,
        },
      ],
    };
    const p_lines = buildInvoiceLineRecords({
      mode: "detail",
      sources: [source],
      manualLines: [],
    });
    return { source, p_lines };
  }

  it("stores the variance snapshot with a detail group marker and keeps a partially billed DN sent", async () => {
    const cust = await createCustomer();
    const deal = await createDeal(cust.id);
    const { dn, dnLine } = await setupDn(cust, deal);

    const payload = detailPayload({
      dn,
      dnLine,
      quantity: 8, // qty reduced
      unitPrice: 90, // price changed
      sourceDeliveredQty: 10,
      showDnVariance: false,
    });
    expect(payload.p_lines[0]).toMatchObject({
      source_document_id: dn.id,
      source_line_item_id: null,
      quantity: 0,
    });

    const { data, error } = await client.rpc("create_invoice_from_sources", {
      p_user_id: getTestUserId(),
      p_document: {
        doc_type: "invoice",
        status: "sent",
        customer_id: cust.id,
        deal_id: deal.id,
        doc_number: docNum("INV"),
        issue_date: new Date().toISOString().slice(0, 10),
        show_dn_variance: false,
      },
      p_lines: payload.p_lines,
      p_source_ids: [dn.id],
    });
    expect(error).toBeNull();
    const record = Array.isArray(data) ? data[0] : data;

    const lines = await getLineItems(record.document_id);
    const marker = lines.find(
      (line) => line.source_document_id === dn.id && line.source_line_item_id === null,
    );
    expect(marker).toBeTruthy();
    expect(Number(marker.quantity)).toBe(0);

    const invLine = lines.find((line) => line.source_line_item_id === dnLine.id);
    expect(invLine).toBeTruthy();
    expect(Number(invLine.source_delivered_qty)).toBe(10);
    expect(Number(invLine.source_unit_price)).toBe(100);
    expect(Number(invLine.quantity)).toBe(8);
    expect(Number(invLine.unit_price)).toBe(90);
    expect((await getDocumentAdmin(record.document_id)).show_dn_variance).toBe(false);
    // Partial detail billing with a marker -> DN stays 'sent'.
    expect((await getDocumentAdmin(dn.id)).status).toBe("sent");
  });

  it("persists show_dn_variance = true when the user opts in and converts a fully billed DN", async () => {
    const cust = await createCustomer();
    const deal = await createDeal(cust.id);
    const { dn, dnLine } = await setupDn(cust, deal);

    const payload = detailPayload({
      dn,
      dnLine,
      quantity: 10,
      unitPrice: 100,
      sourceDeliveredQty: 10,
      showDnVariance: true,
    });
    const { data, error } = await client.rpc("create_invoice_from_sources", {
      p_user_id: getTestUserId(),
      p_document: {
        doc_type: "invoice",
        status: "sent",
        customer_id: cust.id,
        deal_id: deal.id,
        doc_number: docNum("INV"),
        issue_date: new Date().toISOString().slice(0, 10),
        show_dn_variance: true,
      },
      p_lines: payload.p_lines,
      p_source_ids: [dn.id],
    });
    expect(error).toBeNull();
    const record = Array.isArray(data) ? data[0] : data;

    expect((await getDocumentAdmin(record.document_id)).show_dn_variance).toBe(true);
    const lines = await getLineItems(record.document_id);
    const invLine = lines.find((line) => line.source_line_item_id === dnLine.id);
    expect(invLine).toBeTruthy();
    expect(Number(invLine.source_delivered_qty)).toBe(10);
    expect(Number(invLine.source_unit_price)).toBe(100);
    // Fully billed detail invoice converts the DN.
    expect((await getDocumentAdmin(dn.id)).status).toBe("converted");
  });
});
