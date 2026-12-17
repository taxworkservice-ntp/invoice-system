import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import {
  ensureTestUser,
  signInTestUser,
  resetWorkspace,
  getTestUserId,
  client,
  admin,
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
  /** Copied from the source line by the forms; the RPC rescales server-side. */
  base_quantity?: number | null;
  qty_carton?: number | null;
  carton_unit?: string | null;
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
      base_quantity: line.base_quantity ?? null,
      discount_percent: line.discount_percent ?? 0,
      discount_amount: line.discount_amount ?? 0,
      qty_carton: line.qty_carton ?? null,
      carton_unit: line.carton_unit ?? null,
      source_delivered_qty: line.source_quantity ?? line.quantity,
      source_unit_price: line.source_unit_price ?? line.unit_price,
    })),
  };
}

/** Build the exact p_lines payload the real forms send (incl. markers). */
function buildPayload(opts: {
  mode: "detail" | "reference";
  sources: InvoiceSource[];
  manualLines?: InvoiceInputLine[];
}) {
  return buildInvoiceLineRecords({
    mode: opts.mode,
    sources: opts.sources,
    manualLines: opts.manualLines ?? [],
  }) as any[];
}

async function getStockMovements(documentId: string, movementType?: string) {
  let query = admin.from("stock_movements").select("*").eq("document_id", documentId);
  if (movementType) query = query.eq("movement_type", movementType);
  const { data, error } = await query;
  if (error) throw error;
  return (data || []) as any[];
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

    function invoiceLines(qt: any, qtLine: any, quantity: number) {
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
      });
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
        p_lines: invoiceLines(qt, qtLine, 4),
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
      const firstProductLine = firstLines.find(
        (line) =>
          line.source_document_id === qt.id &&
          line.source_line_item_id === qtLine.id &&
          Number(line.quantity) === 4,
      );
      expect(firstProductLine).toBeTruthy();
      // Server derived item_id from the source line even though the shared
      // builder sent item_id: null. No source conversion -> base = billed.
      expect(firstProductLine.item_id).toBe(item.id);
      expect(Number(firstProductLine.base_quantity)).toBe(4);
      const firstMovements = await getStockMovements(firstRecord.document_id, "auto_out");
      expect(firstMovements).toHaveLength(1);
      expect(Number(firstMovements[0].qty_base)).toBe(-4);
      expect(
        firstLines.some(
          (line) =>
            line.source_document_id === qt.id &&
            line.source_line_item_id === null &&
            Number(line.quantity) === 0,
        ),
      ).toBe(true);

      const second = await client.rpc("create_invoice_from_sources", {
        ...base,
        p_document: { ...base.p_document, doc_number: docNum("INV") },
        p_lines: invoiceLines(qt, qtLine, 6),
        p_source_ids: [qt.id],
      });
      expect(second.error).toBeNull();
      expect((await getDocumentAdmin(qt.id)).status).toBe("converted");
      expect((await getItem(item.id)).stock_count).toBe(90);
    });

    async function setupSourceDoc(opts: {
      docType: "quotation" | "delivery_note";
      customerId: string;
      dealId: string;
      convertedFromId?: string;
      lines: Array<Record<string, any>>;
    }) {
      const doc = await createDocument({
        id: uid(),
        deal_id: opts.dealId,
        customer_id: opts.customerId,
        doc_type: opts.docType,
        doc_number: docNum(opts.docType === "quotation" ? "QT" : "DN"),
        status: "sent",
        issue_date: today(),
        ...(opts.convertedFromId ? { converted_from_id: opts.convertedFromId } : {}),
      });
      await createLineItems(
        opts.lines.map((line, index) => ({
          document_id: doc.id,
          user_id: getTestUserId(),
          item_name: "Widget",
          item_type: "product",
          unit: "piece",
          unit_price: 100,
          quantity: 1,
          line_total: 100,
          ...line,
          sort_order: line.sort_order ?? index,
        })),
      );
      const lines = await getLineItems(doc.id);
      return { doc, lines };
    }

    function invoiceDocument(cust: any, deal: any, extra: Record<string, any> = {}) {
      return {
        doc_type: "invoice",
        status: "sent",
        customer_id: cust.id,
        deal_id: deal.id,
        doc_number: docNum("INV"),
        issue_date: today(),
        ...extra,
      };
    }

    function productSourceLine(doc: { id: string }, line: any, quantity: number, overrides: Partial<SourceLineSeed> = {}) {
      return buildSource(doc, [
        {
          id: line.id,
          item_name: line.item_name,
          item_type: line.item_type,
          unit: line.unit,
          unit_price: Number(line.unit_price),
          quantity,
          base_quantity: line.base_quantity == null ? null : Number(line.base_quantity),
          qty_carton: line.qty_carton == null ? null : Number(line.qty_carton),
          carton_unit: line.carton_unit || null,
          source_quantity: Number(line.quantity),
          source_unit_price: Number(line.unit_price),
          ...overrides,
        },
      ]);
    }

    it("detail billing derives item_id and scales base_quantity from source lines", async () => {
      const item = await createItem(100);
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const { doc: qt, lines } = await setupSourceDoc({
        docType: "quotation",
        customerId: cust.id,
        dealId: deal.id,
        lines: [
          {
            item_id: item.id,
            item_name: "Carton Widget",
            item_type: "product",
            unit: "ลัง",
            carton_unit: "ลัง",
            qty_carton: 3,
            unit_price: 120,
            quantity: 3,
            base_quantity: 36,
            line_total: 360,
          },
        ],
      });
      const qtLine = lines[0];

      const detailPayload = (quantity: number) =>
        buildPayload({
          mode: "detail",
          sources: [
            {
              ...productSourceLine(qt, qtLine, quantity),
              // Deliberately keep the unscaled source base_quantity, exactly
              // like the current form builder does before the RPC rescales.
              lines: productSourceLine(qt, qtLine, quantity).lines.map((line) => ({
                ...line,
                item_sku: line.item_sku ?? null,
                unit_price: 120,
                base_quantity: 36,
              })),
            },
          ],
        });

      const first = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: invoiceDocument(cust, deal, {
          subtotal: 180,
          total_amount: 180,
          net_payable: 180,
        }),
        p_lines: detailPayload(1.5),
        p_source_ids: [qt.id],
      });
      expect(first.error).toBeNull();
      const firstRecord = Array.isArray(first.data) ? first.data[0] : first.data;
      const firstLines = await getLineItems(firstRecord.document_id);
      const firstLine = firstLines.find((line) => line.source_line_item_id === qtLine.id);
      expect(firstLine.item_id).toBe(item.id);
      expect(Number(firstLine.quantity)).toBe(1.5);
      expect(Number(firstLine.base_quantity)).toBe(18);
      expect((await getItem(item.id)).stock_count).toBe(82);
      const firstMovements = await getStockMovements(firstRecord.document_id, "auto_out");
      expect(firstMovements).toHaveLength(1);
      expect(Number(firstMovements[0].qty_base)).toBe(-18);
      expect(firstMovements[0].reason).toContain("ตัดสต็อกจากใบแจ้งหนี้");
      expect((await getDocumentAdmin(qt.id)).status).toBe("sent");

      const second = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: invoiceDocument(cust, deal, {
          subtotal: 180,
          total_amount: 180,
          net_payable: 180,
        }),
        p_lines: detailPayload(1.5),
        p_source_ids: [qt.id],
      });
      expect(second.error).toBeNull();
      const secondRecord = Array.isArray(second.data) ? second.data[0] : second.data;
      const secondLine = (await getLineItems(secondRecord.document_id)).find(
        (line) => line.source_line_item_id === qtLine.id,
      );
      expect(Number(secondLine.base_quantity)).toBe(18);
      expect((await getItem(item.id)).stock_count).toBe(64);
      expect((await getDocumentAdmin(qt.id)).status).toBe("converted");
    });

    it("scales qty_carton for partial carton billing with warning and movement", async () => {
      const item = await createItem(25, "Carton warning item");
      const upd = await client
        .from("items")
        .update({
          carton_unit: "ลัง",
          qty_per_carton: 10,
          avg_cost: 5,
          stock_value: 125,
        })
        .eq("id", item.id);
      expect(upd.error).toBeNull();
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const { doc: qt, lines } = await setupSourceDoc({
        docType: "quotation",
        customerId: cust.id,
        dealId: deal.id,
        lines: [
          {
            item_id: item.id,
            item_name: "Carton warning item",
            item_type: "product",
            unit: "ลัง",
            carton_unit: "ลัง",
            qty_carton: 10,
            unit_price: 120,
            quantity: 10,
            base_quantity: 100,
            line_total: 1200,
          },
        ],
      });
      const qtLine = lines[0];

      // Source is 10 cartons = 100 base units. The form builder sends the
      // unscaled source base_quantity/qty_carton with the partial qty 4.
      const detailRows = buildPayload({
        mode: "detail",
        sources: [productSourceLine(qt, qtLine, 4)],
      });
      const created = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: invoiceDocument(cust, deal, {
          subtotal: 480,
          total_amount: 480,
          net_payable: 480,
        }),
        p_lines: detailRows,
        p_source_ids: [qt.id],
      });
      expect(created.error).toBeNull();
      const record = Array.isArray(created.data) ? created.data[0] : created.data;

      const storedLine = (await getLineItems(record.document_id)).find(
        (line) => line.source_line_item_id === qtLine.id,
      );
      expect(storedLine.item_id).toBe(item.id);
      expect(storedLine.item_type).toBe("product");
      expect(Number(storedLine.quantity)).toBe(4);
      expect(Number(storedLine.base_quantity)).toBe(40);
      expect(Number(storedLine.qty_carton)).toBe(4);
      expect(storedLine.carton_unit).toBe("ลัง");

      // Insufficient stock (25 base = 2.5 cartons) clamps to 0 and reports
      // the scaled carton request, not the original 10 cartons.
      expect((await getItem(item.id)).stock_count).toBe(0);
      const warnings = Array.isArray(record.warnings)
        ? record.warnings
        : [record.warnings].filter(Boolean);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatchObject({
        itemName: "Carton warning item",
        requested: 4,
        available: 2.5,
        unit: "ลัง",
      });

      const movements = await getStockMovements(record.document_id, "auto_out");
      expect(movements).toHaveLength(1);
      expect(Number(movements[0].qty_base)).toBe(-40);
      expect(Number(movements[0].qty_carton)).toBe(-4);
      expect(movements[0].carton_unit).toBe("ลัง");
      expect(Number(movements[0].balance_after)).toBe(0);
      expect(Number(movements[0].unit_cost)).toBe(5);
      expect(Number(movements[0].movement_value)).toBe(200);
    });

    it("does not copy carton fields for a source line whose unit does not match carton_unit", async () => {
      const item = await createItem(100, "Mismatch carton item");
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const { doc: qt, lines } = await setupSourceDoc({
        docType: "quotation",
        customerId: cust.id,
        dealId: deal.id,
        lines: [
          {
            item_id: item.id,
            item_name: "Mismatch carton item",
            item_type: "product",
            unit: "piece",
            carton_unit: "ลัง",
            qty_carton: 5,
            unit_price: 10,
            quantity: 2,
            base_quantity: 20,
            line_total: 20,
          },
        ],
      });
      const qtLine = lines[0];
      const detailRows = buildPayload({
        mode: "detail",
        sources: [productSourceLine(qt, qtLine, 2)],
      });
      const created = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: invoiceDocument(cust, deal),
        p_lines: detailRows,
        p_source_ids: [qt.id],
      });
      expect(created.error).toBeNull();
      const record = Array.isArray(created.data) ? created.data[0] : created.data;
      const storedLine = (await getLineItems(record.document_id)).find(
        (line) => line.source_line_item_id === qtLine.id,
      );
      expect(Number(storedLine.base_quantity)).toBe(20);
      expect(storedLine.qty_carton).toBeNull();
      expect(storedLine.carton_unit).toBeNull();
      expect((await getItem(item.id)).stock_count).toBe(80);
      const movements = await getStockMovements(record.document_id, "auto_out");
      expect(movements).toHaveLength(1);
      expect(movements[0].qty_carton).toBeNull();
      expect(movements[0].carton_unit).toBeNull();
    });

    it("derives item_type from the source line for detail billing (ignores crafted service payload)", async () => {
      const item = await createItem(100, "Type item");
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const { doc: qt, lines } = await setupSourceDoc({
        docType: "quotation",
        customerId: cust.id,
        dealId: deal.id,
        lines: [
          {
            item_id: item.id,
            item_name: "Type item",
            item_type: "product",
            unit: "piece",
            unit_price: 10,
            quantity: 2,
            base_quantity: 2,
            line_total: 20,
          },
        ],
      });
      const qtLine = lines[0];

      // Crafted payload marks the catalog product row as a service line.
      const craftedSource = buildSource(qt, [
        {
          id: qtLine.id,
          item_name: qtLine.item_name,
          item_type: "service",
          unit: qtLine.unit,
          unit_price: 10,
          quantity: 2,
          base_quantity: 2,
          source_quantity: 2,
        },
      ]);
      const detailRows = buildPayload({ mode: "detail", sources: [craftedSource] });
      const productRow = detailRows.find((line) => line.source_line_item_id === qtLine.id);
      expect(productRow.item_type).toBe("service");

      const created = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: invoiceDocument(cust, deal),
        p_lines: detailRows,
        p_source_ids: [qt.id],
      });
      expect(created.error).toBeNull();
      const record = Array.isArray(created.data) ? created.data[0] : created.data;
      const storedLine = (await getLineItems(record.document_id)).find(
        (line) => line.source_line_item_id === qtLine.id,
      );
      expect(storedLine.item_id).toBe(item.id);
      expect(storedLine.item_type).toBe("product");
      expect((await getItem(item.id)).stock_count).toBe(98);
      const movements = await getStockMovements(record.document_id, "auto_out");
      expect(movements).toHaveLength(1);
      expect(Number(movements[0].qty_base)).toBe(-2);
    });

    it("deducts multiple catalogue items on a detail invoice built from a delivery note", async () => {
      const itemA = await createItem(100, "Item A");
      const itemB = await createItem(50, "Item B");
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const { doc: dn, lines } = await setupSourceDoc({
        docType: "delivery_note",
        customerId: cust.id,
        dealId: deal.id,
        lines: [
          {
            item_id: itemA.id,
            item_name: "Item A",
            item_type: "product",
            unit: "piece",
            unit_price: 10,
            quantity: 5,
            base_quantity: 5,
            line_total: 50,
          },
          {
            item_id: itemB.id,
            item_name: "Item B",
            item_type: "product",
            unit: "ลัง",
            carton_unit: "ลัง",
            qty_carton: 2,
            unit_price: 100,
            quantity: 2,
            base_quantity: 24,
            line_total: 200,
          },
        ],
      });

      const payload = buildPayload({
        mode: "detail",
        sources: [
          buildSource(
            dn,
            lines.map((line) => ({
              id: line.id,
              item_name: line.item_name,
              item_type: line.item_type,
              unit: line.unit,
              unit_price: Number(line.unit_price),
              quantity: Number(line.quantity),
              base_quantity: Number(line.base_quantity),
              qty_carton: line.qty_carton == null ? null : Number(line.qty_carton),
              carton_unit: line.carton_unit || null,
              source_quantity: Number(line.quantity),
              source_unit_price: Number(line.unit_price),
            })),
          ),
        ],
      });

      const created = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: invoiceDocument(cust, deal),
        p_lines: payload,
        p_source_ids: [dn.id],
      });
      expect(created.error).toBeNull();
      const record = Array.isArray(created.data) ? created.data[0] : created.data;

      const stored = await getLineItems(record.document_id);
      expect(stored.find((line) => line.source_line_item_id === lines[0].id).item_id).toBe(itemA.id);
      expect(stored.find((line) => line.source_line_item_id === lines[1].id).item_id).toBe(itemB.id);
      expect(stored.find((line) => line.source_line_item_id === lines[1].id).base_quantity).toBe(24);
      expect((await getItem(itemA.id)).stock_count).toBe(95);
      expect((await getItem(itemB.id)).stock_count).toBe(26);
      const movements = await getStockMovements(record.document_id, "auto_out");
      expect(movements).toHaveLength(2);
      expect(new Set(movements.map((m) => m.item_id))).toEqual(new Set([itemA.id, itemB.id]));
      expect((await getDocumentAdmin(dn.id)).status).toBe("converted");
    });

    it("reference-mode billing deducts source product lines for quotations and delivery notes without double counting", async () => {
      const quoteItem = await createItem(100, "Quote item");
      const dnItem = await createItem(50, "DN item");
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);

      const { doc: qt, lines: qtLines } = await setupSourceDoc({
        docType: "quotation",
        customerId: cust.id,
        dealId: deal.id,
        lines: [
          {
            item_id: quoteItem.id,
            item_name: "Quote item",
            item_type: "product",
            unit: "ลัง",
            carton_unit: "ลัง",
            qty_carton: 2,
            unit_price: 120,
            quantity: 2,
            base_quantity: 24,
            line_total: 240,
          },
        ],
      });
      const qtLine = qtLines[0];
      const refRow = buildPayload({
        mode: "reference",
        sources: [
          productSourceLine(qt, qtLine, Number(qtLine.quantity), { unit_price: 120 }),
        ],
      });
      expect(refRow).toHaveLength(1);
      expect(refRow[0]).toMatchObject({
        item_id: null,
        source_document_id: qt.id,
        source_line_item_id: null,
        item_type: "service",
        quantity: 1,
      });

      // Duplicate the summary row for the same source: deduction must still
      // expand the source's product lines only once.
      const duplicatedRows = [refRow[0], { ...refRow[0], sort_order: 1 }];
      const quoteInvoice = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: invoiceDocument(cust, deal, { reference_full_coverage: true }),
        p_lines: duplicatedRows,
        p_source_ids: [qt.id],
      });
      expect(quoteInvoice.error).toBeNull();
      const quoteRecord = Array.isArray(quoteInvoice.data)
        ? quoteInvoice.data[0]
        : quoteInvoice.data;
      expect((await getItem(quoteItem.id)).stock_count).toBe(76);
      const quoteMovements = await getStockMovements(quoteRecord.document_id, "auto_out");
      expect(quoteMovements).toHaveLength(1);
      expect(Number(quoteMovements[0].qty_base)).toBe(-24);
      expect(Number(quoteMovements[0].qty_carton)).toBe(-2);
      expect(quoteMovements[0].carton_unit).toBe("ลัง");
      expect((await getDocumentAdmin(qt.id)).status).toBe("converted");

      const { doc: dn, lines: dnLines } = await setupSourceDoc({
        docType: "delivery_note",
        customerId: cust.id,
        dealId: deal.id,
        lines: [
          {
            item_id: dnItem.id,
            item_name: "DN item",
            item_type: "product",
            unit: "piece",
            unit_price: 20,
            quantity: 4,
            base_quantity: 4,
            line_total: 80,
          },
        ],
      });
      const dnLine = dnLines[0];
      const dnRefRows = buildPayload({
        mode: "reference",
        sources: [
          productSourceLine(dn, dnLine, Number(dnLine.quantity), { unit_price: 20 }),
        ],
      });
      const dnInvoice = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: invoiceDocument(cust, deal, { reference_full_coverage: true }),
        p_lines: dnRefRows,
        p_source_ids: [dn.id],
      });
      expect(dnInvoice.error).toBeNull();
      const dnRecord = Array.isArray(dnInvoice.data) ? dnInvoice.data[0] : dnInvoice.data;
      expect((await getItem(dnItem.id)).stock_count).toBe(46);
      const dnMovements = await getStockMovements(dnRecord.document_id, "auto_out");
      expect(dnMovements).toHaveLength(1);
      expect(Number(dnMovements[0].qty_base)).toBe(-4);
      expect((await getDocumentAdmin(dn.id)).status).toBe("converted");
    });

    it("does not double-deduct a source already deducted under delivery_note after switching to invoice", async () => {
      const item = await createItem(100, "Switch item");
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const setTrigger = (trigger: "invoice" | "delivery_note") =>
        client
          .from("client_profiles")
          .update({ stock_deduct_trigger: trigger })
          .eq("user_id", getTestUserId());

      try {
        await setTrigger("delivery_note");
        const { doc: dn, lines } = await setupSourceDoc({
          docType: "delivery_note",
          customerId: cust.id,
          dealId: deal.id,
          lines: [
            {
              item_id: item.id,
              item_name: "Switch item",
              item_type: "product",
              unit: "piece",
              unit_price: 10,
              quantity: 5,
              base_quantity: 5,
              line_total: 50,
            },
          ],
        });
        const dnLine = lines[0];
        const dnDeduct = await client.rpc("deduct_stock_for_document", {
          p_document_id: dn.id,
          p_user_id: getTestUserId(),
        });
        expect(dnDeduct.error).toBeNull();
        expect((dnDeduct.data as any).warnings).toEqual([]);
        expect((await getItem(item.id)).stock_count).toBe(95);
        expect(await getStockMovements(dn.id, "auto_out")).toHaveLength(1);

        await setTrigger("invoice");
        const detailRows = buildPayload({
          mode: "detail",
          sources: [productSourceLine(dn, dnLine, Number(dnLine.quantity))],
        });
        const invoice = await client.rpc("create_invoice_from_sources", {
          p_user_id: getTestUserId(),
          p_document: invoiceDocument(cust, deal),
          p_lines: detailRows,
          p_source_ids: [dn.id],
        });
        expect(invoice.error).toBeNull();
        const invoiceRecord = Array.isArray(invoice.data) ? invoice.data[0] : invoice.data;
        expect((await getItem(item.id)).stock_count).toBe(95); // not 90
        expect(await getStockMovements(invoiceRecord.document_id, "auto_out")).toHaveLength(0);
        const stored = await getLineItems(invoiceRecord.document_id);
        const storedLine = stored.find((line) => line.source_line_item_id === dnLine.id);
        expect(storedLine.item_id).toBe(item.id);
        expect(storedLine.base_quantity).toBe(5);
        expect((await getDocumentAdmin(dn.id)).status).toBe("converted");

        // Reference mode gets the same source-already-deducted guard.
        await setTrigger("delivery_note");
        const { doc: dn2, lines: dn2Lines } = await setupSourceDoc({
          docType: "delivery_note",
          customerId: cust.id,
          dealId: deal.id,
          lines: [
            {
              item_id: item.id,
              item_name: "Switch item",
              item_type: "product",
              unit: "piece",
              unit_price: 10,
              quantity: 2,
              base_quantity: 2,
              line_total: 20,
            },
          ],
        });
        const dn2Line = dn2Lines[0];
        const dn2Deduct = await client.rpc("deduct_stock_for_document", {
          p_document_id: dn2.id,
          p_user_id: getTestUserId(),
        });
        expect(dn2Deduct.error).toBeNull();
        expect((await getItem(item.id)).stock_count).toBe(93);
        expect(await getStockMovements(dn2.id, "auto_out")).toHaveLength(1);

        await setTrigger("invoice");
        const refRows = buildPayload({
          mode: "reference",
          sources: [productSourceLine(dn2, dn2Line, Number(dn2Line.quantity))],
        });
        const refInvoice = await client.rpc("create_invoice_from_sources", {
          p_user_id: getTestUserId(),
          p_document: invoiceDocument(cust, deal, { reference_full_coverage: true }),
          p_lines: refRows,
          p_source_ids: [dn2.id],
        });
        expect(refInvoice.error).toBeNull();
        const refRecord = Array.isArray(refInvoice.data) ? refInvoice.data[0] : refInvoice.data;
        expect((await getItem(item.id)).stock_count).toBe(93); // not 91
        expect(await getStockMovements(refRecord.document_id, "auto_out")).toHaveLength(0);
        expect((await getDocumentAdmin(dn2.id)).status).toBe("converted");
      } finally {
        await setTrigger("invoice");
      }
    });

    it("skips deduction when a quotation was already deducted through a derived delivery note under delivery_note", async () => {
      const item = await createItem(100, "Derived DN item");
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const setTrigger = (trigger: "invoice" | "delivery_note") =>
        client
          .from("client_profiles")
          .update({ stock_deduct_trigger: trigger })
          .eq("user_id", getTestUserId());

      try {
        // Detail billing of a quotation whose derived DN already deducted.
        await setTrigger("delivery_note");
        const { doc: qt, lines: qtLines } = await setupSourceDoc({
          docType: "quotation",
          customerId: cust.id,
          dealId: deal.id,
          lines: [
            {
              item_id: item.id,
              item_name: "Derived DN item",
              item_type: "product",
              unit: "piece",
              unit_price: 10,
              quantity: 5,
              base_quantity: 5,
              line_total: 50,
            },
          ],
        });
        const qtLine = qtLines[0];
        const { doc: dn } = await setupSourceDoc({
          docType: "delivery_note",
          customerId: cust.id,
          dealId: deal.id,
          convertedFromId: qt.id,
          lines: [
            {
              item_id: item.id,
              item_name: "Derived DN item",
              item_type: "product",
              unit: "piece",
              unit_price: 10,
              quantity: 5,
              base_quantity: 5,
              line_total: 50,
            },
          ],
        });
        const dnDeduct = await client.rpc("deduct_stock_for_document", {
          p_document_id: dn.id,
          p_user_id: getTestUserId(),
        });
        expect(dnDeduct.error).toBeNull();
        expect((await getItem(item.id)).stock_count).toBe(95);
        expect(await getStockMovements(dn.id, "auto_out")).toHaveLength(1);

        await setTrigger("invoice");
        const detailRows = buildPayload({
          mode: "detail",
          sources: [productSourceLine(qt, qtLine, 5)],
        });
        const detailInvoice = await client.rpc("create_invoice_from_sources", {
          p_user_id: getTestUserId(),
          p_document: invoiceDocument(cust, deal),
          p_lines: detailRows,
          p_source_ids: [qt.id],
        });
        expect(detailInvoice.error).toBeNull();
        const detailRecord = Array.isArray(detailInvoice.data)
          ? detailInvoice.data[0]
          : detailInvoice.data;
        expect((await getItem(item.id)).stock_count).toBe(95); // not 90
        expect(await getStockMovements(detailRecord.document_id, "auto_out")).toHaveLength(0);
        expect((await getDocumentAdmin(qt.id)).status).toBe("converted");

        // Reference-mode billing gets the same derived-DN guard.
        await setTrigger("delivery_note");
        const { doc: qt2, lines: qt2Lines } = await setupSourceDoc({
          docType: "quotation",
          customerId: cust.id,
          dealId: deal.id,
          lines: [
            {
              item_id: item.id,
              item_name: "Derived DN item",
              item_type: "product",
              unit: "piece",
              unit_price: 10,
              quantity: 2,
              base_quantity: 2,
              line_total: 20,
            },
          ],
        });
        const { doc: dn2 } = await setupSourceDoc({
          docType: "delivery_note",
          customerId: cust.id,
          dealId: deal.id,
          convertedFromId: qt2.id,
          lines: [
            {
              item_id: item.id,
              item_name: "Derived DN item",
              item_type: "product",
              unit: "piece",
              unit_price: 10,
              quantity: 2,
              base_quantity: 2,
              line_total: 20,
            },
          ],
        });
        const dn2Deduct = await client.rpc("deduct_stock_for_document", {
          p_document_id: dn2.id,
          p_user_id: getTestUserId(),
        });
        expect(dn2Deduct.error).toBeNull();
        expect((await getItem(item.id)).stock_count).toBe(93);
        expect(await getStockMovements(dn2.id, "auto_out")).toHaveLength(1);

        await setTrigger("invoice");
        const refRows = buildPayload({
          mode: "reference",
          sources: [productSourceLine(qt2, qt2Lines[0], 2)],
        });
        const refInvoice = await client.rpc("create_invoice_from_sources", {
          p_user_id: getTestUserId(),
          p_document: invoiceDocument(cust, deal, { reference_full_coverage: true }),
          p_lines: refRows,
          p_source_ids: [qt2.id],
        });
        expect(refInvoice.error).toBeNull();
        const refRecord = Array.isArray(refInvoice.data)
          ? refInvoice.data[0]
          : refInvoice.data;
        expect((await getItem(item.id)).stock_count).toBe(93); // not 91
        expect(await getStockMovements(refRecord.document_id, "auto_out")).toHaveLength(0);
        expect((await getDocumentAdmin(qt2.id)).status).toBe("converted");
      } finally {
        await setTrigger("invoice");
      }
    });

    it("skips items from another workspace in stock deduction and never stores foreign item ids", async () => {
      const created = await admin.auth.admin.createUser({
        email: `testcompany-other-${Date.now()}@gmail.com`,
        password: "test1234",
        email_confirm: true,
      });
      if (created.error || !created.data.user) {
        throw created.error ?? new Error("Could not create second workspace user");
      }
      const otherUserId = created.data.user.id;
      try {
        await admin.from("profiles").upsert({ id: otherUserId, role: "client" });
        const { data: foreignItem, error: foreignError } = await admin
          .from("items")
          .insert({
            id: uid(),
            user_id: otherUserId,
            name: "Foreign item",
            item_type: "product",
            base_unit: "piece",
            stock_count: 50,
            unit_price: 10,
          })
          .select()
          .single();
        if (foreignError) throw foreignError;

        const ownItem = await createItem(100, "Own item");
        const cust = await createCustomer();
        const deal = await createDeal(cust.id);
        const invoice = await createDocument({
          id: uid(),
          deal_id: deal.id,
          customer_id: cust.id,
          doc_type: "invoice",
          doc_number: docNum("INV"),
          status: "sent",
          issue_date: today(),
          subtotal: 70,
          total_amount: 70,
          net_payable: 70,
        });
        await createLineItems([
          {
            document_id: invoice.id,
            user_id: getTestUserId(),
            item_id: foreignItem.id,
            item_name: "Foreign item",
            item_type: "product",
            unit: "piece",
            unit_price: 10,
            quantity: 5,
            base_quantity: 5,
            line_total: 50,
            sort_order: 0,
          },
          {
            document_id: invoice.id,
            user_id: getTestUserId(),
            item_id: ownItem.id,
            item_name: "Own item",
            item_type: "product",
            unit: "piece",
            unit_price: 10,
            quantity: 2,
            base_quantity: 2,
            line_total: 20,
            sort_order: 1,
          },
        ]);

        const unauthorized = await client.rpc("deduct_stock_for_document", {
          p_document_id: invoice.id,
          p_user_id: uid(),
        });
        expect(unauthorized.error).not.toBeNull();
        expect(unauthorized.error!.message).toContain("Not authorized");

        const direct = await client.rpc("deduct_stock_for_document", {
          p_document_id: invoice.id,
          p_user_id: getTestUserId(),
        });
        expect(direct.error).toBeNull();
        expect((direct.data as any).warnings).toEqual([]);
        expect((await getItem(ownItem.id)).stock_count).toBe(98);
        expect(
          (
            await admin
              .from("items")
              .select("stock_count")
              .eq("id", foreignItem.id)
              .single()
          ).data!.stock_count,
        ).toBe(50);
        const directMovements = await getStockMovements(invoice.id, "auto_out");
        expect(directMovements).toHaveLength(1);
        expect(directMovements[0].item_id).toBe(ownItem.id);

        const { doc: qt, lines: qtLines } = await setupSourceDoc({
          docType: "quotation",
          customerId: cust.id,
          dealId: deal.id,
          lines: [
            {
              item_id: ownItem.id,
              item_name: "Own item",
              item_type: "product",
              unit: "piece",
              unit_price: 10,
              quantity: 1,
              base_quantity: 1,
              line_total: 10,
            },
          ],
        });
        const payload = buildPayload({
          mode: "detail",
          sources: [productSourceLine(qt, qtLines[0], 1)],
          manualLines: [
            {
              item_name: "Foreign manual",
              item_type: "product",
              unit: "piece",
              unit_price: 10,
              quantity: 2,
              base_quantity: 2,
            },
          ],
        });
        const manualLine = payload.find((line) => line.source_document_id === null);
        expect(manualLine).toBeTruthy();
        manualLine.item_id = foreignItem.id; // direct RPC tampering attempt
        const createdInvoice = await client.rpc("create_invoice_from_sources", {
          p_user_id: getTestUserId(),
          p_document: invoiceDocument(cust, deal),
          p_lines: payload,
          p_source_ids: [qt.id],
        });
        expect(createdInvoice.error).toBeNull();
        const createdRecord = Array.isArray(createdInvoice.data)
          ? createdInvoice.data[0]
          : createdInvoice.data;
        const storedLines = await getLineItems(createdRecord.document_id);
        const storedManual = storedLines.find((line) => line.item_name === "Foreign manual");
        expect(storedManual.item_id).toBeNull();
        expect((await getItem(ownItem.id)).stock_count).toBe(97);
        expect(
          (
            await admin
              .from("items")
              .select("stock_count")
              .eq("id", foreignItem.id)
              .single()
          ).data!.stock_count,
        ).toBe(50);
      } finally {
        await admin.auth.admin.deleteUser(otherUserId);
      }
    });

    it("credits a detail source invoice returning the source-derived base_quantity", async () => {
      const item = await createItem(100, "Carton item");
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      const { doc: qt, lines } = await setupSourceDoc({
        docType: "quotation",
        customerId: cust.id,
        dealId: deal.id,
        lines: [
          {
            item_id: item.id,
            item_name: "Carton item",
            item_type: "product",
            unit: "ลัง",
            carton_unit: "ลัง",
            qty_carton: 3,
            unit_price: 120,
            quantity: 3,
            base_quantity: 36,
            line_total: 360,
          },
        ],
      });
      const qtLine = lines[0];
      const detailRows = buildPayload({
        mode: "detail",
        sources: [
          {
            ...productSourceLine(qt, qtLine, 2),
            lines: productSourceLine(qt, qtLine, 2).lines.map((line) => ({
              ...line,
              item_sku: line.item_sku ?? null,
              unit_price: 120,
              base_quantity: 36,
            })),
          },
        ],
      });
      const created = await client.rpc("create_invoice_from_sources", {
        p_user_id: getTestUserId(),
        p_document: invoiceDocument(cust, deal, {
          subtotal: 240,
          total_amount: 240,
          net_payable: 240,
        }),
        p_lines: detailRows,
        p_source_ids: [qt.id],
      });
      expect(created.error).toBeNull();
      const record = Array.isArray(created.data) ? created.data[0] : created.data;
      const invLine = (await getLineItems(record.document_id)).find(
        (line) => line.source_line_item_id === qtLine.id,
      );
      expect(invLine.item_id).toBe(item.id);
      expect(Number(invLine.base_quantity)).toBe(24);
      expect((await getItem(item.id)).stock_count).toBe(76);

      const credit = await client.rpc("save_adjustment_note", {
        p_user_id: getTestUserId(),
        p_document: {
          doc_type: "credit_note",
          status: "issued",
          deal_id: deal.id,
          customer_id: cust.id,
          doc_number: docNum("CN"),
          issue_date: today(),
          vat_registered: false,
          vat_rate: 7,
          wht_rate: 0,
          discount_percent: 0,
          discount_amount: 0,
          subtotal: 240,
          vat_amount: 0,
          total_amount: 240,
          wht_amount: 0,
          net_payable: 240,
          converted_from_id: record.document_id,
        },
        p_lines: [
          {
            item_id: invLine.item_id,
            item_name: invLine.item_name,
            item_type: invLine.item_type,
            unit: invLine.unit,
            unit_price: Number(invLine.unit_price),
            quantity: Number(invLine.quantity),
            base_quantity: Number(invLine.base_quantity),
            discount_percent: 0,
            discount_amount: 0,
            line_total: Number(invLine.line_total),
            sort_order: 0,
          },
        ],
      });
      expect(credit.error).toBeNull();
      const creditId =
        typeof credit.data === "string" ? credit.data : (credit.data as any)[0];
      const creditLines = await getLineItems(creditId);
      expect(Number(creditLines[0].base_quantity)).toBe(24);
      expect((await getItem(item.id)).stock_count).toBe(100);
      const returnMovements = await getStockMovements(creditId, "return_in");
      expect(returnMovements).toHaveLength(1);
      expect(Number(returnMovements[0].qty_base)).toBe(24);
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
          quantity: 6,
          line_total: 600,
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
                quantity: 6,
                source_quantity: 6,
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
    async function setupPaidInvoice(opts: { deduct?: boolean } = {}) {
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
      if (opts.deduct !== false) {
        const { error } = await client.rpc("deduct_stock_for_document", {
          p_document_id: inv.id,
          p_user_id: getTestUserId(),
        });
        if (error) throw error;
      }
      return { cust, deal, inv, item };
    }

    function detailSourceRows(doc: any, line: any, quantity: number) {
      return buildInvoiceLineRecords({
        mode: "detail",
        sources: [
          {
            id: doc.id,
            refItemName: `อ้างอิง ${doc.doc_number}`,
            refLineNote: null,
            detailHeaderName: `เอกสาร ${doc.doc_number}`,
            detailHeaderNote: null,
            lines: [
              {
                source_line_item_id: line.id,
                item_name: line.item_name,
                item_type: line.item_type,
                unit: line.unit,
                unit_price: Number(line.unit_price),
                quantity,
                base_quantity:
                  line.base_quantity == null ? null : Number(line.base_quantity),
                source_delivered_qty: Number(line.quantity),
                source_unit_price: Number(line.unit_price),
              },
            ],
          },
        ],
        manualLines: [],
      });
    }

    function creditNoteArgs(opts: {
      cust: any;
      deal: any;
      item: any;
      quantity: number;
      baseQuantity?: number;
      convertedFromId?: string | null;
      itemName?: string;
    }) {
      const total = opts.quantity * 10;
      const doc: Record<string, any> = {
        doc_type: "credit_note",
        status: "issued",
        deal_id: opts.deal.id,
        customer_id: opts.cust.id,
        doc_number: docNum("CN"),
        issue_date: today(),
        vat_registered: false,
        vat_rate: 7,
        wht_rate: 0,
        discount_percent: 0,
        discount_amount: 0,
        subtotal: total,
        vat_amount: 0,
        total_amount: total,
        wht_amount: 0,
        net_payable: total,
      };
      if (opts.convertedFromId) doc.converted_from_id = opts.convertedFromId;
      return {
        p_user_id: getTestUserId(),
        p_document: doc,
        p_lines: [
          {
            item_id: opts.item.id,
            item_name: opts.itemName ?? opts.item.name,
            item_type: "product",
            unit: "piece",
            unit_price: 10,
            quantity: opts.quantity,
            ...(opts.baseQuantity != null ? { base_quantity: opts.baseQuantity } : {}),
            discount_percent: 0,
            discount_amount: 0,
            line_total: total,
            sort_order: 0,
          },
        ],
      };
    }

    function setTrigger(trigger: "invoice" | "delivery_note") {
      return client
        .from("client_profiles")
        .update({ stock_deduct_trigger: trigger })
        .eq("user_id", getTestUserId());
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
      expect((await getItem(item.id)).stock_count).toBe(100); // 100 - 10 deducted + 10 returned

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

    it("returns stock for a detail credit note when the source invoice was deducted on its DN under delivery_note", async () => {
      const item = await createItem(100, "DN credit item");
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      try {
        await setTrigger("delivery_note");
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
            item_id: item.id,
            item_name: item.name,
            item_type: "product",
            unit: "piece",
            unit_price: 10,
            quantity: 5,
            base_quantity: 5,
            line_total: 50,
            sort_order: 0,
          },
        ]);
        const dnLine = (await getLineItems(dn.id))[0];
        const dnDeduct = await client.rpc("deduct_stock_for_document", {
          p_document_id: dn.id,
          p_user_id: getTestUserId(),
        });
        expect(dnDeduct.error).toBeNull();
        expect((await getItem(item.id)).stock_count).toBe(95);

        const invoiceRpc = await client.rpc("create_invoice_from_sources", {
          p_user_id: getTestUserId(),
          p_document: {
            doc_type: "invoice",
            status: "sent",
            customer_id: cust.id,
            deal_id: deal.id,
            doc_number: docNum("INV"),
            issue_date: today(),
            subtotal: 50,
            total_amount: 50,
            net_payable: 50,
          },
          p_lines: detailSourceRows(dn, dnLine, 5),
          p_source_ids: [dn.id],
        });
        expect(invoiceRpc.error).toBeNull();
        const invRecord = Array.isArray(invoiceRpc.data)
          ? invoiceRpc.data[0]
          : invoiceRpc.data;
        expect(invRecord.warnings).toEqual([]);
        // delivery_note trigger skipped the invoice deduction; the DN deducted.
        expect(await getStockMovements(invRecord.document_id, "auto_out")).toHaveLength(0);
        expect((await getItem(item.id)).stock_count).toBe(95);
        expect((await getDocumentAdmin(dn.id)).status).toBe("converted");

        const credit = await client.rpc(
          "save_adjustment_note",
          creditNoteArgs({
            cust,
            deal,
            item,
            quantity: 5,
            baseQuantity: 5,
            convertedFromId: invRecord.document_id,
          }),
        );
        expect(credit.error).toBeNull();
        const cnId =
          typeof credit.data === "string" ? credit.data : (credit.data as any)[0];
        expect((await getItem(item.id)).stock_count).toBe(100);
        const returns = await getStockMovements(cnId, "return_in");
        expect(returns).toHaveLength(1);
        expect(Number(returns[0].qty_base)).toBe(5);
      } finally {
        await setTrigger("invoice");
      }
    });

    it("returns stock for a detail credit note when a quotation was deducted via its derived DN before switching to invoice", async () => {
      const item = await createItem(100, "Quote derived credit item");
      const cust = await createCustomer();
      const deal = await createDeal(cust.id);
      try {
        await setTrigger("delivery_note");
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
            item_id: item.id,
            item_name: item.name,
            item_type: "product",
            unit: "piece",
            unit_price: 10,
            quantity: 3,
            base_quantity: 3,
            line_total: 30,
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
            item_id: item.id,
            item_name: item.name,
            item_type: "product",
            unit: "piece",
            unit_price: 10,
            quantity: 3,
            base_quantity: 3,
            line_total: 30,
            sort_order: 0,
          },
        ]);
        const dnDeduct = await client.rpc("deduct_stock_for_document", {
          p_document_id: dn.id,
          p_user_id: getTestUserId(),
        });
        expect(dnDeduct.error).toBeNull();
        expect((await getItem(item.id)).stock_count).toBe(97);

        await setTrigger("invoice");
        const invoiceRpc = await client.rpc("create_invoice_from_sources", {
          p_user_id: getTestUserId(),
          p_document: {
            doc_type: "invoice",
            status: "sent",
            customer_id: cust.id,
            deal_id: deal.id,
            doc_number: docNum("INV"),
            issue_date: today(),
            subtotal: 30,
            total_amount: 30,
            net_payable: 30,
          },
          p_lines: detailSourceRows(qt, qtLine, 3),
          p_source_ids: [qt.id],
        });
        expect(invoiceRpc.error).toBeNull();
        const invRecord = Array.isArray(invoiceRpc.data)
          ? invoiceRpc.data[0]
          : invoiceRpc.data;
        // Quotation already deducted through derived DN -> invoice skipped.
        expect(await getStockMovements(invRecord.document_id, "auto_out")).toHaveLength(0);
        expect((await getItem(item.id)).stock_count).toBe(97);
        expect((await getDocumentAdmin(qt.id)).status).toBe("converted");

        const credit = await client.rpc(
          "save_adjustment_note",
          creditNoteArgs({
            cust,
            deal,
            item,
            quantity: 3,
            baseQuantity: 3,
            convertedFromId: invRecord.document_id,
          }),
        );
        expect(credit.error).toBeNull();
        const cnId =
          typeof credit.data === "string" ? credit.data : (credit.data as any)[0];
        expect((await getItem(item.id)).stock_count).toBe(100);
        const returns = await getStockMovements(cnId, "return_in");
        expect(returns).toHaveLength(1);
        expect(Number(returns[0].qty_base)).toBe(3);
      } finally {
        await setTrigger("invoice");
      }
    });

    it("preserves legacy stock return for standalone credit notes and non-invoice references", async () => {
      const item = await createItem(100, "Standalone credit item");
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

      const standalone = await client.rpc(
        "save_adjustment_note",
        creditNoteArgs({
          cust,
          deal,
          item,
          quantity: 5,
          baseQuantity: 5,
          convertedFromId: null,
        }),
      );
      expect(standalone.error).toBeNull();
      const standaloneId =
        typeof standalone.data === "string"
          ? standalone.data
          : (standalone.data as any)[0];
      expect((await getItem(item.id)).stock_count).toBe(105);
      expect(await getStockMovements(standaloneId, "return_in")).toHaveLength(1);

      const nonInvoice = await client.rpc(
        "save_adjustment_note",
        creditNoteArgs({
          cust,
          deal,
          item,
          quantity: 2,
          baseQuantity: 2,
          convertedFromId: dn.id,
        }),
      );
      expect(nonInvoice.error).toBeNull();
      const nonInvoiceId =
        typeof nonInvoice.data === "string"
          ? nonInvoice.data
          : (nonInvoice.data as any)[0];
      expect((await getItem(item.id)).stock_count).toBe(107);
      expect(await getStockMovements(nonInvoiceId, "return_in")).toHaveLength(1);
    });

    it("does not return stock when the referenced invoice never deducted", async () => {
      const { cust, deal, inv, item } = await setupPaidInvoice({ deduct: false });
      const stockBefore = (await getItem(item.id)).stock_count;
      expect(stockBefore).toBe(100);

      const unauthorized = await client.rpc("return_stock_for_credit_note", {
        p_document_id: inv.id,
        p_user_id: uid(),
      });
      expect(unauthorized.error).not.toBeNull();
      expect(unauthorized.error!.message).toContain("Not authorized");

      const { data: savedId, error } = await client.rpc("save_adjustment_note", {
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
      });
      expect(error).toBeNull();
      const cnId = typeof savedId === "string" ? savedId : (savedId as any)[0];
      expect((await getDocumentAdmin(cnId)).status).toBe("issued");
      expect((await getItem(item.id)).stock_count).toBe(stockBefore);
      expect(await getStockMovements(cnId, "return_in")).toHaveLength(0);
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
