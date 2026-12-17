import { describe, expect, it } from "vitest";
import { isNavItemActive } from "../../src/lib/navActive";

describe("isNavItemActive", () => {
  it("maps deal routes to the sales home item", () => {
    expect(isNavItemActive("/home", "/home")).toBe(true);
    expect(isNavItemActive("/deals", "/home")).toBe(true);
    expect(isNavItemActive("/deals/new", "/home")).toBe(true);
    expect(isNavItemActive("/deals/abc-123", "/home")).toBe(true);
    expect(isNavItemActive("/deals/new", "/documents")).toBe(false);
    expect(isNavItemActive("/deals/new", "/customers")).toBe(false);
  });

  it("keeps document routes under เอกสาร", () => {
    expect(isNavItemActive("/documents", "/documents")).toBe(true);
    expect(isNavItemActive("/documents/abc-123", "/documents")).toBe(true);
    expect(isNavItemActive("/documents/new", "/documents")).toBe(true);
    expect(isNavItemActive("/documents/new", "/home")).toBe(false);
  });

  it("matches item paths on a path boundary only", () => {
    expect(isNavItemActive("/homes", "/home")).toBe(false);
    expect(isNavItemActive("/deals-archive", "/home")).toBe(false);
    expect(isNavItemActive("/documents-archive", "/documents")).toBe(false);
    expect(isNavItemActive("/settings/stock", "/settings")).toBe(true);
    expect(isNavItemActive("/payroll/employees", "/payroll/employees")).toBe(true);
    expect(isNavItemActive("/payroll/employees", "/home")).toBe(false);
  });
});
