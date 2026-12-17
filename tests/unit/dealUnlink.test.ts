import { describe, expect, it } from "vitest";
import {
  canUnlinkBillingNoteInvoices,
  canUnlinkInvoiceDeliveryNotes,
  getUnlinkErrorMessage,
  hasActiveBillingLinks,
} from "../../src/lib/dealUnlink";

describe("canUnlinkInvoiceDeliveryNotes", () => {
  const base = {
    docType: "invoice",
    status: "sent",
    hasActiveDnLinks: true,
    hasActiveReceipt: false,
    hasActiveBillingNoteLink: false,
  };

  it.each(["sent", "overdue"])("allows a %s invoice with active DN links", (status) => {
    expect(canUnlinkInvoiceDeliveryNotes({ ...base, status })).toBe(true);
  });

  it.each([
    "draft",
    "paid",
    "partially_paid",
    "in_billing",
    "generated",
    "voided",
    "converted",
    "issued",
  ])("rejects an invoice in status %s", (status) => {
    expect(canUnlinkInvoiceDeliveryNotes({ ...base, status })).toBe(false);
  });

  it("rejects when there are no active DN links", () => {
    expect(canUnlinkInvoiceDeliveryNotes({ ...base, hasActiveDnLinks: false })).toBe(false);
  });

  it("rejects when a non-voided receipt or active billing note link exists", () => {
    expect(canUnlinkInvoiceDeliveryNotes({ ...base, hasActiveReceipt: true })).toBe(false);
    expect(canUnlinkInvoiceDeliveryNotes({ ...base, hasActiveBillingNoteLink: true })).toBe(false);
  });

  it("rejects a document that is not an invoice", () => {
    expect(canUnlinkInvoiceDeliveryNotes({ ...base, docType: "billing_note" })).toBe(false);
  });
});

describe("canUnlinkBillingNoteInvoices", () => {
  const base = {
    docType: "billing_note",
    status: "sent",
    hasActiveLinks: true,
    linkedInvoiceStatuses: ["in_billing"],
    hasActiveReceipt: false,
  };

  it.each(["draft", "sent", "overdue"])("allows a %s billing note with safe links", (status) => {
    expect(canUnlinkBillingNoteInvoices({ ...base, status })).toBe(true);
  });

  it("allows a mix of in_billing, sent, overdue and voided linked invoices", () => {
    expect(
      canUnlinkBillingNoteInvoices({
        ...base,
        linkedInvoiceStatuses: ["in_billing", "sent", "overdue", "voided"],
      }),
    ).toBe(true);
  });

  it.each(["paid", "partially_paid", "generated", "voided", "in_billing"])(
    "rejects a billing note in status %s",
    (status) => {
      expect(canUnlinkBillingNoteInvoices({ ...base, status })).toBe(false);
    },
  );

  it("rejects when there are no active links or statuses are missing", () => {
    expect(canUnlinkBillingNoteInvoices({ ...base, hasActiveLinks: false })).toBe(false);
    expect(canUnlinkBillingNoteInvoices({ ...base, linkedInvoiceStatuses: [] })).toBe(false);
  });

  it("rejects when any linked invoice is unsafe", () => {
    for (const status of [
      "paid",
      "partially_paid",
      "generated",
      "draft",
      "converted",
      "issued",
      "__missing__",
    ]) {
      expect(
        canUnlinkBillingNoteInvoices({
          ...base,
          linkedInvoiceStatuses: ["in_billing", status],
        }),
      ).toBe(false);
    }
  });

  it("rejects when an active receipt exists or docType is wrong", () => {
    expect(canUnlinkBillingNoteInvoices({ ...base, hasActiveReceipt: true })).toBe(false);
    expect(canUnlinkBillingNoteInvoices({ ...base, docType: "invoice" })).toBe(false);
  });
});

describe("hasActiveBillingLinks", () => {
  it("ignores released rows and treats null/undefined released_at as active", () => {
    expect(
      hasActiveBillingLinks([{ released_at: "2026-12-18T00:00:00Z" }, { released_at: null }]),
    ).toBe(true);
    expect(hasActiveBillingLinks([{ released_at: "2026-12-18T00:00:00Z" }])).toBe(false);
    expect(hasActiveBillingLinks([{}])).toBe(true);
    expect(hasActiveBillingLinks(null)).toBe(false);
  });
});

describe("getUnlinkErrorMessage", () => {
  it("extracts PostgREST-like messages, Error messages and falls back safely", () => {
    expect(getUnlinkErrorMessage({ message: "  boom  " }, "fallback")).toBe("boom");
    expect(getUnlinkErrorMessage(new Error("error boom"), "fallback")).toBe("error boom");
    expect(getUnlinkErrorMessage(null, "fallback")).toBe("fallback");
    expect(getUnlinkErrorMessage({ message: "   " }, "fallback")).toBe("fallback");
    expect(getUnlinkErrorMessage("nope", "fallback")).toBe("fallback");
  });
});
