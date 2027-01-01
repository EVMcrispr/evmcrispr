import { describe, expect, it } from "bun:test";
import {
  arithCombine,
  cmpCombine,
  constBigInt,
  scaleOf,
} from "../../src/onchain/compile";
import { rawParam, toWord } from "../../src/onchain/erc8211";
import type { CompileCtx, Operand } from "../../src/onchain/types";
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
const live = (scale?: number): Operand => ({
  kind: "call",
  param: rawParam(toWord(1n)),
  cat: "Uint",
  ...(scale === undefined ? {} : { scale }),
});

const constant = (v: string, scale?: number): Operand => ({
  kind: "const",
  cat: "Uint",
  value: Num(v).scale(10n ** BigInt(scale ?? 0)),
});

describe("operand scale", () => {
  it("uses the same signedness for folded and live arithmetic", () => {
    const signed: Operand = {
      kind: "const",
      cat: "Int",
      value: Num(1).scale(10n),
    };
    for (const op of ["Add", "AbsDiff"] as const) {
      const folded = arithCombine(ctx, op, signed, constant("2"));
      const result = arithCombine(ctx, op, signed, live(1));
      expect(folded.cat).toBe(result.cat);
      expect(
        folded.kind === "const" &&
          folded.value instanceof Num &&
          folded.value.signed,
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
    expect(out.kind).toBe("call");
    expect(out.cat).toBe("Bool");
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
    expect(out.kind).toBe("call");
    expect(scaleOf(out)).toBe(18);
  });

  it("folds a scaled exponentiation of constants exactly", () => {
    // 1.5^2 = 2.25 in wad, not the integer cube of 1.5e18.
    const out = arithCombine(ctx, "Exp", constant("1.5", 18), constant("2"));
    expect(out.kind).toBe("const");
    expect(String((out as { value: Num }).value)).toBe("2.25");
    expect(out.kind === "const" && constBigInt(out)).toBe(2250000000000000000n);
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
    expect(out).toEqual({
      kind: "const",
      cat: "Uint",
      value: Num("1.05").scale(10n ** 27n),
    });
    expect(out.kind === "const" && constBigInt(out)).toBe(105n * 10n ** 25n);
  });

  it("folds two scaled constants without losing the scale", () => {
    const out = arithCombine(ctx, "Add", constant("2", 18), constant("3", 18));
    expect(out.kind).toBe("const");
    expect(scaleOf(out)).toBe(18);
  });
});
