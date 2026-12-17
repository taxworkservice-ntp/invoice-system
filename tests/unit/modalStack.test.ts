import { describe, expect, it } from "vitest";
import {
  isTopModal,
  modalStackDepth,
  pushModal,
  removeModal,
} from "../../src/lib/modalStack";

describe("modal Escape stack", () => {
  it("only treats the newest open modal as top-most", () => {
    const parent = Symbol("line-editor");
    const child = Symbol("price-history");
    pushModal(parent);
    expect(isTopModal(parent)).toBe(true);
    pushModal(child);
    expect(isTopModal(parent)).toBe(false);
    expect(isTopModal(child)).toBe(true);
    expect(modalStackDepth()).toBe(2);
    removeModal(child);
    expect(isTopModal(parent)).toBe(true);
    removeModal(parent);
    expect(modalStackDepth()).toBe(0);
  });

  it("handles out-of-order unmount without promoting a stale modal", () => {
    const parent = Symbol("line-editor");
    const child = Symbol("item-create");
    pushModal(parent);
    pushModal(child);
    removeModal(parent);
    expect(isTopModal(child)).toBe(true);
    expect(isTopModal(parent)).toBe(false);
    removeModal(parent);
    expect(isTopModal(child)).toBe(true);
    removeModal(child);
    expect(modalStackDepth()).toBe(0);
  });

  it("ignores duplicate pushes and removes an unknown token as a no-op", () => {
    const token = Symbol("modal");
    pushModal(token);
    pushModal(token);
    expect(modalStackDepth()).toBe(1);
    removeModal(Symbol("missing"));
    expect(isTopModal(token)).toBe(true);
    removeModal(token);
  });
});
