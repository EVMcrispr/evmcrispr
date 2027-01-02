import { ErrorException } from "../errors";
import type {
  ArrayExpressionNode,
  DestructurePatternNode,
  Node,
} from "../types";
import { NodeType } from "../types";

/** What an assertion checks: one comparison, or the tokens of a boolean
 *  expression, where only the operators are barewords that read like one. */
export type AssertionForm =
  | { left: Node; operator: string; right: Node }
  | { tokens: Node[] };

const COMPARISONS = new Set(["==", "!=", ">", "<", ">=", "<="]);
const JOINS = new Set(["and", "or", "xor"]);
const ARITHMETIC = new Set(["+", "-", "*", "/", "//", "%", "^"]);

/** A word as it is written, with quotes or without. */
export const wordOf = (node: Node | undefined): string | undefined =>
  node?.type === NodeType.Bareword || node?.type === NodeType.StringLiteral
    ? String(node.value)
    : undefined;

const isOperator = (node: Node): boolean => {
  const word = wordOf(node);
  return word !== undefined && (COMPARISONS.has(word) || JOINS.has(word));
};

const as = (type: NodeType, node: Node): Node => ({ ...node, type }) as Node;

/** `$a>1`, which reads as the name of a variable. */
const isTight = (node: Node): boolean =>
  node.type === NodeType.VariableIdentifier &&
  /[=<>]/.test(String((node as { value?: unknown }).value));

/** Why the brackets hold no condition. */
function problem(items: readonly Node[]): string {
  if (!items.length)
    return "the brackets are empty: write a condition in them, as in `assert [$a == $b]`";
  if (items.some((item) => wordOf(item) === "~="))
    return "~= is now a helper: write `assert @near!($a $b 5)`, with the delta last";
  const tight = items.find(isTight);
  if (tight)
    return `${(tight as { value?: unknown }).value} reads as one name: put a space on both sides of the operator, as in \`assert [$a > $b]\``;
  const arithmetic = items
    .map(wordOf)
    .find((word) => word !== undefined && ARITHMETIC.has(word));
  if (arithmetic)
    return `"${arithmetic}" is arithmetic: write it in @num(...) or @calc!(...), as in \`assert [@num($a + 1) == $b]\``;
  return "the brackets of an assert hold a condition, as in `assert [$a == $b]`, with a space on both sides of each operator";
}

/** Whether a word compares the values beside it, without brackets. There `~=`,
 *  with `--delta`, is what `@near!` is now. */
export const isComparison = (word: unknown): word is string =>
  typeof word === "string" && (COMPARISONS.has(word) || word === "~=");

/** What the brackets of `assert [ ... ]` hold, and undefined when its first
 *  argument is a value: a call, a helper, or the side of a comparison written
 *  without brackets, which `second`, the word after it, tells. */
export function assertionBrackets(
  first: Node | undefined,
  second?: unknown,
): Node[] | undefined {
  if (isComparison(second)) return undefined;
  if (first?.type === NodeType.ArrayExpression)
    return (first as ArrayExpressionNode).elements;
  // Only variables in brackets read as names to assign.
  if (first?.type === NodeType.DestructurePattern)
    return (first as DestructurePatternNode).slots.map(
      (slot) =>
        ({
          type: NodeType.VariableIdentifier,
          value: typeof slot === "string" ? slot : "_",
          loc: first.loc,
        }) as Node,
    );
  return undefined;
}

/**
 * Reads the condition in the brackets of `assert [$a == $b]`. The place of a
 * word says what it is, not its quotes: values and operators take turns, so
 * in `[== == "=="]` only the second is an operator. `not` is the operator
 * wherever what follows it reads as a condition. A list in the brackets is a
 * list, whatever it holds.
 */
export function assertionForm(items: readonly Node[]): AssertionForm {
  const n = items.length;
  // From the end: whether the rest reads, starting with a value or after one.
  const fromValue: boolean[] = Array(n + 1).fill(false);
  const afterValue: boolean[] = Array(n + 1).fill(false);
  afterValue[n] = true;
  for (let i = n - 1; i >= 0; i--) {
    afterValue[i] = isOperator(items[i]) && fromValue[i + 1];
    fromValue[i] =
      afterValue[i + 1] || (wordOf(items[i]) === "not" && fromValue[i + 1]);
  }
  if (!fromValue[0] || items.some(isTight))
    throw new ErrorException(problem(items));

  const tokens: Node[] = [];
  let value = true;
  for (const [i, item] of items.entries()) {
    const operator: boolean =
      !value || (wordOf(item) === "not" && fromValue[i + 1]);
    tokens.push(
      operator
        ? as(NodeType.Bareword, item)
        : item.type === NodeType.Bareword && isReserved(item)
          ? as(NodeType.StringLiteral, item)
          : item,
    );
    value = operator;
  }
  const [left, middle, right] = tokens;
  const word = wordOf(middle);
  if (n === 3 && word !== undefined && COMPARISONS.has(word))
    return { left, operator: word, right };
  return { tokens };
}

/** A word that would be read as an operator. */
const isReserved = (node: Node): boolean =>
  isOperator(node) || wordOf(node) === "not";
