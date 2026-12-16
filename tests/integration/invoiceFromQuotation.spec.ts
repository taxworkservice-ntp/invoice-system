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

describe("invoice from quotation: partial billing + variance snapshots", () => {
  beforeAll(async () => {
    await ensureTestUser();
    await signInTestUser();
  });
  beforeEach(async () => {
    await resetWorkspace();
  });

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
      issue_date: new Date().toISOString().slice(0, 10),
    });
    await createLineItems([
      {
        document_id: qt.id,
        user_id: getTestUserId(),
        item_name: "Widget",
        unit: "piece",
        unit_price: 100,
        quantity: 10,
        line_total: 1000,
        sort_order: 0,
      },
    ]);
    const lines = await getLineItems(qt.id);
    return { cust, deal, qt, qtLine: lines[0] };
  }

  /** Real form payload builder: detail mode includes the qty-0 group marker. */
  function invoiceFromQtRpc(opts: {
    cust: any;
    deal: any;
    qt: any;
    qtLine: any;
    quantity: number;
    unitPrice?: number;
    sourceDeliveredQty?: number;
    showDnVariance?: boolean;
  }) {
    const price = opts.unitPrice ?? 100;
    const source: InvoiceSource = {
      id: opts.qt.id,
      refItemName: `ใบเสนอราคา ${opts.qt.doc_number}`,
      refLineNote: null,
      detailHeaderName: `ใบเสนอราคา ${opts.qt.doc_number}`,
      detailHeaderNote: null,
      lines: [
        {
          source_line_item_id: opts.qtLine.id,
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: price,
          quantity: opts.quantity,
          source_delivered_qty: opts.sourceDeliveredQty ?? Number(opts.qtLine.quantity),
          source_unit_price: Number(opts.qtLine.unit_price),
        },
      ],
    };
    const p_lines = buildInvoiceLineRecords({
      mode: "detail",
      sources: [source],
      manualLines: [],
    });
    return client.rpc("create_invoice_from_sources", {
      p_user_id: getTestUserId(),
      p_document: {
        doc_type: "invoice",
        status: "sent",
        customer_id: opts.cust.id,
        deal_id: opts.deal.id,
        doc_number: docNum("INV"),
        issue_date: new Date().toISOString().slice(0, 10),
        show_dn_variance: opts.showDnVariance ?? false,
        converted_from_id: opts.qt.id,
      },
      p_lines,
      p_source_ids: [opts.qt.id],
    });
  }

  it("partial detail billing with a group marker keeps the quotation 'sent'; completing it converts", async () => {
    const { cust, deal, qt, qtLine } = await setupSentQuotation();

    // First invoice bills only part of the quoted quantity (real payload with marker).
    const first = await invoiceFromQtRpc({ cust, deal, qt, qtLine, quantity: 4 });
    expect(first.error).toBeNull();
    const firstRecord = Array.isArray(first.data) ? first.data[0] : first.data;
    const firstLines = await getLineItems(firstRecord.document_id);
    expect(
      firstLines.some(
        (line) =>
          line.source_document_id === qt.id &&
          line.source_line_item_id === null &&
          Number(line.quantity) === 0,
      ),
    ).toBe(true);
    expect((await getDocumentAdmin(qt.id)).status).toBe("sent");

    // Second invoice bills the remaining 6 units; the RPC converts the quotation.
    const second = await invoiceFromQtRpc({ cust, deal, qt, qtLine, quantity: 6 });
    expect(second.error).toBeNull();
    expect((await getDocumentAdmin(qt.id)).status).toBe("converted");
  });

  it("stores variance snapshots on quotation-sourced invoice lines", async () => {
    const { cust, deal, qt, qtLine } = await setupSentQuotation();

    const result = await invoiceFromQtRpc({
      cust,
      deal,
      qt,
      qtLine,
      quantity: 8,
      unitPrice: 90, // price changed vs quoted
      showDnVariance: false,
    });
    expect(result.error).toBeNull();
    const record = Array.isArray(result.data) ? result.data[0] : result.data;

    const lines = await getLineItems(record.document_id);
    const invLine = lines.find((line) => line.source_line_item_id === qtLine.id);
    expect(invLine).toBeTruthy();
    expect(Number(invLine.source_delivered_qty)).toBe(10);
    expect(Number(invLine.source_unit_price)).toBe(100);
    expect(Number(invLine.quantity)).toBe(8);
    expect((await getDocumentAdmin(record.document_id)).show_dn_variance).toBe(false);
    expect((await getDocumentAdmin(qt.id)).status).toBe("sent");
  });

  it("chains quotation -> delivery note -> invoice with snapshots at each hop", async () => {
    const { cust, deal, qt, qtLine } = await setupSentQuotation();

    // Delivery note created from the quotation carries quote snapshots.
    const dn = await createDocument({
      id: uid(),
      deal_id: deal.id,
      customer_id: cust.id,
      doc_type: "delivery_note",
      doc_number: docNum("DN"),
      status: "draft",
      issue_date: new Date().toISOString().slice(0, 10),
      converted_from_id: qt.id,
    });
    await createLineItems([
      {
        document_id: dn.id,
        user_id: getTestUserId(),
        item_name: "Widget",
        unit: "piece",
        unit_price: 100,
        quantity: 6, // partial delivery of the quoted 10
        base_quantity: 6,
        line_total: 600,
        sort_order: 0,
        source_document_id: qt.id,
        source_line_item_id: qtLine.id,
        source_delivered_qty: 10,
        source_unit_price: 100,
      },
    ]);
    let dnLine = (await getLineItems(dn.id))[0];
    expect(Number(dnLine.source_delivered_qty)).toBe(10);
    expect(Number(dnLine.source_unit_price)).toBe(100);

    // Send the DN, then bill it partially like InvoiceFromDeliveryNotesForm.
    await clientUpdateStatus(dn.id, "sent");
    const source: InvoiceSource = {
      id: dn.id,
      refItemName: `ใบส่งของ ${dn.doc_number}`,
      refLineNote: null,
      detailHeaderName: `ใบส่งของ ${dn.doc_number}`,
      detailHeaderNote: null,
      lines: [
        {
          source_line_item_id: dnLine.id,
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 105, // adjusted at billing time
          quantity: 4,
          source_delivered_qty: 6,
          source_unit_price: 100,
        },
      ],
    };
    const p_lines = buildInvoiceLineRecords({
      mode: "detail",
      sources: [source],
      manualLines: [],
    });
    const result = await client.rpc("create_invoice_from_sources", {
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
      p_lines,
      p_source_ids: [dn.id],
    });
    expect(result.error).toBeNull();
    const record = Array.isArray(result.data) ? result.data[0] : result.data;

    dnLine = (await getLineItems(dn.id))[0];
    const invLines = await getLineItems(record.document_id);
    const invLine = invLines.find((line) => line.source_line_item_id === dnLine.id);
    expect(invLine).toBeTruthy();
    // Invoice snapshots reflect the delivered DN quantities, not the original quote.
    expect(Number(invLine.source_delivered_qty)).toBe(6);
    expect(Number(invLine.source_unit_price)).toBe(100);
    expect(Number(dnLine.quantity)).toBe(6);
    expect((await getDocumentAdmin(dn.id)).status).toBe("sent"); // partial -> stays sent
    expect((await getDocumentAdmin(qt.id)).status).toBe("sent"); // DN not converted
    expect((await getDocumentAdmin(record.document_id)).show_dn_variance).toBe(true);
  });
});

async function clientUpdateStatus(documentId: string, status: string) {
  const { error } = await client.from("documents").update({ status }).eq("id", documentId);
  expect(error).toBeNull();
}
