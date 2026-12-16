import { describe, expect, it } from "vitest";
import { isValidThaiId } from "../../src/lib/thaiId";

describe("isValidThaiId", () => {
  it("accepts checksum-valid 13-digit IDs", () => {
    expect(isValidThaiId("1100400439601")).toBe(true);
    expect(isValidThaiId("0107536000374")).toBe(true);
  });

  it("rejects blank, wrong length, non-digit, and wrong-check-digit values", () => {
    expect(isValidThaiId("")).toBe(false);
    expect(isValidThaiId(null)).toBe(false);
    expect(isValidThaiId(undefined)).toBe(false);
    expect(isValidThaiId("110040043960")).toBe(false);
    expect(isValidThaiId("11004004396012")).toBe(false);
    expect(isValidThaiId("1100400439602")).toBe(false);
    expect(isValidThaiId("0107536000375")).toBe(false);
    expect(isValidThaiId("abcdefghijklm")).toBe(false);
  });

  it("ignores separators when the remaining digits form a valid ID", () => {
    expect(isValidThaiId("1-1004-00439-60-1")).toBe(true);
  });
});
