import { type Data, Num, tupleNames } from "@evmcrispr/sdk";

export {
  abiTypeOfCategory,
  decodeResolved,
  decodeWord,
} from "@evmcrispr/sdk/onchain/compiler";

/** Parity is stricter than an EVML comparison. Different kinds must
 * report a mismatch even when a language conversion would be legal. */
export function sameValue(a: Data, b: Data): boolean {
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    const left = tupleNames(a);
    const right = tupleNames(b);
    if (!left || !right)
      return left === right && a.every((x, i) => sameValue(x, b[i]));
    return left.every((name, i) => {
      const j = right.indexOf(name);
      return j >= 0 && sameValue(a[i], b[j]);
    });
  }
  if (a instanceof Num) return b instanceof Num && a.eq(b);
  if (typeof a === "boolean") return a === b;
  if (
    typeof b === "boolean" ||
    b instanceof Num ||
    Array.isArray(b) ||
    a.kind !== b.kind
  )
    return false;
  return a.kind === "Text"
    ? a.value === b.value
    : a.value.toLowerCase() === b.value.toLowerCase();
}

/** Numeric diagnostics must retain the exact fraction. */
export function show(n: Data): string {
  if (Array.isArray(n)) return `[${n.map(show).join(", ")}]`;
  if (n instanceof Num)
    return n.isInteger() ? n.toBigInt().toString() : n.toFractionString();
  if (typeof n === "boolean") return String(n);
  return n.kind === "Text" ? JSON.stringify(n.value) : `${n.kind}(${n.value})`;
}
