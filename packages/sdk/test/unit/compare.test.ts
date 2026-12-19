import { describe, expect, it } from "bun:test";
import { naturalCompare, valueEq, valueKey } from "../../src/utils/compare";
import { Num } from "../../src/utils/Num";

describe("values told apart whatever shape they come in", () => {
  it("compares lists by every element, and by how many there are", () => {
    expect(valueEq([1n, "2"], [Num(1), 2])).toBe(true);
    expect(valueEq([1n, 2n], [1n, 3n])).toBe(false);
    expect(valueEq([1n], [1n, 2n])).toBe(false);
    expect(valueEq([1n, 2n], [1n])).toBe(false);
    expect(valueEq([], "")).toBe(false);
    expect(valueEq("0xAb", "0xab")).toBe(false);
  });

  it("takes no number for a text, nor the other way round", () => {
    expect(valueEq(1n, "one")).toBe(false);
    expect(valueKey(1n)).toBe(valueKey("1"));
    expect(valueKey("one")).not.toBe(valueKey("1"));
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
