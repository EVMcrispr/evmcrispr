import { describe, expect, it } from "bun:test";
import { naturalCompare, valueEq, valueKey } from "../../src/utils/compare";
import { Num } from "../../src/utils/Num";

describe("values told apart whatever shape they come in", () => {
  it("compares lists by every element, and by how many there are", () => {
    expect(valueEq([1n, 2n], [Num(1), 2])).toBe(true);
    expect(valueEq([1n, 2n], [1n, 3n])).toBe(false);
    expect(valueEq([1n], [1n, 2n])).toBe(false);
    expect(valueEq([1n, 2n], [1n])).toBe(false);
    expect(valueEq("0xAb", "0xab")).toBe(true);
    expect(() => valueEq([], "")).toThrow("compare its elements");
  });

  it("takes no number for a text, nor the other way round", () => {
    expect(() => valueEq(1n, "1")).toThrow("@num(...)");
    expect(valueKey(1n)).not.toBe(valueKey("1"));
  });

  it("takes no boolean for its text, nor for a number", () => {
    expect(valueEq(true, true)).toBe(true);
    expect(() => valueEq(true, "true")).toThrow("@bool(...)");
    expect(() => valueEq(true, 1n)).toThrow("cannot compare a boolean");
    expect(valueKey(true)).not.toBe(valueKey("true"));
  });

  it("orders numbers by value and the rest by their text", () => {
    expect([10n, 9n, Num(9.5)].sort(naturalCompare).map(String)).toEqual([
      "9",
      "9.5",
      "10",
    ]);
    expect(["b", "a"].sort(naturalCompare)).toEqual(["a", "b"]);
    expect(naturalCompare("a", "a")).toBe(0);
  });
});
