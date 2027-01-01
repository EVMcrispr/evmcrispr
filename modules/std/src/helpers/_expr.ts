import type { NoDeclaredErrors } from "@evmcrispr/sdk";
import {
  type ArithmeticTree,
  asCondition,
  compareSymbol,
  ErrorException,
  evaluateCheckedExpression,
  type HelperConfig,
  isHexString,
  isNum,
  mayBeOperator,
  modularPower,
  Num,
  parseCheckedExpression,
  roundExactInteger,
  unwrap,
} from "@evmcrispr/sdk";
import { compileCheckedExpr } from "@evmcrispr/sdk/onchain/compiler";
import type Std from "..";

// ---------------------------------------------------------------------------
//  Operator definitions
// ---------------------------------------------------------------------------

const ALL_ARITH = new Set(["+", "-", "*", "/", "//", "%", "^"]);
const precedence: Record<string, number> = {
  or: 1,
  and: 2,
  not: 3,
  "==": 4,
  "!=": 4,
  "<": 4,
  "<=": 4,
  ">": 4,
  ">=": 4,
};
const ALL_BOOL = new Set(Object.keys(precedence));

// ---------------------------------------------------------------------------
//  No-space validation (mini-lexer)
// ---------------------------------------------------------------------------

const OPERATOR_CHARS = /[+\-*/%^<>=!]/;

function detectMissingSpaces(token: string, validOps: Set<string>): void {
  if (validOps.has(token) || token === "(" || token === ")") return;

  for (let i = 0; i < token.length; i++) {
    if (OPERATOR_CHARS.test(token[i])) {
      let op = token[i];
      if (i + 1 < token.length && OPERATOR_CHARS.test(token[i + 1])) {
        op += token[i + 1];
      }
      if (!validOps.has(op)) continue;
      const hasBefore = i > 0 && !OPERATOR_CHARS.test(token[i - 1]);
      const hasAfter =
        i + op.length < token.length &&
        !OPERATOR_CHARS.test(token[i + op.length]);
      if (hasBefore && hasAfter) {
        const spaced = `${token.slice(0, i)} ${op} ${token.slice(i + op.length)}`;
        throw new ErrorException(
          `Missing spaces around operator '${op}': did you mean '${spaced.trim()}'?`,
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
//  Value coercion
// ---------------------------------------------------------------------------

function toNum(v: unknown): Num {
  if (typeof v === "boolean")
    throw new ErrorException("a boolean is not a number");
  // @num enters exact arithmetic. Only a negative value implies signedness.
  if (v instanceof Num) return v.withSigned(false);
  if (isHexString(v)) return Num(BigInt(String(v)));
  if (isNum(v)) return Num(v);
  if (typeof v === "string")
    throw new ErrorException(`"${v}" is text, not a number`);
  throw new ErrorException("Cannot convert value to number");
}

// ---------------------------------------------------------------------------
//  Operators
// ---------------------------------------------------------------------------

function applyArith(op: string, rawL: unknown, rawR: unknown): Num {
  const l = toNum(rawL);
  const r = toNum(rawR);
  switch (op) {
    case "+":
      return l.add(r);
    case "-":
      return l.sub(r);
    case "*":
      return l.mul(r);
    case "/":
      return l.div(r);
    case "//": {
      if (!l.isInteger() || !r.isInteger())
        throw new ErrorException("Integer division requires integer operands");
      return Num.fromBigInt(l.toBigInt() / r.toBigInt());
    }
    case "%": {
      if (!l.isInteger() || !r.isInteger())
        throw new ErrorException("Modulo requires integer operands");
      return Num.fromBigInt(l.toBigInt() % r.toBigInt());
    }
    case "^":
      return l.pow(r);
    default:
      throw new ErrorException(`Unknown arithmetic operator '${op}'`);
  }
}

function applyBool(
  op: string,
  left: unknown,
  right: unknown,
  leftNode?: Nodes[number],
  rightNode?: Nodes[number],
): boolean {
  if (op !== "and" && op !== "or")
    return compareSymbol(op, left, right, leftNode, rightNode);
  const [l, r] = [left, right].map((value) =>
    asCondition(value, `each side of '${op}'`),
  );
  return op === "and" ? l && r : l || r;
}

/** Comparisons bind tighter than `not`, then `and`, then `or`. Prefix
 * operators stack until their operand has been read. */
function evaluateBoolean(tokens: unknown[], nodes?: Nodes): unknown {
  const values: { value: unknown; node?: Nodes[number] }[] = [];
  const operators: string[] = [];
  const apply = () => {
    const op = operators.pop()!;
    if (values.length < (op === "not" ? 1 : 2))
      throw new ErrorException(`Missing operand for '${op}'`);
    const right = values.pop()!;
    if (op === "not")
      values.push({ value: !asCondition(right.value, "what follows `not`") });
    else {
      const left = values.pop()!;
      values.push({
        value: applyBool(op, left.value, right.value, left.node, right.node),
      });
    }
  };

  let prevWasValue = false;
  for (const [i, original] of tokens.entries()) {
    const token = unwrap(original);
    if (typeof token === "string" && mayBeOperator(nodes, i)) {
      if (token === "(" || (token === "not" && !prevWasValue)) {
        operators.push(token);
        prevWasValue = false;
        continue;
      }
      if (token === ")") {
        while (operators.length && operators.at(-1) !== "(") apply();
        if (!operators.pop())
          throw new ErrorException("Mismatched parentheses");
        prevWasValue = true;
        continue;
      }
      if (prevWasValue && ALL_BOOL.has(token)) {
        while (
          operators.length &&
          precedence[operators.at(-1)!] >= precedence[token]
        )
          apply();
        operators.push(token);
        prevWasValue = false;
        continue;
      }
    }
    if (typeof token === "string") detectMissingSpaces(token, ALL_BOOL);
    values.push({ value: original, node: nodes?.[i] });
    prevWasValue = true;
  }
  while (operators.length) {
    if (operators.at(-1) === "(")
      throw new ErrorException("Mismatched parentheses");
    apply();
  }
  if (values.length !== 1) throw new ErrorException("Invalid @bool expression");
  return values[0].value;
}

// ---------------------------------------------------------------------------
//  Public API
// ---------------------------------------------------------------------------

export function validateNoEmbeddedOps(
  token: unknown,
  context: "arithmetic" | "boolean",
): void {
  token = unwrap(token);
  if (typeof token !== "string") return;
  const ops = context === "arithmetic" ? ALL_ARITH : ALL_BOOL;
  detectMissingSpaces(token, ops);
}

type Nodes = readonly { type: string }[];

/** `nodes`: what each token is in the script, to tell an operator from a text
 *  that reads like one. */
export function evaluateArithmeticExpr(tokens: unknown[], nodes?: Nodes): Num {
  if (tokens.length === 0)
    throw new ErrorException("@num requires at least one argument");

  for (const [i, original] of tokens.entries()) {
    const t = unwrap(original);
    if (typeof t === "string" && ALL_BOOL.has(t) && mayBeOperator(nodes, i)) {
      throw new ErrorException(
        `Operator '${t}' is not valid in @num. Use @bool(...) for comparisons and logic.`,
      );
    }
  }

  // Preserve the expression tree until a following % can recognize a power.
  // Evaluating ^ eagerly would build enormous integers or lose inverse intent.
  const tree = parseCheckedExpression(
    tokens.map((original, i) => {
      const value = unwrap(original);
      if (typeof value === "string" && mayBeOperator(nodes, i)) {
        detectMissingSpaces(value, ALL_ARITH);
        if (ALL_ARITH.has(value) || value === "(" || value === ")")
          return { op: value };
      }
      return { value: original };
    }),
  );
  const run = (t: ArithmeticTree<unknown>): Num => {
    if ("value" in t) return toNum(t.value);
    if (t.op === "neg") return run(t.left).mul(Num(-1n));
    if (t.op === "%" && "op" in t.left && t.left.op === "^") {
      const a = run(t.left.left);
      const e = run(t.left.right!);
      const m = run(t.right!);
      if (a.isInteger() && e.isInteger() && m.isInteger())
        return Num(modularPower(a.num, e.num, m.num));
      // Ordinary exact rational arithmetic still applies to fractional inputs.
      return applyArith("%", a.pow(e), m);
    }
    return applyArith(t.op, run(t.left), run(t.right!));
  };
  return run(tree);
}

export function evaluateBoolExpr(tokens: unknown[], nodes?: Nodes): boolean {
  if (tokens.length === 0)
    throw new ErrorException("@bool requires at least one argument");

  for (const [i, original] of tokens.entries()) {
    const t = unwrap(original);
    if (typeof t === "string" && ALL_ARITH.has(t) && mayBeOperator(nodes, i)) {
      throw new ErrorException(
        `Operator '${t}' is not valid in @bool. Use @num(...) for arithmetic.`,
      );
    }
  }

  const result = evaluateBoolean(tokens, nodes);
  return asCondition(result, "@bool: the result");
}

type ArithmeticHelper = HelperConfig<
  Std,
  NoDeclaredErrors,
  [{ name: "tokens"; type: "any"; rest: true }],
  "number"
>;

export function roundedExact(
  mode: "floor" | "ceil",
): NonNullable<ArithmeticHelper["run"]> {
  return async (_, { tokens }, { node }) => {
    if (!tokens?.length)
      throw new ErrorException(`@${mode} requires at least one argument`);
    if (tokens.length === 1) {
      validateNoEmbeddedOps(tokens[0], "arithmetic");
      return roundExactInteger(toNum(tokens[0]), mode);
    }
    return roundExactInteger(evaluateArithmeticExpr(tokens, node.args), mode);
  };
}

/** Both faces must agree on how root division rounds. */
export function checkedArithmetic(
  mode: "trunc" | "floor" | "ceil",
): Required<Pick<ArithmeticHelper, "run" | "compile">> {
  return {
    run: async (_, { tokens }, { node }) =>
      evaluateCheckedExpression(tokens, mode, node.args),
    compile: (ctx, node) => compileCheckedExpr(ctx, node.args, mode),
  };
}
