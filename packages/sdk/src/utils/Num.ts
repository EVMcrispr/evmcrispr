import { formatUnits } from "viem";
import { isTagged } from "./value";

function gcd(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b > 0n) {
    [a, b] = [b, a % b];
  }
  return a;
}

/** Round the positive ratio once, even when either operand alone would
 * overflow a double. Normal doubles have 53 significant bits, and the
 * smallest step (also used for subnormals) is 2^-1074. */
function ratioToNumber(n: bigint, d: bigint): number {
  let exponent = n.toString(2).length - d.toString(2).length;
  if (exponent > 1024) return Infinity;
  if (exponent < -1075) return 0;
  const belowPower =
    exponent >= 0 ? n < d << BigInt(exponent) : n << BigInt(-exponent) < d;
  if (belowPower) exponent--;
  if (exponent > 1023) return Infinity;

  const step = Math.max(exponent - 52, -1074);
  if (step >= 0) d <<= BigInt(step);
  else n <<= BigInt(-step);
  const q = n / d;
  const twiceRemainder = (n % d) * 2n;
  const roundUp = twiceRemainder > d || (twiceRemainder === d && q % 2n !== 0n);
  return Number(roundUp ? q + 1n : q) * 2 ** step;
}

class _Num {
  readonly num: bigint;
  readonly den: bigint;

  /** Integer units per one, independent of the reduced fraction. */
  readonly unit: bigint;

  // Checked arithmetic distinguishes a positive int from a uint. This
  // belongs to the encoding, independent of equality and the fraction.
  #signed: boolean;
  get signed(): boolean {
    return this.#signed;
  }

  constructor(num: bigint, den: bigint = 1n, unit = 1n, signed = false) {
    if (typeof unit !== "bigint" || unit <= 0n)
      throw new Error("A scale must be a positive bigint");
    this.unit = unit;
    if (den === 0n) {
      throw new Error("Division by zero");
    }
    if (den < 0n) {
      num = -num;
      den = -den;
    }
    const g = gcd(num < 0n ? -num : num, den);
    this.num = num / g;
    this.den = den / g;
    this.#signed = signed || this.num < 0n;
  }

  /** Keep the SDK's in-place marker for callers that already hold the number. */
  static markSignedInteger<T extends Num>(value: T): T {
    value.#signed = true;
    return value;
  }

  withSigned(signed: boolean): Num {
    return this.signed === signed || this.num < 0n
      ? this
      : new _Num(this.num, this.den, this.unit, signed);
  }

  /** Set the encoding of this value. Ordinary arithmetic uses the exact
   * fraction and leaves the choice of result unit to the caller. */
  scale(unit: bigint): Num {
    return unit === this.unit
      ? this
      : new _Num(this.num, this.den, unit, this.signed);
  }

  /** Encode exactly. A caller that wants rounding must choose it explicitly. */
  toScaledBigInt(): bigint {
    if (this.unit % this.den !== 0n)
      throw new Error("Value cannot be represented exactly at this scale");
    return this.num * (this.unit / this.den);
  }

  add(other: Num): Num {
    return new _Num(
      this.num * other.den + other.num * this.den,
      this.den * other.den,
    );
  }

  sub(other: Num): Num {
    return new _Num(
      this.num * other.den - other.num * this.den,
      this.den * other.den,
    );
  }

  mul(other: Num): Num {
    return new _Num(this.num * other.num, this.den * other.den);
  }

  div(other: Num): Num {
    if (other.num === 0n) {
      throw new Error("Division by zero");
    }
    return new _Num(this.num * other.den, this.den * other.num);
  }

  pow(exp: Num): Num {
    if (exp.den !== 1n) {
      throw new Error("Exponent must be an integer");
    }

    const n = exp.num;

    if (n < 0n) {
      const posExp = -n;
      return new _Num(this.den ** posExp, this.num ** posExp);
    }

    return new _Num(this.num ** n, this.den ** n);
  }

  compare(other: Num): -1 | 0 | 1 {
    const lhs = this.num * other.den;
    const rhs = other.num * this.den;
    if (lhs < rhs) return -1;
    if (lhs > rhs) return 1;
    return 0;
  }

  eq(other: Num): boolean {
    return this.num === other.num && this.den === other.den;
  }

  gt(other: Num): boolean {
    return this.num * other.den > other.num * this.den;
  }

  gte(other: Num): boolean {
    return this.num * other.den >= other.num * this.den;
  }

  lt(other: Num): boolean {
    return this.num * other.den < other.num * this.den;
  }

  lte(other: Num): boolean {
    return this.num * other.den <= other.num * this.den;
  }

  isInteger(): boolean {
    return this.den === 1n;
  }

  /** The whole number a contract gets: decimals are cut, as Solidity divides.
   *  One written with decimals (`2.5`) never gets here: the analysis refuses
   *  it, since it is most likely an amount without its unit. */
  toBigInt(): bigint {
    return this.truncBigInt();
  }

  /** Truncation TOWARD ZERO (bigint division), not a floor: -1.9 gives -1. */
  truncBigInt(): bigint {
    return this.num / this.den;
  }

  /** The greatest integer <= this value (den is always positive after
   *  normalization, so only a negative numerator rounds away from zero). */
  floorBigInt(): bigint {
    const q = this.num / this.den;
    return this.num < 0n && q * this.den !== this.num ? q - 1n : q;
  }

  /** The least integer >= this value. */
  ceilBigInt(): bigint {
    const q = this.num / this.den;
    return this.num > 0n && q * this.den !== this.num ? q + 1n : q;
  }

  toNumber(): number {
    const n = Number(this.num);
    if (this.den === 1n) return n;
    const d = Number(this.den);
    if (Number.isSafeInteger(n) && Number.isSafeInteger(d)) return n / d;
    return this.num < 0n
      ? -ratioToNumber(-this.num, this.den)
      : ratioToNumber(this.num, this.den);
  }

  toString(): string {
    return formatUnits((this.num * BigInt(10 ** 18)) / this.den, 18);
  }

  toFractionString(): string {
    return `${this.num}/${this.den}`;
  }
}

interface Num extends _Num {}

interface NumFactory {
  (num: bigint, den?: bigint): Num;
  (v: Num | bigint | string): Num;
  (v: unknown): Num;
  fromBigInt(n: bigint): Num;
  /** Decode an integer word and retain its unit for re-encoding. */
  fromScaled(word: bigint, unit: bigint, signed?: boolean): Num;
  fromDecimalString(s: string): Num;
  prototype: _Num;
}

function _parseDecimalString(s: string): Num {
  s = s.trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(s))
    throw new Error(`Invalid decimal number: ${s}`);
  const dotIndex = s.indexOf(".");
  if (dotIndex === -1) {
    return new _Num(BigInt(s), 1n);
  }
  const decimals = s.length - dotIndex - 1;
  const withoutDot = s.slice(0, dotIndex) + s.slice(dotIndex + 1);
  return new _Num(BigInt(withoutDot), 10n ** BigInt(decimals));
}

/**
 * Plain decimal form of a finite number.
 *
 * `String(1e-7)` is `"1e-7"` and `String(1e21)` is `"1e+21"`, neither of which
 * BigInt can parse, so exponent notation is expanded by shifting the point.
 */
function _plainDecimal(v: number): string {
  const s = String(v);
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/i.exec(s);
  if (!m) return s;
  const [, sign, int, frac = "", expStr] = m;
  const digits = int + frac;
  const pointAt = int.length + Number(expStr);
  if (pointAt <= 0) return `${sign}0.${"0".repeat(-pointAt)}${digits}`;
  if (pointAt >= digits.length) {
    return `${sign}${digits}${"0".repeat(pointAt - digits.length)}`;
  }
  return `${sign}${digits.slice(0, pointAt)}.${digits.slice(pointAt)}`;
}

function _Num_factory(v: unknown, den?: bigint): Num {
  if (isTagged(v) && v.kind === "Text") v = v.value;
  if (v instanceof _Num && den === undefined) return v;
  if (typeof v === "bigint") return new _Num(v, den);
  if (den !== undefined)
    throw new Error("Num(num, den) takes bigints; pass a bigint numerator");
  if (typeof v === "string") {
    if (/^0[xob]/i.test(v.trim())) return new _Num(BigInt(v));
    return _parseDecimalString(v);
  }
  // A JS number converts through its shortest round-trip decimal, so the
  // result is exactly the value the double stands for: Num(0.1) is 1/10, not
  // a binary approximation of it. viem decodes any int of 48 bits or fewer as
  // a JS number, so refusing them made `isNum` and `Num` disagree and every
  // arithmetic expression over a `decimals()(uint8)` read throw.
  if (typeof v === "number") {
    if (!Number.isFinite(v)) {
      throw new Error(`Cannot coerce ${v} to Num`);
    }
    if (!Number.isSafeInteger(v) && Number.isInteger(v)) {
      // The double has already lost digits; converting would invent them.
      throw new Error(
        `${v} is past the range a JS number holds exactly — pass a bigint or a string`,
      );
    }
    return _parseDecimalString(_plainDecimal(v));
  }
  throw new Error(`Cannot coerce ${typeof v} to Num`);
}

_Num_factory.fromBigInt = (n: bigint): Num => new _Num(n, 1n);
_Num_factory.fromScaled = (word: bigint, unit: bigint, signed = false): Num =>
  new _Num(word, unit, unit, signed);
_Num_factory.fromDecimalString = _parseDecimalString;
_Num_factory.prototype = _Num.prototype;

Object.defineProperty(_Num_factory, Symbol.hasInstance, {
  value: (v: unknown) => v instanceof _Num,
});

const Num: NumFactory = _Num_factory as NumFactory;

export const markSignedInteger = _Num.markSignedInteger;
export { Num };
