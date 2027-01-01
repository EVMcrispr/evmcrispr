import { describe, expect, it } from "bun:test";
import {
  arithCombine,
  cmpCombine,
  compileExpr,
  constBigInt,
  operandNode,
  scaleOf,
} from "../../src/onchain/compile";
import { rawParam, toWord } from "../../src/onchain/erc8211";
import { kindOf, liveRead } from "../../src/onchain/live";
import { isRuntimeValue } from "../../src/onchain/smart-types";
import type { CompileCtx, Scalar } from "../../src/onchain/types";
import { type Node, NodeType } from "../../src/types";
import { Num } from "../../src/utils/Num";

const CORE = "0x00000000000000000000000000000000000a55e7" as const;
const OPERATIONS = "0x000000000000000000000000000000000097e7a7" as const;

// The scale rules are pure operand algebra: they never consult the module
// or the interpreters, so a ctx with just the two addresses is enough.
const ctx = {
  core: CORE,
  operators: OPERATIONS,
} as unknown as CompileCtx;

/** A live read carrying `scale` decimal places — what an Aave ray rate
 *  (27) or a Comet wad rate (18) compiles to. */
const live = (scale?: number): Scalar =>
  liveRead(rawParam(toWord(1n)), "uint256", {
    ...(scale === undefined ? {} : { scale }),
  });

const constant = (v: string, scale?: number): Scalar =>
  Num(v).scale(10n ** BigInt(scale ?? 0));

describe("operand scale", () => {
  it("binds a prefix sign before subtraction and groups subtraction on the left", async () => {
    const minus = { type: NodeType.Bareword, value: "-" } as Node;
    const result = await compileExpr(
      ctx,
      [
        minus,
        operandNode(Num(3)),
        minus,
        operandNode(Num(2)),
        minus,
        operandNode(Num(1)),
      ],
      "num",
    );
    if (isRuntimeValue(result)) throw Error("expected a folded expression");
    expect(constBigInt(result)).toBe(-6n);
  });

  it("requires a boolean result even for a single live operand", async () => {
    await expect(
      compileExpr(ctx, [operandNode(live())], "bool"),
    ).rejects.toThrow("must evaluate to a boolean");
  });

  it("checks folded division and both directions of absolute differences", () => {
    const [a, b] = [constant("2"), constant("5")];
    expect(() => arithCombine(ctx, "Div", a, constant("0"))).toThrow(
      "division by zero",
    );
    for (const [left, right] of [
      [a, b],
      [b, a],
    ]) {
      const result = arithCombine(ctx, "AbsDiff", left, right);
      if (isRuntimeValue(result)) throw new Error("expected a folded result");
      expect(constBigInt(result)).toBe(3n);
    }
  });

  it("uses the same signedness for folded and live arithmetic", () => {
    const signed: Scalar = Num(1).scale(10n).withSigned(true);
    for (const op of ["Add", "AbsDiff"] as const) {
      const folded = arithCombine(ctx, op, signed, constant("2"));
      const result = arithCombine(ctx, op, signed, live(1));
      expect(kindOf(folded)).toBe(kindOf(result));
      expect(
        !isRuntimeValue(folded) && folded instanceof Num && folded.signed,
      ).toBe(op === "Add");
    }
  });

  it("treats a missing scale as a plain integer", () => {
    expect(scaleOf(live())).toBe(0);
    expect(scaleOf(live(27))).toBe(27);
  });

  it("absorbs the alignment factor into a constant, exactly", () => {
    // The point of the whole mechanism: 0.05 against a ray read is the
    // WHOLE number 5e25, so nothing has to be rounded.
    const out = cmpCombine(ctx, "Gt", live(27), constant("0.05"));
    expect(isRuntimeValue(out)).toBe(true);
    expect(kindOf(out)).toBe("Bool");
  });

  it("keeps a fraction exact when the scale absorbs its denominator", () => {
    // 0.05 = 1/20, and 20 divides 10^27.
    const scaled = Num("0.05").scale(10n ** 27n);
    expect(scaled.isInteger()).toBe(false);
    expect(scaled.toScaledBigInt()).toBe(5n * 10n ** 25n);
  });

  it("adds scales when multiplying and subtracts them when dividing", () => {
    expect(scaleOf(arithCombine(ctx, "Mul", live(18), live(9)))).toBe(27);
    expect(scaleOf(arithCombine(ctx, "Div", live(27), live(9)))).toBe(18);
  });

  it("carries the common scale through the additive family", () => {
    for (const op of ["Add", "Sub", "Min", "Max"] as const) {
      expect(scaleOf(arithCombine(ctx, op, live(27), live(18)))).toBe(27);
    }
  });

  it("refuses a division that would leave a fraction", () => {
    // scale 9 / scale 27 is 10^-18: representable only as a fraction.
    expect(() => arithCombine(ctx, "Div", live(9), live(27))).toThrow(
      /leaves a fraction/,
    );
  });

  it("routes a scaled base through fixed-point exponentiation", () => {
    // Plain integer exp would multiply the scale in too and leave the
    // word after about four steps; rpow divides the unit back out.
    const out = arithCombine(ctx, "Exp", live(18), constant("3"));
    expect(isRuntimeValue(out)).toBe(true);
    expect(scaleOf(out)).toBe(18);
  });

  it("rejects a signed live base or exponent before encoding unsigned rpow", () => {
    const signed = (scale: number) =>
      liveRead(rawParam(toWord(1n)), "int256", { scale });
    expect(() => arithCombine(ctx, "Exp", signed(18), constant("2"))).toThrow(
      "needs unsigned operands",
    );
    expect(() => arithCombine(ctx, "Exp", live(18), signed(0))).toThrow(
      "needs unsigned operands",
    );
  });

  it("folds a scaled exponentiation of constants exactly", () => {
    // 1.5^2 = 2.25 in wad, not the integer cube of 1.5e18.
    const out = arithCombine(ctx, "Exp", constant("1.5", 18), constant("2"));
    expect(isRuntimeValue(out)).toBe(false);
    expect(String(out)).toBe("2.25");
    expect(!isRuntimeValue(out) && constBigInt(out)).toBe(2250000000000000000n);
    expect(scaleOf(out)).toBe(18);
  });

  it("keeps plain integer exponentiation for unscaled operands", () => {
    const out = arithCombine(ctx, "Exp", live(), constant("3"));
    expect(scaleOf(out)).toBe(0);
  });

  it("refuses an exponent that carries decimal places", () => {
    expect(() => arithCombine(ctx, "Exp", live(18), constant("2", 18))).toThrow(
      /counts repetitions/,
    );
  });

  it("leaves unscaled arithmetic alone", () => {
    const out = arithCombine(ctx, "Add", live(), live());
    expect(out).not.toHaveProperty("scale");
    expect(scaleOf(out)).toBe(0);
  });

  it("aligns known values at the larger unit and preserves the folded word", () => {
    const out = arithCombine(
      ctx,
      "Add",
      constant("0.05", 18),
      constant("1", 27),
    );
    expect(out).toEqual(Num("1.05").scale(10n ** 27n));
    expect(!isRuntimeValue(out) && constBigInt(out)).toBe(105n * 10n ** 25n);
  });

  it("folds two scaled constants without losing the scale", () => {
    const out = arithCombine(ctx, "Add", constant("2", 18), constant("3", 18));
    expect(isRuntimeValue(out)).toBe(false);
    expect(scaleOf(out)).toBe(18);
  });
});
