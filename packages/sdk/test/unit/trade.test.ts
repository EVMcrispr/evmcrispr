import { describe, expect, it } from "bun:test";
import { Num } from "../../src/utils/Num";
import {
  applySlippageDown,
  applySlippageUp,
  pctToBps,
} from "../../src/utils/trade";

describe("trade", () => {
  describe("pctToBps", () => {
    it("converts percentages to basis points", () => {
      expect(pctToBps(0.5)).toBe(50);
      expect(pctToBps(1)).toBe(100);
      expect(pctToBps(0)).toBe(0);
      expect(pctToBps(100)).toBe(10000);
      expect(pctToBps(0.005)).toBe(1); // rounds to nearest bp
    });

    it("rejects out-of-range values", () => {
      expect(() => pctToBps(-1)).toThrow("between 0 and 100");
      expect(() => pctToBps(101)).toThrow("between 0 and 100");
      expect(() => pctToBps(Number.NaN)).toThrow("between 0 and 100");
    });

    it("rounds once at the exact half-basis-point boundary", () => {
      expect(pctToBps(1.005)).toBe(101);
      expect(pctToBps(Num("0.0049999999999999999999"))).toBe(0);
      expect(pctToBps(Num(1n, 200n))).toBe(1);
      for (const n of [Num("100.00000000000000001"), Num(-1n, 10n ** 400n)])
        expect(() => pctToBps(n)).toThrow("between 0 and 100");
    });
  });

  describe("applySlippageDown", () => {
    it("lowers an amount by the tolerance, rounding down", () => {
      expect(applySlippageDown(10000n, 50)).toBe(9950n);
      expect(applySlippageDown(3n, 50)).toBe(2n); // 2.985 floors to 2
      expect(applySlippageDown(10000n, 0)).toBe(10000n);
      expect(applySlippageDown(10000n, 10000)).toBe(0n);
    });
  });

  describe("applySlippageUp", () => {
    it("raises an amount by the tolerance, rounding up", () => {
      expect(applySlippageUp(10000n, 50)).toBe(10050n);
      expect(applySlippageUp(3n, 50)).toBe(4n); // 3.015 ceils to 4
      expect(applySlippageUp(10000n, 0)).toBe(10000n);
    });
  });
});
