import { Num } from "@evmcrispr/sdk";
import type { ResolvedValue } from "@evmcrispr/sdk/onchain/compiler";
import type { Hex } from "viem";
import { getAddress, isAddress, isHex } from "viem";

// The decoder itself lives in the SDK now (an editor previews values with
// it); the harness keeps its normalization and comparison vocabulary.
export {
  abiTypeOfCategory,
  decodeResolved,
  decodeWord,
} from "@evmcrispr/sdk/onchain/compiler";

/**
 * A value reduced to a form both faces can be compared in: the SDK's
 * `ResolvedValue`, under the name the harness has always used.
 */
export type Norm = ResolvedValue;

/** Normalize an off-chain (`run`) result. */
export function normalizeRun(value: unknown): Norm {
  if (Array.isArray(value)) return { t: "list", v: value.map(normalizeRun) };
  if (typeof value === "boolean") return { t: "bool", v: value };
  if (value instanceof Num) return { t: "num", v: value };
  // A raw bigint reaches here because the interpreter converts only a
  // TOP-LEVEL bigint to Num, so a uint256[] from a `::` call arrives as
  // bigint[]. Accepting both is the harness declining to hide that: the
  // helpers that compare values themselves are where it actually bites.
  if (typeof value === "bigint") return { t: "num", v: Num.fromBigInt(value) };
  // And a JS number reaches here because viem decodes any int of 48 bits or
  // fewer as one: a `decimals()(uint8)` read is 18, not 18n. A helper that
  // passes a branch through untouched (@orElse) hands that straight back.
  if (typeof value === "number") return { t: "num", v: Num(value) };
  if (typeof value === "string") {
    if (isAddress(value)) return { t: "addr", v: getAddress(value) };
    if (isHex(value)) return { t: "hex", v: value.toLowerCase() as Hex };
    return { t: "str", v: value };
  }
  throw new Error(
    `cannot normalize a ${typeof value} run result: ${String(value)}`,
  );
}

/**
 * Structural equality.
 *
 * Deliberately strict: kinds must match, so an Address is not a bytes20 and a
 * bool is not 0/1. Every coercion allowed here would be a real divergence
 * that no test could ever see again.
 */
export function sameValue(a: Norm, b: Norm): boolean {
  if (a.t !== b.t) return false;
  if (a.t === "num") {
    // Num.eq compares exact rationals. toString() truncates at 18 decimals
    // and would call distinct values equal.
    return a.v.eq((b as typeof a).v);
  }
  if (a.t === "list") {
    const other = (b as typeof a).v;
    return (
      a.v.length === other.length &&
      a.v.every((x, i) => sameValue(x, other[i]!))
    );
  }
  return a.v === (b as { v: unknown }).v;
}

/** Render a Norm for a failure message. */
export function show(n: Norm): string {
  switch (n.t) {
    case "num":
      return n.v.isInteger()
        ? n.v.toBigInt().toString()
        : n.v.toFractionString();
    case "list":
      return `[${n.v.map(show).join(", ")}]`;
    case "str":
      return JSON.stringify(n.v);
    default:
      return String(n.v);
  }
}
