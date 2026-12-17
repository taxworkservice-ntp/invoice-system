import { describe, expect, it } from "vitest";
import {
  computeDealFinancialSummary,
  getFinancialSummaryBadge,
  type FinancialsDocLike,
} from "../../src/lib/dealFinancials";

describe("getFinancialSummaryBadge", () => {
  it("shows a neutral badge when there is no collection document", () => {
    expect(
      getFinancialSummaryBadge({ hasCollectionDoc: false, outstanding: 0, amountReceived: 0 }),
    ).toEqual({
      label: "ยังไม่มีเอกสารเรียกเก็บ",
      tone: "neutral",
    });
    // Even a stray outstanding figure cannot turn the quote/DN-only deal green.
    expect(
      getFinancialSummaryBadge({ hasCollectionDoc: false, outstanding: 100, amountReceived: 0 }),
    ).toEqual({
      label: "ยังไม่มีเอกสารเรียกเก็บ",
      tone: "neutral",
    });
  });

  it("shows amber when a collection document has an outstanding balance", () => {
    expect(
      getFinancialSummaryBadge({ hasCollectionDoc: true, outstanding: 25, amountReceived: 10 }),
    ).toEqual({
      label: "ยังมียอดค้าง",
      tone: "warning",
    });
  });

  it("does not show green for a zero-outstanding invoice with nothing received", () => {
    expect(
      getFinancialSummaryBadge({ hasCollectionDoc: true, outstanding: 0, amountReceived: 0 }),
    ).toEqual({
      label: "ครบตามเอกสาร",
      tone: "info",
    });
  });

  it("shows green only when a collection document is settled with money received", () => {
    expect(
      getFinancialSummaryBadge({ hasCollectionDoc: true, outstanding: 0, amountReceived: 100 }),
    ).toEqual({
      label: "รับครบแล้ว",
      tone: "success",
    });
  });
});

describe("financial summary badge through computeDealFinancialSummary", () => {
  function badgeFor(
    docs: FinancialsDocLike[],
    fallback?: FinancialsDocLike | null,
  ) {
    return getFinancialSummaryBadge(computeDealFinancialSummary(docs, fallback ?? docs[0] ?? null));
  }

  it("quote-only / DN-only deals stay neutral", () => {
    expect(
      badgeFor([
        {
          doc_type: "quotation",
          status: "sent",
          total_amount: 300,
          net_payable: 300,
          amount_received: 0,
        },
      ]),
    ).toEqual({ label: "ยังไม่มีเอกสารเรียกเก็บ", tone: "neutral" });
    expect(
      badgeFor([
        {
          doc_type: "delivery_note",
          status: "sent",
          total_amount: 300,
          net_payable: 300,
          amount_received: 0,
        },
      ]),
    ).toEqual({ label: "ยังไม่มีเอกสารเรียกเก็บ", tone: "neutral" });
  });

  it("invoice cancelled by a full credit note with no receipt is not green", () => {
    const invoice: FinancialsDocLike = {
      id: "inv-1",
      doc_type: "invoice",
      status: "sent",
      total_amount: 1000,
      vat_amount: 0,
      net_payable: 1000,
      amount_received: 0,
    };
    const creditNote: FinancialsDocLike = {
      id: "cn-1",
      doc_type: "credit_note",
      status: "issued",
      total_amount: 1000,
      vat_amount: 0,
      net_payable: 1000,
    };
    const summary = computeDealFinancialSummary([invoice, creditNote], invoice);
    expect(summary.hasCollectionDoc).toBe(true);
    expect(summary.amountReceived).toBe(0);
    expect(summary.outstanding).toBe(0);
    expect(getFinancialSummaryBadge(summary)).toEqual({
      label: "ครบตามเอกสาร",
      tone: "info",
    });
  });

  it("partially paid invoice stays amber", () => {
    const invoice: FinancialsDocLike = {
      id: "inv-2",
      doc_type: "invoice",
      status: "partially_paid",
      total_amount: 1000,
      vat_amount: 0,
      net_payable: 1000,
      amount_received: 400,
    };
    const summary = computeDealFinancialSummary([invoice], invoice);
    expect(summary.outstanding).toBe(600);
    expect(getFinancialSummaryBadge(summary)).toEqual({
      label: "ยังมียอดค้าง",
      tone: "warning",
    });
  });

  it("paid invoice with a receipt is green", () => {
    const invoice: FinancialsDocLike = {
      id: "inv-3",
      doc_type: "invoice",
      status: "paid",
      total_amount: 1000,
      vat_amount: 0,
      net_payable: 1000,
      amount_received: 0,
    };
    const receipt: FinancialsDocLike = {
      id: "rc-1",
      doc_type: "receipt",
      status: "generated",
      total_amount: 1000,
      net_payable: 1000,
      amount_received: 1000,
      converted_from_id: "inv-3",
    };
    const summary = computeDealFinancialSummary([invoice, receipt], invoice);
    expect(summary.amountReceived).toBe(1000);
    expect(summary.outstanding).toBe(0);
    expect(getFinancialSummaryBadge(summary)).toEqual({
      label: "รับครบแล้ว",
      tone: "success",
    });
  });

  it("billing-note covered invoice counts once through the note", () => {
    const invoice: FinancialsDocLike = {
      id: "inv-4",
      doc_type: "invoice",
      status: "in_billing",
      total_amount: 1000,
      vat_amount: 0,
      net_payable: 1000,
      amount_received: 0,
    };
    const unpaidNote: FinancialsDocLike = {
      id: "bn-1",
      doc_type: "billing_note",
      status: "sent",
      total_amount: 1000,
      vat_amount: 0,
      net_payable: 1000,
      amount_received: 0,
      billing_invoices: [{ invoice_id: "inv-4" }],
    };
    const unpaidSummary = computeDealFinancialSummary([invoice, unpaidNote], invoice);
    expect(unpaidSummary.hasCollectionDoc).toBe(true);
    expect(unpaidSummary.netPayable).toBe(1000);
    expect(unpaidSummary.outstanding).toBe(1000);
    expect(getFinancialSummaryBadge(unpaidSummary)).toEqual({
      label: "ยังมียอดค้าง",
      tone: "warning",
    });

    const paidNote: FinancialsDocLike = {
      ...unpaidNote,
      status: "paid",
      amount_received: 1000,
    };
    const paidSummary = computeDealFinancialSummary([invoice, paidNote], invoice);
    expect(paidSummary.hasCollectionDoc).toBe(true);
    expect(paidSummary.amountReceived).toBe(1000);
    expect(paidSummary.outstanding).toBe(0);
    expect(getFinancialSummaryBadge(paidSummary)).toEqual({
      label: "รับครบแล้ว",
      tone: "success",
    });
  });
});
