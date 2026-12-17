import { afterEach, describe, expect, it, vi } from "vitest";
import {
  focusDomId,
  focusLineInput,
  focusLineRow,
  hasDnLineExtraDetails,
  itemHasDnJobDetails,
  moveLine,
  removeLine,
} from "../../src/lib/lineDraft";

interface Row {
  id: string;
}

const rows = (...ids: string[]): Row[] => ids.map((id) => ({ id }));

describe("moveLine", () => {
  it("swaps a line with its neighbour", () => {
    expect(moveLine(rows("a", "b", "c"), "b", "up").map((r) => r.id)).toEqual(["b", "a", "c"]);
    expect(moveLine(rows("a", "b", "c"), "b", "down").map((r) => r.id)).toEqual(["a", "c", "b"]);
  });

  it("returns the SAME array at the edges, so React state setters bail out", () => {
    const list = rows("a", "b", "c");
    expect(moveLine(list, "a", "up")).toBe(list);
    expect(moveLine(list, "c", "down")).toBe(list);
    expect(moveLine(list, "missing", "up")).toBe(list);
  });

  it("does not mutate the input order", () => {
    const list = rows("a", "b");
    moveLine(list, "a", "down");
    expect(list.map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("moves section markers like any other line", () => {
    const list = [...rows("a"), { id: "m" }, ...rows("b")];
    expect(moveLine(list, "m", "up").map((r) => r.id)).toEqual(["m", "a", "b"]);
  });
});

describe("removeLine", () => {
  it("drops the line by id", () => {
    expect(removeLine(rows("a", "b", "c"), "b").map((r) => r.id)).toEqual(["a", "c"]);
  });

  it("is a no-op for an unknown id", () => {
    expect(removeLine(rows("a"), "zzz").map((r) => r.id)).toEqual(["a"]);
  });
});

describe("hasDnLineExtraDetails", () => {
  const emptyLine = { line_note: "", hide_amounts_on_print: false };
  const plainItem = {
    item_type: "product",
    has_job_details: false,
    carton_unit: null,
    qty_per_carton: null,
  };

  it("treats a catalog item with carton control as having details", () => {
    expect(
      hasDnLineExtraDetails({
        catalogItem: { ...plainItem, carton_unit: "ลัง", qty_per_carton: 12 },
        line: emptyLine,
      }),
    ).toBe(true);
    expect(
      hasDnLineExtraDetails({
        catalogItem: { ...plainItem, carton_unit: "ลัง", qty_per_carton: 0 },
        line: emptyLine,
      }),
    ).toBe(false);
  });

  it("treats a service job-details item as having details only when enabled", () => {
    const serviceItem = {
      ...plainItem,
      item_type: "service",
      has_job_details: true,
    };
    expect(
      hasDnLineExtraDetails({
        catalogItem: serviceItem,
        jobDetailsFeatureEnabled: true,
        line: emptyLine,
      }),
    ).toBe(true);
    expect(itemHasDnJobDetails(serviceItem, true)).toBe(true);
    expect(itemHasDnJobDetails(serviceItem, false)).toBe(false);
    expect(
      hasDnLineExtraDetails({
        catalogItem: serviceItem,
        jobDetailsFeatureEnabled: false,
        line: emptyLine,
      }),
    ).toBe(false);
    // A product flagged with job details is not the Form B service path.
    expect(
      hasDnLineExtraDetails({
        catalogItem: { ...plainItem, has_job_details: true },
        jobDetailsFeatureEnabled: true,
        line: emptyLine,
      }),
    ).toBe(false);
  });

  it("treats an existing note or the hide-amounts flag as details", () => {
    expect(
      hasDnLineExtraDetails({ catalogItem: plainItem, line: { line_note: "ส่งเช้า" } }),
    ).toBe(true);
    expect(
      hasDnLineExtraDetails({
        catalogItem: plainItem,
        line: { ...emptyLine, hide_amounts_on_print: true },
      }),
    ).toBe(true);
    expect(
      hasDnLineExtraDetails({ catalogItem: plainItem, line: { line_note: "   " } }),
    ).toBe(false);
  });

  it("treats explicit form-specific extra content as details", () => {
    expect(
      hasDnLineExtraDetails({
        catalogItem: plainItem,
        line: emptyLine,
        hasExtraDetails: true,
      }),
    ).toBe(true);
  });

  it("leaves a plain empty line collapsed by default", () => {
    expect(
      hasDnLineExtraDetails({
        catalogItem: plainItem,
        line: emptyLine,
        hasExtraDetails: false,
      }),
    ).toBe(false);
    expect(
      hasDnLineExtraDetails({ catalogItem: null, line: emptyLine }),
    ).toBe(false);
  });
});

describe("focusLineInput", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("scrolls the row into view and focuses its first input", () => {
    class FakeElement {}
    vi.stubGlobal("HTMLElement", FakeElement);
    const input = Object.assign(new FakeElement(), {
      scrollIntoView: vi.fn(),
      focus: vi.fn(),
    });
    const querySelector = vi.fn(() => input);
    vi.stubGlobal("document", { querySelector });
    vi.stubGlobal("window", { setTimeout: (fn: () => void) => fn() });

    focusLineInput("line-1");

    expect(querySelector).toHaveBeenCalledWith("#dn-line-line-1 input");
    expect(input.scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });
    expect(input.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("stays silent when the row is not painted yet", () => {
    class FakeElement {}
    vi.stubGlobal("HTMLElement", FakeElement);
    vi.stubGlobal("document", { querySelector: vi.fn(() => null) });
    vi.stubGlobal("window", { setTimeout: (fn: () => void) => fn() });

    expect(() => focusLineInput("line-2")).not.toThrow();
  });
});

describe("focusLineRow / focusDomId", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("scrolls a moved row into view and focuses it", () => {
    class FakeElement {}
    vi.stubGlobal("HTMLElement", FakeElement);
    const row = Object.assign(new FakeElement(), {
      scrollIntoView: vi.fn(),
      focus: vi.fn(),
    });
    const getElementById = vi.fn(() => row);
    vi.stubGlobal("document", { getElementById });
    vi.stubGlobal("window", { setTimeout: (fn: () => void) => fn() });

    focusLineRow("line-9");

    expect(getElementById).toHaveBeenCalledWith("dn-line-line-9");
    expect(row.scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "nearest" });
    expect(row.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("focuses a validation banner/anchor and makes it programmatically focusable", () => {
    const element = {
      setAttribute: vi.fn(),
      scrollIntoView: vi.fn(),
      focus: vi.fn(),
    };
    const getElementById = vi.fn(() => element);
    vi.stubGlobal("document", { getElementById });
    vi.stubGlobal("window", { setTimeout: (fn: () => void) => fn() });

    focusDomId("dn-step-error");

    expect(getElementById).toHaveBeenCalledWith("dn-step-error");
    expect(element.setAttribute).toHaveBeenCalledWith("tabindex", "-1");
    expect(element.scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });
    expect(element.focus).toHaveBeenCalledWith({ preventScroll: true });
  });
});
