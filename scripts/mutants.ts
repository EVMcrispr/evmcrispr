/**
 * Small ways to break a source file, each of which a test should notice:
 * a comparison turned around, a condition that never holds, a fallback gone.
 * Read from the syntax tree, so types, strings and comments are left alone.
 */
import { parseAst } from "rolldown/parseAst";

export interface Mutant {
  /** Offsets of what is replaced. */
  start: number;
  end: number;
  replacement: string;
  line: number;
}

interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

const SWAPS: Record<string, string> = {
  "===": "!==",
  "!==": "===",
  "==": "!=",
  "!=": "==",
  "<": "<=",
  "<=": "<",
  ">": ">=",
  ">=": ">",
  "+": "-",
  "-": "+",
  "*": "/",
  "/": "*",
  "&&": "||",
  "||": "&&",
};

/** Syntax that is TypeScript's yet holds an expression. */
const TYPED_EXPRESSIONS = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
]);

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Node).type === "string";

/** Whether an operand makes `+` a concatenation. */
const isText = (node: Node): boolean =>
  node.type === "TemplateLiteral" ||
  (node.type === "Literal" && typeof node.value === "string") ||
  (node.type === "BinaryExpression" &&
    node.operator === "+" &&
    (isText(node.left as Node) || isText(node.right as Node)));

export function mutantsOf(source: string, file: string): Mutant[] {
  const lang = file.endsWith("x") ? "tsx" : "ts";
  const ast = parseAst(source, { lang }, file) as unknown as Node;
  const starts = [0];
  for (let i = source.indexOf("\n"); i >= 0; i = source.indexOf("\n", i + 1))
    starts.push(i + 1);
  const lineOf = (offset: number) => {
    let lo = 0;
    let hi = starts.length;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid;
    }
    return lo + 1;
  };

  const found: Mutant[] = [];
  const add = (start: number, end: number, replacement: string) =>
    found.push({ start, end, replacement, line: lineOf(start) });

  const visit = (node: Node): void => {
    if (node.type.startsWith("TS") && !TYPED_EXPRESSIONS.has(node.type)) return;
    switch (node.type) {
      case "BinaryExpression":
      case "LogicalExpression": {
        const left = node.left as Node;
        const right = node.right as Node;
        const operator = node.operator as string;
        const swap = SWAPS[operator];
        if (!swap && operator !== "??") break;
        if (operator === "+" && (isText(left) || isText(right))) break;
        // Whether a clock is at a second or past it makes no difference.
        if (
          /^[<>]/.test(operator) &&
          source.slice(node.start, node.end).includes("Date.now")
        )
          break;
        // The parser excludes grouping parentheses from operand spans.
        // Skip closing parentheses and comments that can contain operators.
        const gap = source.slice(left.end, right.start);
        const prefix = /^(?:[\s)]|\/\*.*?\*\/|\/\/[^\r\n\u2028\u2029]*)*/s.exec(
          gap,
        )![0];
        if (!gap.startsWith(operator, prefix.length)) break;
        const at = left.end + prefix.length;
        if (operator === "??") {
          // Keep the left grouping and discard the right grouping as a unit.
          // A line comment needs its terminating newline.
          const keep = prefix.includes("/")
            ? prefix.length
            : prefix.trimEnd().length;
          add(left.end + keep, node.end, "");
        } else add(at, at + operator.length, swap);
        break;
      }
      case "IfStatement": {
        const test = node.test as Node;
        // The literal visitor already flips true and false exactly once.
        if (test.type === "Literal" && typeof test.value === "boolean") break;
        add(test.start, test.end, "false");
        break;
      }
      case "UnaryExpression":
        // Deleting either character in !!value gives the same program.
        if (node.operator === "!" && source[node.start - 1] !== "!")
          add(node.start, node.start + 1, "");
        break;
      case "Literal":
        if (typeof node.value === "boolean")
          add(node.start, node.end, String(!node.value));
        break;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "typeAnnotation" || key === "typeArguments") continue;
      if (isNode(value)) visit(value);
      else if (Array.isArray(value))
        for (const v of value) isNode(v) && visit(v);
    }
  };
  visit(ast);
  return found.sort((a, b) => a.start - b.start);
}

export const applyMutant = (source: string, m: Mutant): string =>
  source.slice(0, m.start) + m.replacement + source.slice(m.end);

/** `count` of `items`, the same ones for the same seed. */
export function sample<T>(
  items: readonly T[],
  count: number,
  seed: number,
): T[] {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const left = [...items];
  const picked: T[] = [];
  while (picked.length < count && left.length > 0) {
    const i = Math.floor(next() * left.length);
    picked.push(left[i]);
    left[i] = left[left.length - 1];
    left.pop();
  }
  return picked;
}

/** A failed process alone says nothing about whether a test saw the change.
 * Bun also exits nonzero when a preload or the local test node fails. */
export function failedTest(stderr: string): string | undefined {
  return /^\(fail\) (.*?)(?: \[\d+(?:\.\d+)?m?s\])?$/m.exec(stderr)?.[1];
}
