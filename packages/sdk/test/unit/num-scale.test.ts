import { describe, expect, it } from "bun:test";
import {
  checkedInteger,
  markSignedInteger,
} from "../../src/utils/checkedArithmetic";
import { valueKey } from "../../src/utils/compare";
import { coerceAbiValue } from "../../src/utils/encoders";
import { Num } from "../../src/utils/Num";
import { conformToAbi } from "../../src/utils/paramTypes";

const wad = 10n ** 18n;
const ray = 10n ** 27n;

describe("Num.scale", () => {
  it("changes the encoding without changing the value or the original", () => {
    const four = Num(4);
    const x = four.scale(wad);
    expect(four.unit).toBe(1n);
    expect(x.unit).toBe(wad);
    expect(x.toString()).toBe("4");
    expect(x.toBigInt()).toBe(4n);
    expect(x.toScaledBigInt()).toBe(4n * wad);
    expect(x.scale(ray).toScaledBigInt()).toBe(4n * ray);
    expect(x.unit).toBe(wad);
    expect(x.eq(four)).toBe(true);
    expect(valueKey(x)).toBe(valueKey(four));
  });

  it("preserves signedness through rescaling without affecting numeric equality", () => {
    expect(checkedInteger(Num.fromScaled(wad, wad).scale(1n))).toEqual({
      value: 1n,
      signed: false,
    });
    const n = markSignedInteger(Num(1));
    expect(checkedInteger(n.scale(wad).scale(1n))).toEqual({
      value: 1n,
      signed: true,
    });
    const word = conformToAbi("x", { type: "int256" }, n.scale(wad));
    expect(checkedInteger(word)).toEqual({ value: wad, signed: true });
    expect(n.eq(Num(1))).toBe(true);
    expect(valueKey(n)).toBe(valueKey(Num(1)));
  });

  it("keeps a reduced fraction and encodes its integer word exactly", () => {
    const x = Num("-0.05").scale(wad);
    expect(x.toFractionString()).toBe("-1/20");
    expect(x.toBigInt()).toBe(0n);
    expect(x.toScaledBigInt()).toBe(-wad / 20n);
    expect(coerceAbiValue({ type: "int256" }, x)).toBe(-wad / 20n);
    expect(coerceAbiValue({ type: "int256" }, Num("-0.05"))).toBe(0n);
    expect(Num.fromScaled(-wad / 20n, wad)).toEqual(x);
    expect(Num.fromScaled(0n, ray).unit).toBe(ray);
  });

  it("converts both whole and fractional values to the declared ABI integer", () => {
    for (const x of [Num(1), Num("1.5")]) {
      const scaled = x.scale(wad);
      expect(conformToAbi("x", { type: "uint256" }, scaled)).toEqual(
        Num(scaled.toScaledBigInt()),
      );
    }
  });

  it("refuses invalid units and inexact words", () => {
    for (const unit of [0n, -1n]) expect(() => Num(1).scale(unit)).toThrow();
    expect(() => Num(1n, 3n).scale(wad).toScaledBigInt()).toThrow(/exact/);
    expect(Num(1n, 3n).scale(3n).toScaledBigInt()).toBe(1n);
  });
});
