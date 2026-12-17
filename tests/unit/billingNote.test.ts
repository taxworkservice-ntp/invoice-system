import { describe, expect, it } from "vitest";
import {
  BILLING_NOTE_DRAFT_ONLY_MESSAGE,
  diffBillingNoteSelection,
  getBillingNoteEditState,
  planBillingNoteInvoiceChanges,
  resolveBillingNoteDealId,
  type BillingNoteInvoicePlanInput,
} from "../../src/lib/billingNote";

describe("getBillingNoteEditState", () => {
  it("keeps a new note editable with no save-block message", () => {
    expect(getBillingNoteEditState(undefined)).toEqual({
      isDraft: true,
      readOnly: false,
      canSave: true,
      saveBlockedMessage: null,
    });
  });

  it("keeps draft notes editable", () => {
    expect(getBillingNoteEditState("draft")).toEqual({
      isDraft: true,
      readOnly: false,
      canSave: true,
      saveBlockedMessage: null,
    });
  });

  it.each(["sent", "partially_paid", "paid", "voided"] as const)(
    "makes %s notes read-only and save-blocked with a Thai message",
    (status) => {
      expect(getBillingNoteEditState(status)).toEqual({
        isDraft: false,
        readOnly: true,
        canSave: false,
        saveBlockedMessage: BILLING_NOTE_DRAFT_ONLY_MESSAGE,
      });
      expect(BILLING_NOTE_DRAFT_ONLY_MESSAGE).toBe("แก้ไขได้เฉพาะใบวางบิลฉบับร่างเท่านั้น");
    },
  );
});

describe("resolveBillingNoteDealId", () => {
  it("prefers an explicit dealId even when invoices span multiple deals", () => {
    expect(
      resolveBillingNoteDealId({
        explicitDealId: "deal-entry",
        invoiceDealIds: ["deal-a", "deal-b"],
      }),
    ).toEqual({ dealId: "deal-entry", source: "explicit" });
  });

  it("uses the single shared deal when every invoice belongs to it", () => {
    expect(
      resolveBillingNoteDealId({
        invoiceDealIds: ["deal-a", "deal-a"],
      }),
    ).toEqual({ dealId: "deal-a", source: "shared" });
  });

  it("uses the shared deal when some selected invoices are deal-less", () => {
    expect(
      resolveBillingNoteDealId({
        explicitDealId: "   ",
        invoiceDealIds: ["deal-a", null, undefined],
      }),
    ).toEqual({ dealId: "deal-a", source: "shared" });
  });

  it("requests a new deal for cross-deal selections", () => {
    expect(
      resolveBillingNoteDealId({
        explicitDealId: null,
        invoiceDealIds: ["deal-a", "deal-b"],
      }),
    ).toEqual({ dealId: null, source: "new" });
  });

  it("requests a new deal when all selected invoices are deal-less", () => {
    expect(resolveBillingNoteDealId({ invoiceDealIds: [null, undefined] })).toEqual({
      dealId: null,
      source: "new",
    });
  });
});

describe("diffBillingNoteSelection", () => {
  it("classifies added, kept and removed invoice ids", () => {
    expect(diffBillingNoteSelection(["inv-1", "inv-2"], ["inv-2", "inv-3"])).toEqual({
      addedIds: ["inv-3"],
      keptIds: ["inv-2"],
      removedIds: ["inv-1"],
    });
  });

  it("treats every selection as added for a new note", () => {
    expect(diffBillingNoteSelection([], ["inv-1"])).toEqual({
      addedIds: ["inv-1"],
      keptIds: [],
      removedIds: [],
    });
  });
});

describe("planBillingNoteInvoiceChanges", () => {
  const plan = (
    invoices: BillingNoteInvoicePlanInput[],
    saved: string[],
    selected: string[],
    targetDealId: string | null = "deal-note",
  ) =>
    new Map(
      planBillingNoteInvoiceChanges({
        invoices,
        selection: diffBillingNoteSelection(saved, selected),
        targetDealId,
      }).map((change) => [change.id, change]),
    );

  it("flips selected sent invoices to in_billing and never re-parents existing deals", () => {
    const result = plan(
      [
        { id: "inv-a", status: "sent", deal_id: "deal-a" },
        { id: "inv-b", status: "sent", deal_id: "deal-b" },
      ],
      [],
      ["inv-a", "inv-b"],
      null, // cross-deal billing run creates a new deal server-side
    );

    expect(result.get("inv-a")).toEqual({
      id: "inv-a",
      nextStatus: "in_billing",
      nextDealId: null,
    });
    expect(result.get("inv-b")).toEqual({
      id: "inv-b",
      nextStatus: "in_billing",
      nextDealId: null,
    });
  });

  it("lets deal-less selected invoices adopt the billing note's deal", () => {
    const result = plan(
      [{ id: "inv-orphan", status: "sent", deal_id: null }],
      [],
      ["inv-orphan"],
      "deal-note",
    );
    expect(result.get("inv-orphan")).toEqual({
      id: "inv-orphan",
      nextStatus: "in_billing",
      nextDealId: "deal-note",
    });
  });

  it("does not downgrade paid or partially_paid invoices when added/kept", () => {
    const result = plan(
      [
        { id: "inv-paid", status: "paid", deal_id: "deal-a" },
        { id: "inv-partial", status: "partially_paid", deal_id: "deal-a" },
      ],
      ["inv-paid"],
      ["inv-paid", "inv-partial"],
    );
    expect(result.get("inv-paid")).toEqual({
      id: "inv-paid",
      nextStatus: null,
      nextDealId: null,
    });
    expect(result.get("inv-partial")).toEqual({
      id: "inv-partial",
      nextStatus: null,
      nextDealId: null,
    });
  });

  it("restores only in_billing removed invoices to sent and keeps their deal", () => {
    const result = plan(
      [
        { id: "inv-in-billing", status: "in_billing", deal_id: "deal-a" },
        { id: "inv-paid", status: "paid", deal_id: "deal-b" },
        { id: "inv-partial", status: "partially_paid", deal_id: "deal-c" },
      ],
      ["inv-in-billing", "inv-paid", "inv-partial"],
      [],
    );
    expect(result.get("inv-in-billing")).toEqual({
      id: "inv-in-billing",
      nextStatus: "sent",
      nextDealId: null,
    });
    expect(result.get("inv-paid")).toEqual({
      id: "inv-paid",
      nextStatus: null,
      nextDealId: null,
    });
    expect(result.get("inv-partial")).toEqual({
      id: "inv-partial",
      nextStatus: null,
      nextDealId: null,
    });
  });

  it("leaves untouched invoices alone when adding and removing in one save", () => {
    const result = plan(
      [
        { id: "inv-kept", status: "in_billing", deal_id: "deal-a" },
        { id: "inv-removed", status: "in_billing", deal_id: "deal-b" },
        { id: "inv-added", status: "sent", deal_id: "deal-c" },
        { id: "inv-other", status: "sent", deal_id: "deal-d" },
      ],
      ["inv-kept", "inv-removed"],
      ["inv-kept", "inv-added"],
    );
    expect(result.get("inv-kept")).toEqual({
      id: "inv-kept",
      nextStatus: null,
      nextDealId: null,
    });
    expect(result.get("inv-removed")).toEqual({
      id: "inv-removed",
      nextStatus: "sent",
      nextDealId: null,
    });
    expect(result.get("inv-added")).toEqual({
      id: "inv-added",
      nextStatus: "in_billing",
      nextDealId: null,
    });
    expect(result.get("inv-other")).toEqual({
      id: "inv-other",
      nextStatus: null,
      nextDealId: null,
    });
  });
});
