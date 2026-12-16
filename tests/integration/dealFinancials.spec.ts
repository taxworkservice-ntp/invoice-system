import { describe, it, expect } from "vitest";
import {
  computeDealCompletionStats,
  computeDealFinancialSummary,
} from "../../src/lib/dealFinancials";
import { pickAmountDocument } from "../../src/lib/dealStatus";
import type { Document } from "../../src/types";

function doc(overrides: Partial<Document> & Pick<Document, "doc_type" | "status">): Document {
  return {
    id: crypto.randomUUID(),
    subtotal: 0,
    vat_amount: 0,
    total_amount: 0,
    wht_amount: 0,
    net_payable: 0,
    amount_received: 0,
    ...overrides,
  } as Document;
}

describe("computeDealFinancialSummary", () => {
  it("computes outstanding for an unpaid invoice", () => {
    const summary = computeDealFinancialSummary([
      doc({ doc_type: "invoice", status: "sent", total_amount: 1070, net_payable: 1070 }),
    ]);
    expect(summary.grossAmount).toBe(1070);
    expect(summary.netPayable).toBe(1070);
    expect(summary.outstanding).toBe(1070);
    expect(summary.customerCredit).toBe(0);
  });

  it("exposes the before-VAT breakdown of the source document", () => {
    const summary = computeDealFinancialSummary([
      doc({
        doc_type: "invoice", status: "sent",
        subtotal: 380_000, vat_amount: 26_600, total_amount: 406_600, net_payable: 406_600,
      }),
    ]);
    expect(summary.subtotalBeforeVat).toBe(380_000);
    expect(summary.vatAmount).toBe(26_600);
    // VAT-exempt / legacy docs without vat_amount keep the breakdown hidden
    const exempt = computeDealFinancialSummary([
      doc({ doc_type: "invoice", status: "sent", total_amount: 1_000, net_payable: 1_000 }),
    ]);
    expect(exempt.vatAmount).toBe(0);
    expect(exempt.subtotalBeforeVat).toBe(1_000);
  });

  it("reconciles a fully-paid deal", () => {
    const summary = computeDealFinancialSummary([
      doc({
        doc_type: "invoice", status: "paid",
        total_amount: 208650, wht_amount: 5850, net_payable: 202800,
        amount_received: 202800,
      }),
      doc({ doc_type: "receipt", status: "generated", amount_received: 202800 }),
    ]);
    expect(summary.netPayable).toBe(202800);
    expect(summary.amountReceived).toBe(202800);
    expect(summary.outstanding).toBe(0);
    expect(summary.customerCredit).toBe(0);
    // WHT accumulated proportionally from receipts = full expected WHT
    expect(summary.whtAmount).toBe(5850);
  });

  it("nets the credit note's own WHT when crediting a fully-paid invoice", () => {
    // Invoice paid in full; CN issued afterwards reverses part of it.
    const summary = computeDealFinancialSummary([
      doc({
        doc_type: "invoice", status: "paid",
        total_amount: 208650, wht_amount: 5850, net_payable: 202800,
        amount_received: 202800,
      }),
      doc({ doc_type: "receipt", status: "generated", amount_received: 202800 }),
      doc({
        doc_type: "credit_note", status: "issued",
        total_amount: 139100, vat_amount: 9100, wht_amount: 3900, net_payable: 135200,
      }),
    ]);
    // Due = invoice net − CN net (CN releases its own WHT)
    expect(summary.afterAdjustment).toBe(67600);
    expect(summary.outstanding).toBe(0);
    expect(summary.customerCredit).toBe(135200);
    expect(summary.creditWht).toBe(3900);
  });

  it("debit notes increase the due by their net amount", () => {
    const summary = computeDealFinancialSummary([
      doc({ doc_type: "invoice", status: "sent", total_amount: 1070, net_payable: 1070 }),
      doc({
        doc_type: "debit_note", status: "issued",
        total_amount: 214, vat_amount: 14, wht_amount: 6, net_payable: 208,
      }),
    ]);
    expect(summary.afterAdjustment).toBe(1278);
    expect(summary.outstanding).toBe(1278);
  });

  it("ignores voided and draft adjustment notes", () => {
    const summary = computeDealFinancialSummary([
      doc({ doc_type: "invoice", status: "sent", total_amount: 1070, net_payable: 1070 }),
      doc({ doc_type: "credit_note", status: "voided", total_amount: 500, net_payable: 500 }),
      doc({ doc_type: "credit_note", status: "draft", total_amount: 300, net_payable: 300 }),
    ]);
    expect(summary.creditTotal).toBe(0);
    expect(summary.afterAdjustment).toBe(1070);
  });

  it("flags reference-only source when only a quotation and delivery note exist", () => {
    // QT + DN issued but nothing billable yet — the deal detail summary must
    // present the amounts as reference figures, not as a tax-invoice receivable.
    const summary = computeDealFinancialSummary(
      [
        doc({
          doc_type: "quotation", status: "sent",
          total_amount: 695500, wht_amount: 19500, net_payable: 676000,
        }),
        doc({ doc_type: "delivery_note", status: "sent", total_amount: 695500, net_payable: 695500 }),
      ],
      doc({
        doc_type: "quotation", status: "sent",
        total_amount: 695500, wht_amount: 19500, net_payable: 676000,
      }),
    );
    expect(summary.hasCollectionDoc).toBe(false);
    expect(summary.sourceDocType).toBe("quotation");
    expect(summary.netPayable).toBe(676000);
  });

  it("flags a collection document when an invoice exists", () => {
    const summary = computeDealFinancialSummary([
      doc({ doc_type: "invoice", status: "sent", total_amount: 1070, net_payable: 1070 }),
    ]);
    expect(summary.hasCollectionDoc).toBe(true);
    expect(summary.sourceDocType).toBe("invoice");
  });
});

function invoice(overrides: Partial<Document> & Pick<Document, "status">) {
  return doc({ doc_type: "invoice", ...overrides });
}

function billingNote(overrides: Partial<Document> & Pick<Document, "status">) {
  return doc({ doc_type: "billing_note", ...overrides });
}

function receipt(overrides: Partial<Document> & Pick<Document, "status">) {
  return doc({ doc_type: "receipt", ...overrides });
}

describe("computeDealFinancialSummary — multi-document deals", () => {
  it("aggregates two sent invoices where one is paid (either order)", () => {
    const inv1 = invoice({
      status: "sent",
      total_amount: 1070,
      net_payable: 1070,
      issue_date: "2026-09-01",
    });
    const inv2 = invoice({
      status: "paid",
      total_amount: 2140,
      net_payable: 2140,
      amount_received: 2140,
      issue_date: "2026-09-02",
    });
    const rc = receipt({
      status: "generated",
      amount_received: 2140,
      converted_from_id: inv2.id,
    });

    for (const documents of [
      [inv1, inv2, rc],
      [inv2, inv1, rc],
    ]) {
      const summary = computeDealFinancialSummary(documents);
      expect(summary.grossAmount).toBe(3210);
      expect(summary.netPayable).toBe(3210);
      expect(summary.amountReceived).toBe(2140);
      expect(summary.outstanding).toBe(1070);
      expect(summary.customerCredit).toBe(0);
      expect(summary.sourceDocType).toBe("invoice");
      expect(summary.hasCollectionDoc).toBe(true);
      expect(summary.receiptCount).toBe(1);
    }
  });

  it("aggregates two sent invoices where the older one is paid (either order)", () => {
    const inv1 = invoice({
      status: "paid",
      total_amount: 1070,
      net_payable: 1070,
      amount_received: 1070,
      issue_date: "2026-09-01",
    });
    const inv2 = invoice({
      status: "sent",
      total_amount: 2140,
      net_payable: 2140,
      issue_date: "2026-09-02",
    });
    const rc = receipt({
      status: "generated",
      amount_received: 1070,
      converted_from_id: inv1.id,
    });

    for (const documents of [
      [inv1, inv2, rc],
      [inv2, inv1, rc],
    ]) {
      const summary = computeDealFinancialSummary(documents);
      expect(summary.amountReceived).toBe(1070);
      expect(summary.outstanding).toBe(2140);
      expect(summary.customerCredit).toBe(0);
    }
  });

  it("aggregates two paid invoices with two receipts without double-counting", () => {
    const inv1 = invoice({
      status: "paid",
      total_amount: 1070,
      wht_amount: 30,
      net_payable: 1070,
      amount_received: 1070,
    });
    const inv2 = invoice({
      status: "paid",
      total_amount: 2140,
      wht_amount: 60,
      net_payable: 2140,
      amount_received: 2140,
    });
    const rc1 = receipt({ status: "generated", amount_received: 1070, converted_from_id: inv1.id });
    const rc2 = receipt({ status: "generated", amount_received: 2140, converted_from_id: inv2.id });
    const summary = computeDealFinancialSummary([inv1, inv2, rc1, rc2]);
    expect(summary.grossAmount).toBe(3210);
    expect(summary.netPayable).toBe(3210);
    expect(summary.expectedWhtAmount).toBe(90);
    expect(summary.amountReceived).toBe(3210);
    expect(summary.outstanding).toBe(0);
    expect(summary.customerCredit).toBe(0);
  });

  it("aggregates two billing notes (unpaid) instead of only the first", () => {
    const bn1 = billingNote({ status: "sent", total_amount: 1070, net_payable: 1070 });
    const bn2 = billingNote({ status: "sent", total_amount: 2140, net_payable: 2140 });
    const summary = computeDealFinancialSummary([bn1, bn2]);
    expect(summary.grossAmount).toBe(3210);
    expect(summary.netPayable).toBe(3210);
    expect(summary.amountReceived).toBe(0);
    expect(summary.outstanding).toBe(3210);
    expect(summary.sourceDocType).toBe("billing_note");
    expect(summary.hasCollectionDoc).toBe(true);
  });

  it("aggregates two paid billing notes with two receipts", () => {
    const bn1 = billingNote({
      status: "paid",
      total_amount: 1070,
      net_payable: 1070,
      amount_received: 1070,
    });
    const bn2 = billingNote({
      status: "paid",
      total_amount: 2140,
      net_payable: 2140,
      amount_received: 2140,
    });
    const rc1 = receipt({ status: "generated", amount_received: 1070, converted_from_id: bn1.id });
    const rc2 = receipt({ status: "generated", amount_received: 2140, converted_from_id: bn2.id });
    const summary = computeDealFinancialSummary([bn1, bn2, rc1, rc2]);
    expect(summary.grossAmount).toBe(3210);
    expect(summary.netPayable).toBe(3210);
    expect(summary.amountReceived).toBe(3210);
    expect(summary.outstanding).toBe(0);
    expect(summary.customerCredit).toBe(0);
  });

  it("nets a credit note against another invoice's deal total (net due 570, no false credit)", () => {
    const inv1 = invoice({ status: "sent", total_amount: 1070, net_payable: 1070 });
    const inv2 = invoice({
      status: "paid",
      total_amount: 2140,
      net_payable: 2140,
      amount_received: 2140,
    });
    const cn = doc({
      doc_type: "credit_note",
      status: "issued",
      total_amount: 535,
      vat_amount: 35,
      net_payable: 500,
      converted_from_id: inv2.id,
    });
    const rc = receipt({ status: "generated", amount_received: 2140, converted_from_id: inv2.id });

    for (const documents of [
      [inv1, inv2, cn, rc],
      [inv2, inv1, cn, rc],
    ]) {
      const summary = computeDealFinancialSummary(documents);
      expect(summary.grossAmount).toBe(3210);
      expect(summary.netPayable).toBe(3210);
      expect(summary.creditTotal).toBe(535);
      expect(summary.creditNet).toBe(500);
      expect(summary.afterAdjustment).toBe(2710);
      expect(summary.amountReceived).toBe(2140);
      expect(summary.outstanding).toBe(570);
      expect(summary.customerCredit).toBe(0);
    }
  });

  it("aggregates multiple WHT rates and multiple receipts proportionally", () => {
    const inv1 = invoice({
      status: "partially_paid",
      total_amount: 107000,
      vat_amount: 7000,
      wht_amount: 3000,
      net_payable: 104000,
      amount_received: 0,
    });
    const inv2 = invoice({
      status: "partially_paid",
      total_amount: 53500,
      vat_amount: 3500,
      wht_amount: 2500,
      net_payable: 51000,
      amount_received: 0,
    });
    const rc1 = receipt({ status: "generated", amount_received: 50000, converted_from_id: inv1.id });
    const rc2 = receipt({ status: "generated", amount_received: 40000, converted_from_id: inv2.id });
    const summary = computeDealFinancialSummary([inv1, inv2, rc1, rc2]);
    expect(summary.grossAmount).toBe(160500);
    expect(summary.vatAmount).toBe(10500);
    expect(summary.subtotalBeforeVat).toBe(150000);
    expect(summary.netPayable).toBe(155000);
    expect(summary.expectedWhtAmount).toBe(5500);
    expect(summary.amountReceived).toBe(90000);
    expect(summary.outstanding).toBe(65000);
    expect(summary.customerCredit).toBe(0);
    expect(summary.whtAmount).toBe(3193.55);
  });

  it("excludes draft and voided collection documents from due/gross/source", () => {
    const sent = invoice({ status: "sent", total_amount: 2140, net_payable: 2140 });
    const draft = invoice({ status: "draft", total_amount: 5000, net_payable: 5000 });
    const draftNote = billingNote({ status: "draft", total_amount: 9000, net_payable: 9000 });
    const voided = invoice({ status: "voided", total_amount: 7000, net_payable: 7000 });

    const withDraft = computeDealFinancialSummary([draft, sent, draftNote, voided]);
    expect(withDraft.hasCollectionDoc).toBe(true);
    expect(withDraft.sourceDocType).toBe("invoice");
    expect(withDraft.grossAmount).toBe(2140);
    expect(withDraft.netPayable).toBe(2140);
    expect(withDraft.outstanding).toBe(2140);
    expect(withDraft.expectedWhtAmount).toBe(0);

    const onlyDrafts = computeDealFinancialSummary([draft, draftNote]);
    expect(onlyDrafts.hasCollectionDoc).toBe(false);
    expect(onlyDrafts.sourceDocType).toBeNull();
    expect(onlyDrafts.grossAmount).toBe(0);
    expect(onlyDrafts.netPayable).toBe(0);
    expect(onlyDrafts.outstanding).toBe(0);

    const draftFallback = invoice({
      status: "draft",
      total_amount: 5000,
      wht_amount: 100,
      net_payable: 4900,
    });
    const draftFallbackSummary = computeDealFinancialSummary([draftFallback], draftFallback);
    expect(draftFallbackSummary.hasCollectionDoc).toBe(false);
    expect(draftFallbackSummary.sourceDocType).toBe("invoice");
    expect(draftFallbackSummary.grossAmount).toBe(5000);
    expect(draftFallbackSummary.netPayable).toBe(4900);
    expect(draftFallbackSummary.expectedWhtAmount).toBe(100);
    expect(draftFallbackSummary.outstanding).toBe(0);

    const draftNoteFallback = billingNote({
      status: "draft",
      total_amount: 2500,
      net_payable: 2500,
    });
    const draftNoteSummary = computeDealFinancialSummary([draftNoteFallback], draftNoteFallback);
    expect(draftNoteSummary.hasCollectionDoc).toBe(false);
    expect(draftNoteSummary.sourceDocType).toBe("billing_note");
    expect(draftNoteSummary.grossAmount).toBe(2500);
    expect(draftNoteSummary.outstanding).toBe(0);

    const voidedFallback = invoice({ status: "voided", total_amount: 5000, net_payable: 5000 });
    const voidedFallbackSummary = computeDealFinancialSummary([voidedFallback], voidedFallback);
    expect(voidedFallbackSummary.hasCollectionDoc).toBe(false);
    expect(voidedFallbackSummary.sourceDocType).toBeNull();
    expect(voidedFallbackSummary.grossAmount).toBe(0);
  });

  it("uses the display fallback for quotation + delivery note deals", () => {
    const quote = doc({
      doc_type: "quotation",
      status: "sent",
      total_amount: 695500,
      wht_amount: 19500,
      net_payable: 676000,
    });
    const dn = doc({
      doc_type: "delivery_note",
      status: "sent",
      total_amount: 695500,
      net_payable: 695500,
    });
    const documents = [quote, dn];
    const fallback = pickAmountDocument(documents);
    expect(fallback?.id).toBe(quote.id);
    const summary = computeDealFinancialSummary(documents, fallback);
    expect(summary.hasCollectionDoc).toBe(false);
    expect(summary.sourceDocType).toBe("quotation");
    expect(summary.grossAmount).toBe(695500);
    expect(summary.netPayable).toBe(676000);
    expect(summary.expectedWhtAmount).toBe(19500);
    expect(summary.outstanding).toBe(0);
  });

  it("counts a billing note instead of its covered invoice, but keeps an unlinked sent invoice", () => {
    const linkedInv = invoice({
      status: "in_billing",
      total_amount: 1070,
      net_payable: 1070,
    });
    const bn = billingNote({
      status: "sent",
      total_amount: 1070,
      net_payable: 1070,
      billing_invoices: [{ invoice_id: linkedInv.id }],
    });
    const unlinkedInv = invoice({ status: "sent", total_amount: 500, net_payable: 500 });
    const summary = computeDealFinancialSummary([linkedInv, bn, unlinkedInv]);
    expect(summary.grossAmount).toBe(1570);
    expect(summary.netPayable).toBe(1570);
    expect(summary.outstanding).toBe(1570);
    expect(summary.sourceDocType).toBe("billing_note");

    // Same documents without the attached link array: status fallback (in_billing)
    // still keeps the invoice out of the aggregation.
    const fallbackSummary = computeDealFinancialSummary([
      invoice({ status: "in_billing", total_amount: 1070, net_payable: 1070 }),
      billingNote({ status: "sent", total_amount: 1070, net_payable: 1070 }),
      invoice({ status: "sent", total_amount: 500, net_payable: 500 }),
    ]);
    expect(fallbackSummary.grossAmount).toBe(1570);
    expect(fallbackSummary.outstanding).toBe(1570);
  });

  it("excludes an explicitly linked paid invoice even when its amount_received is populated", () => {
    const inv = invoice({
      status: "paid",
      total_amount: 1070,
      net_payable: 1070,
      amount_received: 1070,
    });
    const bn = billingNote({
      status: "paid",
      total_amount: 1070,
      net_payable: 1070,
      amount_received: 1070,
    });
    const rc = receipt({ status: "generated", amount_received: 1070, converted_from_id: bn.id });
    const summary = computeDealFinancialSummary([inv, bn, rc], null, {
      invoiceIdsInBillingNote: new Set([inv.id]),
    });
    expect(summary.grossAmount).toBe(1070);
    expect(summary.netPayable).toBe(1070);
    expect(summary.amountReceived).toBe(1070);
    expect(summary.outstanding).toBe(0);
  });

  it("handles mixed receipt and source payment paths without losing either", () => {
    // Paid billing note 1,000 (receipt + mirrored source amount) plus a
    // separately paid invoice 500 recorded only on the invoice row.
    const bn = billingNote({
      status: "paid",
      total_amount: 1000,
      net_payable: 1000,
      amount_received: 1000,
    });
    const bnReceipt = receipt({
      status: "generated",
      amount_received: 1000,
      converted_from_id: bn.id,
    });
    const invSourceOnly = invoice({
      status: "paid",
      total_amount: 500,
      net_payable: 500,
      amount_received: 500,
    });
    const sourceMixed = computeDealFinancialSummary([bn, bnReceipt, invSourceOnly]);
    expect(sourceMixed.grossAmount).toBe(1500);
    expect(sourceMixed.netPayable).toBe(1500);
    expect(sourceMixed.amountReceived).toBe(1500);
    expect(sourceMixed.outstanding).toBe(0);
    expect(sourceMixed.customerCredit).toBe(0);

    // Both paid only through receipts: linked receipts on BN and invoice.
    const invReceiptOnly = invoice({
      status: "paid",
      total_amount: 500,
      net_payable: 500,
      amount_received: 0,
    });
    const invReceipt = receipt({
      status: "generated",
      amount_received: 500,
      converted_from_id: invReceiptOnly.id,
    });
    const receiptMixed = computeDealFinancialSummary([
      bn,
      bnReceipt,
      invReceiptOnly,
      invReceipt,
    ]);
    expect(receiptMixed.grossAmount).toBe(1500);
    expect(receiptMixed.amountReceived).toBe(1500);
    expect(receiptMixed.outstanding).toBe(0);
  });

  it("does not double-count a receipt mirroring its source amount", () => {
    const inv = invoice({
      status: "paid",
      total_amount: 202800,
      wht_amount: 5850,
      net_payable: 202800,
      amount_received: 202800,
    });
    const rc = receipt({
      status: "generated",
      amount_received: 202800,
      converted_from_id: inv.id,
    });
    const summary = computeDealFinancialSummary([inv, rc]);
    expect(summary.amountReceived).toBe(202800);
    expect(summary.outstanding).toBe(0);
    expect(summary.whtAmount).toBe(5850);
  });
});

describe("deal completion summary helpers", () => {
  it("totalCollected sums all received money; lastPaid keeps BN > invoice > receipt priority", () => {
    const inv1 = invoice({
      status: "paid",
      total_amount: 1070,
      net_payable: 1070,
      amount_received: 1070,
      paid_at: "2026-09-01T10:00:00Z",
    });
    const inv2 = invoice({
      status: "paid",
      total_amount: 2140,
      net_payable: 2140,
      amount_received: 2140,
      paid_at: "2026-09-02T10:00:00Z",
    });
    const rc1 = receipt({
      status: "generated",
      amount_received: 1070,
      converted_from_id: inv1.id,
      issue_date: "2026-09-01",
    });
    const rc2 = receipt({
      status: "generated",
      amount_received: 2140,
      converted_from_id: inv2.id,
      issue_date: "2026-09-02",
    });
    const documents = [inv1, inv2, rc1, rc2];
    const summary = computeDealFinancialSummary(documents);
    expect(summary.amountReceived).toBe(3210);
    const stats = computeDealCompletionStats(documents, summary);
    expect(stats.totalCollected).toBe(3210);
    expect(stats.docCount).toBe(4);
    expect(stats.lastPaid?.id).toBe(inv2.id);
  });
});
