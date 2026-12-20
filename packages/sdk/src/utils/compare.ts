import { isAddress } from "viem";
import { ErrorException } from "../errors";
import {
  type Category,
  CMP_SYMBOL,
  type CmpOpName,
  checkCmp,
} from "../onchain/composition";
import { isHexString } from "./args";
import { Num } from "./Num";

/**
 * Value comparison, with the types of the on-chain expressions: the two sides
 * of `==` are of one kind, so an expression means the same with and without
 * `!`. The kinds and what compares with what are those of the composition
 * table.
 *
 * A number arrives in two shapes. A `::` call's return is normalized to `Num`
 * only when it is a TOP-LEVEL scalar, so a `uint256[]` is `bigint[]` while a
 * literal or an arithmetic result is a `Num`: compare through here instead of
 * on `instanceof Num`.
 */

/** A number as a `Num`, or null when it is not one. Text is not a number,
 *  whatever it reads as: `@num("2")` converts it. */
export function asNum(value: unknown): Num | null {
  if (value instanceof Num) return value;
  if (typeof value === "bigint") return Num.fromBigInt(value);
  if (typeof value === "number") {
    // Num handles the conversion (and refuses a number past exact range);
    // asNum's contract is to answer null rather than throw.
    try {
      return Num(value);
    } catch {
      return null;
    }
  }
  return null;
}

/** The kind of a value known when the script is built, or null for one that
 *  is none of them (an array, a record). */
export function categoryOf(value: unknown): Category | null {
  if (typeof value === "boolean") return "Bool";
  const num = asNum(value);
  if (num) return num.lt(Num(0n)) ? "Int" : "Uint";
  if (typeof value !== "string") return null;
  if (isAddress(value, { strict: false })) return "Address";
  if (isHexString(value)) return value.length === 66 ? "Bytes32" : "Bytes";
  return "String";
}

const refuse = (why: string): never => {
  throw new ErrorException(why);
};

/** What to write instead, when one side is text that has to be converted. */
function hint(l: Category, r: Category): string {
  const other = l === "String" ? r : r === "String" ? l : undefined;
  if (other === "Bool") return ": convert the text with `@bool(...)`";
  if (other === "Uint" || other === "Int")
    return ": convert the text with `@num(...)`";
  return "";
}

// A short hex literal is a number beside a word, as in Solidity.
const asWord = (l: Category, r: Category): [Category, Category] => {
  if (l === "Bytes" && r === "Bytes") return [l, r];
  const word = (cat: Category) => (cat === "Bytes" ? "Uint" : cat);
  return [word(l), word(r)];
};

/** Why two kinds cannot be compared with an operator as a script writes it,
 *  or undefined when they can. */
export function comparisonIssue(
  symbol: string,
  l: Category,
  r: Category,
): string | undefined {
  const check = checkCmp(CMP_SYMBOL[symbol], ...asWord(l, r));
  return check.ok ? undefined : check.reason + hint(l, r);
}

/** `left <op> right`. Two values that cannot be compared are refused. */
export function compareValues(
  op: CmpOpName,
  left: unknown,
  right: unknown,
): boolean {
  const l = categoryOf(left);
  const r = categoryOf(right);
  if (!l || !r)
    return refuse("an array has no comparison: compare its elements");
  const both = l === "Bytes" && r === "Bytes";
  const check = checkCmp(op, ...asWord(l, r));
  if (!check.ok) return refuse(check.reason + hint(l, r));
  if (l === "Bool" || l === "String") return (left === right) === (op === "Eq");
  if (both)
    return (
      (String(left).toLowerCase() === String(right).toLowerCase()) ===
      (op === "Eq")
    );
  const number = (value: unknown): Num => {
    if (value === "0x") return refuse("cannot compare empty bytes with a word");
    return asNum(value) ?? Num.fromBigInt(BigInt(value as string));
  };
  const a = number(left);
  const b = number(right);
  switch (op) {
    case "Eq":
      return a.eq(b);
    case "Ne":
      return !a.eq(b);
    case "Gt":
      return a.gt(b);
    case "Ge":
      return a.gte(b);
    case "Lt":
      return a.lt(b);
    case "Le":
      return a.lte(b);
  }
}

/** `left <symbol> right`, for an operator as a script writes it. */
export const compareSymbol = (
  symbol: string,
  left: unknown,
  right: unknown,
): boolean => compareValues(CMP_SYMBOL[symbol], left, right);

/** `==`, and for arrays `==` of every element. */
export function valueEq(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((v, i) => valueEq(v, b[i]));
  return compareValues("Eq", a, b);
}

/** The value of a condition. Only a boolean is one: `what` says whose. */
export function asCondition(value: unknown, what: string): boolean {
  if (typeof value === "boolean") return value;
  throw new ErrorException(
    `${what} must be a boolean, got ${typeof value === "string" ? `the text "${value}"` : value}: compare it, as in \`$x > 0\``,
  );
}

/**
 * Natural order: numerically when both sides are numeric, otherwise by string
 * form. Used as the default comparator, so it must be total across mixed
 * arrays — a numeric and a non-numeric value still have to order somehow.
 */
export function naturalCompare(a: unknown, b: unknown): number {
  const [x, y] = [asNum(a), asNum(b)];
  if (x && y) return x.eq(y) ? 0 : x.lt(y) ? -1 : 1;
  const [s, t] = [textOf(a), textOf(b)];
  return s === t ? 0 : s < t ? -1 : 1;
}

/** Hex is one value however its letters are written. */
const textOf = (value: unknown): string =>
  isHexString(value) ? String(value).toLowerCase() : String(value);

/**
 * A stable identity key for set membership: the same for two values of one
 * kind that are `==`, different for any others.
 *
 * Numbers key on their exact fraction rather than `String(item)`, because
 * `Num.toString()` renders through an 18-decimal truncation while
 * `bigint.toString()` does not — so the same value reached by two routes
 * would otherwise get two different keys.
 */
export function valueKey(value: unknown): string {
  const n = asNum(value);
  if (n) return `n:${n.toFractionString()}`;
  return `${typeof value === "boolean" ? "b" : "s"}:${textOf(value)}`;
}
