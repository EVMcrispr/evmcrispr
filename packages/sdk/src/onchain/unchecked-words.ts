/**
 * The raw read behind a type-checked narrow read (see `narrow-words.ts`),
 * keyed by the checked param itself, so a param a caller transformed can
 * never pick up a raw read for something else. No runtime imports: the
 * core encoders and the call constructor consult it, and `narrow-words`
 * builds on both.
 */
import type { InputParam } from "./erc8211";

const ADDRESS_MAX = (1n << 160n) - 1n;

/** The valid words of a one-word ABI type: undefined when every word is
 *  valid (the 256-bit types), `max` when they are exactly 0..max, and an
 *  empty object for the other narrow types (intN, bytesN). */
export function wordRange(type: string): { max?: bigint } | undefined {
  if (type === "address") return { max: ADDRESS_MAX };
  if (type === "bool") return { max: 1n };
  const int = /^(u?)int(\d+)$/.exec(type);
  if (int) {
    const bits = Number(int[2]);
    if (bits % 8 !== 0 || bits < 8 || bits >= 256) return undefined;
    return int[1] ? { max: (1n << BigInt(bits)) - 1n } : {};
  }
  const fixed = /^bytes(\d+)$/.exec(type);
  if (fixed) {
    const size = Number(fixed[1]);
    return size >= 1 && size < 32 ? {} : undefined;
  }
  return undefined;
}

/**
 * What stands behind a checked read. `raw` is for who looks at its first word
 * only (a constraint, a call target): the contract may have answered with more
 * words. `word` is that first word alone, for who puts it into calldata, where
 * the others would take the place of the arguments that follow.
 */
interface Unchecked {
  raw: InputParam;
  word: InputParam;
  max: bigint;
}

const unchecked = new WeakMap<InputParam, Unchecked>();

/** Record `raw` as the unchecked read behind the checked `param`, whose
 *  type's valid words are exactly 0..`max`. `word` is `raw` cut to one word,
 *  when `raw` may hold more. */
export function recordUnchecked(
  param: InputParam,
  raw: InputParam,
  max: bigint,
  word: InputParam = raw,
): void {
  unchecked.set(param, { raw, word, max });
}

/** The raw read behind a checked one, and the largest valid word, when an
 *  interval constraint may judge it directly. */
export function uncheckedWord(param: InputParam): Unchecked | undefined {
  return unchecked.get(param);
}

const uncut = new WeakMap<InputParam, InputParam>();

/** Record `raw`, which may answer with more words, as the read behind
 *  `param`, which is its first word. Every word is valid for its type. */
export function recordUncut(param: InputParam, raw: InputParam): void {
  uncut.set(param, raw);
}

/** The read to use where only its first word is looked at, or where nothing
 *  follows it: as the contract answered, without the hop that cuts it. */
export function firstWordOf(param: InputParam): InputParam {
  return uncut.get(param) ?? param;
}

/**
 * The read to hand the core as a call target. The core's `read`, `get`
 * and `chain` refuse a target word with dirty upper bytes themselves
 * (`InvalidAddressWord`), so a checked address read goes in raw: the
 * check would only repeat theirs.
 */
export function targetRead(param: InputParam): InputParam {
  const word = unchecked.get(param);
  return word?.max === ADDRESS_MAX ? word.raw : firstWordOf(param);
}

/**
 * The read to pass as an argument of ABI type `type`. A checked read of a
 * type with the same valid words goes in unchecked, cut to its one word: a callee that decodes the
 * argument refuses a word out of range or cleans it to a valid value, and
 * `get` encodes it through the core's codec, which refuses it, so neither
 * can see a value the source's type could not hold. A wider destination
 * (a `uint8` passed as `uint256`) keeps the check.
 */
export function argumentRead(param: InputParam, type: string): InputParam {
  const word = unchecked.get(param);
  return word !== undefined && wordRange(type)?.max === word.max
    ? word.word
    : param;
}
