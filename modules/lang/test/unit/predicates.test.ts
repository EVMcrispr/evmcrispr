import { describe, expect, it } from "bun:test";
import { quantify } from "../../src/utils/predicates";

for (const mode of ["all", "any"] as const) {
  describe(`@${mode}`, () => {
    it("stops at the first decisive result", async () => {
      const calls: number[] = [];
      const result = await quantify(mode, [1, 2, 3], async (item) => {
        calls.push(item);
        return mode === "all" ? item < 2 : item === 2;
      });
      expect(result).toBe(mode === "any");
      expect(calls).toEqual([1, 2]);
    });
    it("uses the empty result without calling the predicate", async () => {
      expect(
        await quantify(mode, [], async () => {
          throw new Error("unexpected predicate");
        }),
      ).toBe(mode === "all");
    });
    it("checks predicate results before short circuiting", async () => {
      await expect(quantify(mode, [1], async () => "true")).rejects.toThrow(
        `@${mode}: what the predicate returns`,
      );
    });
  });
}
