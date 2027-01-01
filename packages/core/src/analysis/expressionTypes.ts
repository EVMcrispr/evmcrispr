import type { CallExpressionNode, Node } from "@evmcrispr/sdk";
import { NodeType } from "@evmcrispr/sdk";
import type { OperatorKind } from "@evmcrispr/sdk/host";
import { categoryOf, comparisonIssue } from "@evmcrispr/sdk/host";
import { literalString } from "../literals";

/**
 * The type rules of the expressions, before a script runs.
 *
 * What a node is worth is only partly known here, so it is described by the
 * kinds its value could have, and by `undefined` when nothing is known. An
 * expression is refused only when every value it could have is refused when it
 * runs: the rule itself is the evaluator's own.
 */
export type Kinds = readonly OperatorKind[] | undefined;

export interface TypeIssue {
  from: Node;
  to: Node;
  message: string;
}

const NUMBER: Kinds = ["Uint", "Int"];
/** Text and bytes: a value the evaluator tells apart by how it is written. */
const TEXT: Kinds = ["String", "Bytes", "Bytes32", "Address"];

/** What a helper that declares this return type gives. Numbers and booleans
 *  are enforced by the SDK; an address may also be the name of one. */
export function kindsOfReturn(type: unknown): Kinds {
  switch (type) {
    case "number":
      return NUMBER;
    case "bool":
      return ["Bool"];
    case "address":
      return ["Address", "String"];
    case "string":
    case "bytes":
    case "bytes32":
      return TEXT;
    default:
      return undefined;
  }
}

/** What a call returns, from the types written in it. */
export function kindsOfCall(call: CallExpressionNode): Kinds {
  if (call.returnDestructure) return undefined;
  const type = /^\(\s*([a-z]+\d*)\s*\)$/.exec(call.outputTypes ?? "")?.[1];
  if (!type) return undefined;
  if (/^u?int\d*$/.test(type)) return NUMBER;
  if (type === "bool") return ["Bool"];
  if (type === "address") return ["Address"];
  if (type === "string") return ["String"];
  if (type === "bytes32") return ["Bytes32"];
  return /^bytes\d*$/.test(type) ? ["Bytes"] : undefined;
}

export function kindsOfLiteral(node: Node): Kinds {
  switch (node.type) {
    case NodeType.NumberLiteral:
      return NUMBER;
    case NodeType.BoolLiteral:
      return ["Bool"];
    case NodeType.BytesLiteral:
    case NodeType.AddressLiteral:
    case NodeType.StringLiteral: {
      const kind = categoryOf(
        node.type === NodeType.StringLiteral
          ? literalString(node.value)
          : node.value,
      );
      return kind ? [kind] : undefined;
    }
    default:
      return undefined;
  }
}

const every = (kinds: Kinds, test: (kind: OperatorKind) => boolean): boolean =>
  !!kinds?.length && kinds.every(test);

/** Why `node` cannot be a condition, or undefined when it could be one. */
export function conditionIssue(
  node: { kinds: Kinds; from: Node; to: Node },
  what: string,
): TypeIssue | undefined {
  const { kinds, from, to } = node;
  if (!every(kinds, (kind) => kind !== "Bool")) return undefined;
  const got = every(kinds, (kind) => kind === "Uint" || kind === "Int")
    ? "a number"
    : every(kinds, (kind) => kind === "Address")
      ? "an address"
      : "text";
  return {
    from,
    to,
    message: `${what} must be a boolean, got ${got}: compare it, as in \`$x > 0\``,
  };
}

/** Why `node` cannot take part in arithmetic. */
export function numberIssue(node: Node, kinds: Kinds): TypeIssue | undefined {
  return every(kinds, (kind) => kind === "Bool")
    ? { from: node, to: node, message: "a boolean is not a number" }
    : undefined;
}

const COMPARISONS = new Set(["==", "!=", "<", "<=", ">", ">="]);

export const isOperatorToken = (node: Node | undefined): string | undefined =>
  node?.type === NodeType.Bareword ? String(node.value) : undefined;

interface Part {
  literal?: Node;
  kinds: Kinds;
  from: Node;
  to: Node;
}

/** An expression this reader does not follow: it is left to the evaluator. */
class Unreadable extends Error {}

/**
 * Check a boolean expression, with the precedence of `@bool`: `or`, `and`,
 * `not`, then the comparisons.
 */
export function booleanIssues(
  nodes: readonly Node[],
  kindsOf: (node: Node) => Kinds,
  what: string,
): TypeIssue[] {
  const issues: TypeIssue[] = [];
  const note = (issue: TypeIssue | undefined) => {
    if (issue) issues.push(issue);
  };
  let at = 0;
  const next = () => isOperatorToken(nodes[at]);

  const operand = (): Part => {
    const from = nodes[at];
    const token = next();
    if (!from || token === "not" || token === ")") throw new Unreadable();
    at++;
    if (token === "(") {
      const inner = either();
      const to = nodes[at];
      if (next() !== ")") throw new Unreadable();
      at++;
      return { ...inner, from, to };
    }
    return { kinds: kindsOf(from), from, to: from, literal: from };
  };

  const comparison = (): Part => {
    let left = operand();
    for (let op = next(); op && COMPARISONS.has(op); op = next()) {
      at++;
      const right = operand();
      const reasons = (left.kinds ?? []).flatMap((l) =>
        (right.kinds ?? []).map((r) =>
          comparisonIssue(op, l, r, left.literal, right.literal),
        ),
      );
      const [message] = reasons;
      if (message && reasons.every(Boolean))
        issues.push({ from: left.from, to: right.to, message });
      left = { kinds: ["Bool"], from: left.from, to: right.to };
    }
    return left;
  };

  const negation = (): Part => {
    if (next() !== "not") return comparison();
    const from = nodes[at++];
    const inner = negation();
    note(conditionIssue(inner, "what follows `not`"));
    return { kinds: ["Bool"], from, to: inner.to };
  };

  const joined = (op: "and" | "or", side: () => Part) => (): Part => {
    let left = side();
    while (next() === op) {
      at++;
      const right = side();
      for (const part of [left, right])
        note(conditionIssue(part, `each side of '${op}'`));
      left = { kinds: ["Bool"], from: left.from, to: right.to };
    }
    return left;
  };
  const either = joined("or", joined("and", negation));

  try {
    const result = either();
    if (at < nodes.length) return [];
    note(conditionIssue(result, what));
    return issues;
  } catch (error) {
    if (error instanceof Unreadable) return [];
    throw error;
  }
}
