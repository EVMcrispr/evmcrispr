import { ErrorException } from "../errors";
import {
  type Category,
  CMP_SYMBOL,
  type CmpOpName,
  checkCmp,
  isNumericCat,
} from "../onchain/composition";
import { NodeType } from "../types/ast";
import { isHexString } from "./args";
import { Num } from "./Num";
import { StringValue } from "./stringValue";
import { isTagged, stringKind, tupleNames } from "./value";

/**
 * Value comparison, with the types of the on-chain expressions: the two sides
 * of `==` are of one kind, so an expression means the same with and without
 * `!`. The kinds and what compares with what are those of the composition
 * table.
 *
 * ABI decoding preserves signedness in Num. Modules and hosts can also
 * supply plain numbers and bigints, including inside composite values.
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
  if (num) return num.signed ? "Int" : "Uint";
  if (isTagged(value)) {
    if (value.kind === "Text") return "String";
    if (value.kind === "Bytes" && value.value.length === 66) return "Bytes32";
    return value.kind;
  }
  if (value instanceof StringValue) return value.kind;
  return typeof value === "string" ? stringKind(value) : null;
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

/** Only a literal directly beside a number can stand for an integer. */
const numericHex = (
  node: { type: string } | undefined,
  other: Category | null,
) =>
  node?.type === NodeType.BytesLiteral && other !== null && isNumericCat(other);

/** Why two kinds cannot be compared with an operator as a script writes it,
 *  or undefined when they can. */
export function comparisonIssue(
  symbol: string,
  l: Category,
  r: Category,
  leftNode?: { type: string },
  rightNode?: { type: string },
): string | undefined {
  if (numericHex(leftNode, r)) l = "Uint";
  else if (numericHex(rightNode, l)) r = "Uint";
  const check = checkCmp(CMP_SYMBOL[symbol], l, r);
  return check.ok ? undefined : check.reason + hint(l, r);
}

/** `left <op> right`. Two values that cannot be compared are refused. */
export function compareValues(
  op: CmpOpName,
  left: unknown,
  right: unknown,
): boolean {
  if (op === "Eq" || op === "Ne") return valueEq(left, right) === (op === "Eq");
  const l = categoryOf(left);
  const r = categoryOf(right);
  if (!l || !r)
    return refuse("lists and records have no ordering: compare their elements");
  const check = checkCmp(op, l, r);
  if (!check.ok) return refuse(check.reason + hint(l, r));
  const a = asNum(left)!;
  const b = asNum(right)!;
  switch (op) {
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

/** A bare hex literal can take its numeric meaning from the opposite
 * operand. Once stored or returned from a call, bytes stay bytes. */
export function compareSymbol(
  symbol: string,
  left: unknown,
  right: unknown,
  leftNode?: { type: string },
  rightNode?: { type: string },
): boolean {
  if (numericHex(leftNode, categoryOf(right))) left = BigInt(String(left));
  else if (numericHex(rightNode, categoryOf(left)))
    right = BigInt(String(right));
  return compareValues(CMP_SYMBOL[symbol], left, right);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

/** Walk one level in order. The caller handles nested lists, which may
 * themselves be live ABI reads. A known mismatch ends the walk. */
export function everyListPair<T>(
  left: T[],
  right: T[],
  equal: (a: T, b: T) => boolean,
): boolean {
  return (
    left.length === right.length && left.every((a, i) => equal(a, right[i]))
  );
}

/** Structural equality uses the same scalar rules at every depth. */
export function valueEq(a: unknown, b: unknown): boolean {
  return equal(a, b, false);
}

function byName(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const keys = tupleNames(value);
  return keys ? Object.fromEntries(keys.map((k, i) => [k, value[i]])) : value;
}

function equal(a: unknown, b: unknown, nested: boolean): boolean {
  a = byName(a);
  b = byName(b);
  if (Array.isArray(a) && Array.isArray(b))
    return everyListPair(a, b, (x, y) => equal(x, y, true));
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((k) => Object.hasOwn(b, k) && equal(a[k], b[k], true))
    );
  }
  const l = categoryOf(a);
  const r = categoryOf(b);
  if (!l || !r) {
    if (
      nested &&
      (Array.isArray(a) || Array.isArray(b) || isRecord(a) || isRecord(b))
    )
      return false;
    return refuse(
      "cannot compare a list or record with a scalar: compare its elements",
    );
  }
  const check = checkCmp("Eq", l, r);
  if (!check.ok) return refuse(check.reason + hint(l, r));
  if (l === "Int" || l === "Uint") return asNum(a)!.eq(asNum(b)!);
  if (l === "Bool") return a === b;
  return textOf(a) === textOf(b);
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
  if (x && y) return x.compare(y);
  const [s, t] = [textOf(a), textOf(b)];
  return s === t ? 0 : s < t ? -1 : 1;
}

/** Hex is one value however its letters are written. */
const textOf = (value: unknown): string =>
  isTagged(value) && value.kind === "Address"
    ? value.key
    : isHexString(value)
      ? String(value).toLowerCase()
      : String(value);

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
  return JSON.stringify(identity(value));
}

function identity(value: unknown): unknown {
  value = byName(value);
  if (Array.isArray(value)) return ["list", value.map(identity)];
  if (isRecord(value))
    return [
      "record",
      Object.keys(value)
        .sort()
        .map((k) => [k, identity(value[k])]),
    ];
  const n = asNum(value);
  if (n) return ["number", n.toFractionString()];
  const kind = categoryOf(value);
  return [kind === "Bytes32" ? "Bytes" : kind, textOf(value)];
}
