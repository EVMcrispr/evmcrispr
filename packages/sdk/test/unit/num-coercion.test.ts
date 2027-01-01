import { describe, expect, it } from "bun:test";
import { isNum } from "../../src/utils/args";
import { Num } from "../../src/utils/Num";

describe("Num decimal input", () => {
  it("counts digits without treating trailing space as another decimal place", () => {
    expect(Num(" 1.25 ").eq(Num(5n, 4n))).toBe(true);
    expect(Num.fromDecimalString("-.5").eq(Num(-1n, 2n))).toBe(true);
    expect(Num("0x10").toBigInt()).toBe(16n);
  });

  it("refuses empty input, a point with no digits, and nondecimal fractions", () => {
    for (const raw of ["", " ", ".", "0x1.2", "1. 2", "2..1"])
      expect(() => Num(raw)).toThrow();
    expect(() => Num.fromDecimalString("0x10")).toThrow();
  });
});

describe("Num to a JS number", () => {
  it("divides before huge operands can overflow or underflow", () => {
    const huge = 10n ** 400n;
    expect(Num(huge + 1n, huge).toNumber()).toBe(1);
    expect(Num(-huge - 1n, 2n * huge).toNumber()).toBe(-0.5);
    for (const x of [Number.MIN_VALUE, 1e-310, -1e-309, 1e-200])
      expect(Num(x).toNumber()).toBe(x);
  });

  it("rounds halfway values to the nearest even significand", () => {
    const scale = 1n << 53n;
    expect(Num(2n * scale + 3n, 2n).toNumber()).toBe(Number(scale + 2n));
    expect(Num(scale + 1n, scale).toNumber()).toBe(1);
    expect(Num(scale + 3n, scale).toNumber()).toBe(1 + 2 * Number.EPSILON);
    expect(Num(1n, 1n << 1075n).toNumber()).toBe(0);
    expect(Num(3n, 1n << 1075n).toNumber()).toBe(2 * Number.MIN_VALUE);
  });
});

/**
 * `Num` accepts a JS number.
 *
 * viem decodes any int of 48 bits or fewer as a JS number rather than a
 * bigint, so a `decimals()(uint8)` read arrives as one. `isNum` has always
 * accepted numbers while the factory refused them, and that disagreement made
 * every arithmetic expression over such a read throw.
 */
describe("Num from a JS number", () => {
  it("converts an integer exactly", () => {
    expect(Num(18).toBigInt()).toBe(18n);
    expect(Num(0).toBigInt()).toBe(0n);
    expect(Num(-7).toBigInt()).toBe(-7n);
  });

  it("converts a fraction through its shortest round-trip decimal", () => {
    // 1/10 exactly, not a binary approximation of it.
    expect(Num(0.1).eq(Num(1n, 10n))).toBe(true);
    expect(Num(1.5).eq(Num(3n, 2n))).toBe(true);
  });

  it("expands exponent notation, which BigInt cannot parse", () => {
    expect(Num(1e-7).eq(Num(1n, 10_000_000n))).toBe(true);
    expect(Num(1.5e-7).eq(Num(15n, 100_000_000n))).toBe(true);
  });

  it("agrees with a bigint and a decimal string for the same value", () => {
    expect(Num(18).eq(Num(18n))).toBe(true);
    expect(Num(0.25).eq(Num("0.25"))).toBe(true);
  });

  it("refuses a number that has already lost digits", () => {
    // 2^53 + 1 is not representable, so converting would invent precision.
    expect(() => Num(1e21)).toThrow(/past the range/);
    expect(() => Num(Number.MAX_SAFE_INTEGER + 2)).toThrow(/past the range/);
  });

  it("refuses non-finite numbers", () => {
    expect(() => Num(Number.NaN)).toThrow(/Cannot coerce/);
    expect(() => Num(Number.POSITIVE_INFINITY)).toThrow(/Cannot coerce/);
  });

  it("does not advertise a JS number the factory would refuse", () => {
    for (const n of [NaN, Infinity, -Infinity, 2 ** 53, -(2 ** 53)])
      expect(isNum(n)).toBe(false);
    for (const n of [0, -0.5, 1e-310, Number.MAX_SAFE_INTEGER])
      expect(isNum(n)).toBe(true);
  });
});
