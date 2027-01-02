/**
 * The `assert` command's compiler as a library: what the std command
 * calls, and what an editor or a builder calls to get the SAME
 * compilation the command emits, with the compiled operands beside the
 * calldata. One authority for what an assertion means: the categories,
 * the mirroring, the constraint mapping and the rounding all live here.
 */
import { CompileError, ErrorException, NodeError } from "../errors";
import type { Module } from "../Module";
import type {
  Action,
  Node,
  NodesInterpreters,
  TransactionAction,
} from "../types";
import { isTransactionAction } from "../types";
import { checkedRange } from "../utils/checkedArithmetic";
import { compareSymbol } from "../utils/compare";
import { Num } from "../utils/Num";
import { guardAbiInteger } from "./abi-guards";
import {
  COLLECTIONS_ADDRESS,
  CORE_ADDRESS,
  EXPRESSIONS_ADDRESS,
  OPERATIONS_ADDRESS,
} from "./addresses";
import {
  assertParamAction,
  boundWord,
  operatorFragment,
  wholeDelta,
} from "./assert";
import {
  arithCombine,
  cmpCombine,
  compareInputs,
  compareOutsideRange,
  comparisonDigests,
  comparisonLiteral,
  compileComparisonInput,
  compileExpr,
  constOperand,
  isTuple,
  scalar,
  scaleOf,
} from "./compile";
import { CMP_SYMBOL } from "./composition";
import { constraint, type InputParam, rawParam, toWord } from "./erc8211";
import { judged, opJudge, rangedWordJudge, wordJudge } from "./judge";
import { kindOf, liveRead } from "./live";
import { uncheckedWord } from "./narrow-words";
import { isLiveArg } from "./reads";
import { hasSmartCondition, isRuntimeValue, type Live } from "./smart-types";
import type {
  CompileCtx,
  CompileHints,
  Fixed,
  OperatorKind,
  Scalar,
} from "./types";

/** Operators each category supports at the top level of an assertion. */
const PLAIN_OPERATORS: Record<OperatorKind, string[]> = {
  Uint: ["Eq", "Ne", "Gt", "Lt", "Ge", "Le", "ApproxEq"],
  Int: ["Eq", "Ne", "Gt", "Lt", "Ge", "Le", "ApproxEq"],
  Address: ["Eq", "Ne"],
  Bool: ["Eq", "Ne"],
  Bytes32: ["Eq", "Ne"],
  String: ["Eq", "Ne"],
  Bytes: ["Eq", "Ne"],
};

/** Mirror an operator when the comparison sides are swapped. */
const MIRRORED: Record<string, string> = {
  "==": "==",
  "!=": "!=",
  ">": "<",
  "<": ">",
  ">=": "<=",
  "<=": ">=",
  "~=": "~=",
};

/** The hint every malformed `assert` line ends with. */
export const ASSERT_WRAP_HINT =
  'assert takes `[<value> <op> <value>] [--because "<why it must hold>"]`: wrap arithmetic in @calc!(…)';

/** What an `assert` line says, as parsed nodes: the interpreter has
 *  already split the arguments and the `--delta` option. */
export interface AssertionSpec {
  /** The subject expression (a `::` call, an on-chain helper, or a
   *  constant that mirrors to the right). */
  call: Node;
  /** One of `==`, `!=`, `>`, `<`, `>=`, `<=`, `~=`; absent for a bare
   *  boolean assertion. */
  operator?: string;
  expected?: Node;
  /** Why it must hold: what the call reverts with. */
  message?: string;
  /** Allowed delta for `~=`, in the subject's own units. */
  delta?: Num | Node;
}

/** What `assert` checks: a comparison, or a boolean expression. */
export type AssertionCheck =
  | AssertionSpec
  | (Pick<AssertionSpec, "message" | "delta"> & { tokens: Node[] });

/** Everything a compiled assertion knows, beside the calldata. */
export interface AssertionCompilation {
  /** The live side, after mirroring puts it on the left. */
  subject: Live;
  /** The other side, mirrored with the subject; absent for a bare
   *  boolean assertion. */
  expected?: Scalar;
  /** The operator between `subject` and `expected`, mirrored with them. */
  operator?: string;
  /** The constraint fragment the operator lowered to (Eq, Ne, Gt, Lt,
   *  Ge, Le, ApproxEq). */
  fragment?: string;
  /** The judged param `assertParam` receives. */
  param: InputParam;
  message: string;
  /** False when a face can only resolve inside a transaction (see
   *  `CompileHints.transact`). */
  readOnly: boolean;
  hints: CompileHints;
}

/** The context an emitting command compiles under: the canonical
 *  addresses and a fresh hints bag. */
export function defaultCompileCtx(
  module: Module,
  interpreters: NodesInterpreters,
): CompileCtx {
  return {
    module,
    interpreters,
    core: CORE_ADDRESS,
    operators: OPERATIONS_ADDRESS,
    collections: COLLECTIONS_ADDRESS,
    expressions: EXPRESSIONS_ADDRESS,
    hints: {},
  };
}

/** Attach a location to a failure on either side of an assertion. */
async function assertionInput(ctx: CompileCtx, node: Node) {
  try {
    return await compileComparisonInput(ctx, node);
  } catch (err) {
    if (err instanceof NodeError) throw err;
    if (err instanceof ErrorException)
      throw new CompileError(node, err.message);
    throw err;
  }
}

export async function compileAssertionSide(
  ctx: CompileCtx,
  node: Node,
): Promise<Scalar> {
  return scalar(ctx, await assertionInput(ctx, node));
}

function requireNum(o: Fixed, what: string): Num {
  const v = o;
  if (v instanceof Num) return v;
  throw new ErrorException(
    `${what} must be a number, got a ${kindOf(o)} value`,
  );
}

/** The read an EQ 0 or EQ 1 constraint judges: the raw word of a narrow
 *  read, since an equality with an in-range value already refuses every
 *  word out of range, so the `nav` check would buy nothing. */
const exactRead = (param: InputParam): InputParam =>
  uncheckedWord(param)?.raw ?? param;

/** Whether two known numbers differ by at most `delta`. */
export function withinDelta(a: unknown, b: unknown, delta: unknown): boolean {
  const [l, r, most] = [a, b, delta].map((value, i) =>
    requireNum(
      constOperand(value),
      i < 2 ? "each of the two values" : "the delta",
    ),
  );
  if (most.lt(Num(0n))) throw new ErrorException(NEGATIVE_DELTA);
  return (l.gt(r) ? l.sub(r) : r.sub(l)).lte(most);
}

const NEGATIVE_DELTA = "the delta must be nonnegative";

/** `|lhs - rhs| <= tolerance`, where at least one of them is read on-chain. */
function nearScalar(
  ctx: CompileCtx,
  lhs: Scalar,
  rhs: Scalar,
  tolerance: Scalar,
): Scalar {
  if (
    ![lhs, rhs, tolerance].every(
      (value) => kindOf(value) === "Uint" || kindOf(value) === "Int",
    )
  )
    throw new ErrorException("@near takes two numbers and a numeric delta");
  // A runtime tolerance changes how we measure the distance, never
  // which centres are representable in the subject's units and range.
  if (isRuntimeValue(lhs) && !isRuntimeValue(rhs)) {
    const centre = requireNum(rhs, "the expected value");
    const scaled = centre.mul(Num(10n ** BigInt(scaleOf(lhs))));
    checkedRange(boundWord(scaled, "ApproxEq", centre), kindOf(lhs) === "Int");
  }
  const distance = arithCombine(ctx, "AbsDiff", lhs, rhs);
  let bound = tolerance;
  if (!isRuntimeValue(bound)) {
    const value = requireNum(bound, "the delta");
    const scaled = value.mul(Num(10n ** BigInt(scaleOf(distance))));
    if (wholeDelta(scaled, value) < 0n)
      throw new ErrorException(NEGATIVE_DELTA);
  } else {
    bound = {
      ...bound,
      abiType: { type: "uint256" },
      param: guardAbiInteger(ctx, bound.param, kindOf(bound), "uint256"),
    };
  }
  return cmpCombine(ctx, "Le", distance, bound);
}

/** `@near!(a b delta)`. It keeps its three values, so that an assertion of it
 *  by itself is judged as a range instead of a comparison. */
export async function compileNear(
  ctx: CompileCtx,
  nodes: readonly Node[],
): Promise<Scalar> {
  const values: Scalar[] = [];
  for (const node of nodes) values.push(await compileAssertionSide(ctx, node));
  const [a, b, delta] = values;
  if (![a, b, delta].some((value) => isRuntimeValue(value)))
    return constOperand(withinDelta(a, b, delta));
  let [l, r] = [comparisonLiteral(a, b), comparisonLiteral(b, a)];
  if (!isRuntimeValue(l) && isRuntimeValue(r)) [l, r] = [r, l];
  const near = nearScalar(ctx, l, r, delta);
  return isRuntimeValue(near)
    ? { ...near, nearOf: { left: l, right: r, delta } }
    : near;
}

/** Decide what is known locally. Inside a live branch even a known
 * failure must wait for the executor to select that branch. */
export async function prepareAssertion(
  ctx: CompileCtx,
  spec: AssertionCheck,
): Promise<AssertionCompilation | boolean> {
  if (spec.delta && !("operator" in spec && spec.operator === "~="))
    throw new ErrorException("--delta requires the ~= operator");
  if (!ctx.hints) ctx = { ...ctx, hints: {} };
  if ("tokens" in spec) {
    const live = spec.tokens.some((node) => isLiveArg(ctx, node));
    const result = await compileExpr(ctx, spec.tokens, "bool");
    return live
      ? emitAssertion(
          ctx,
          { call: spec.tokens[0], message: spec.message },
          result,
        )
      : decided(ctx, spec.tokens[0], spec.message, result);
  }
  const { call, expected, operator } = spec;
  if (!operator && !isLiveArg(ctx, call)) {
    const value = await ctx.interpreters.interpretNode(call);
    if (typeof value === "boolean")
      return decided(ctx, call, spec.message, value);
  }
  if (!expected || !operator || !(operator in MIRRORED))
    return compileAssertion(ctx, spec);
  const known = !isLiveArg(ctx, call) && !isLiveArg(ctx, expected);
  let result: Scalar;
  if (operator === "~=") {
    return compileAssertion(ctx, spec);
  } else if (known) {
    const [l, r] = await ctx.interpreters.interpretNodes([call, expected]);
    result = constOperand(compareSymbol(operator, l, r, call, expected));
  } else if (operator !== "==" && operator !== "!=") {
    return compileAssertion(ctx, spec);
  } else {
    // A helper can return a list too. Decide from the compiled values
    // and reuse both operands so neither side runs twice.
    const left = await assertionInput(ctx, call);
    const right = await assertionInput(ctx, expected);
    if (
      !Array.isArray(left) &&
      !Array.isArray(right) &&
      (isRuntimeValue(left) || isRuntimeValue(right)) &&
      !isTuple(left) &&
      !isTuple(right)
    )
      return emitAssertion(ctx, spec, scalar(ctx, left), scalar(ctx, right));
    result = compareInputs(ctx, operator === "==" ? "Eq" : "Ne", left, right);
  }
  return decided(ctx, call, spec.message, result);
}

/** The assertion of a boolean: its answer when it is known. */
async function decided(
  ctx: CompileCtx,
  call: Node,
  message: string | undefined,
  result: Scalar,
): Promise<AssertionCompilation | boolean> {
  if (!isRuntimeValue(result)) {
    const state = ctx.interpreters.batchContext?.smartState;
    if (!state || !hasSmartCondition(state)) return result === true;
    result = liveRead(rawParam(toWord(result === true ? 1n : 0n)), "bool");
  }
  return emitAssertion(ctx, { call, message }, result);
}

/**
 * Compile an assertion to its judged param. The subject is always the live
 * side: `5 < $t::f()` mirrors to `$t::f() > 5`. Booleans fold `!=` into
 * EQ 0/1 constraints, strings and bytes judge the keccak of their decoded
 * payload, word categories go through the constraint mapping, and two
 * live sides compare through an Operations call judged `EQ 1`.
 */
export async function compileAssertion(
  ctx: CompileCtx,
  spec: AssertionSpec,
): Promise<AssertionCompilation> {
  if (spec.delta !== undefined && spec.operator !== "~=")
    throw new ErrorException("--delta requires the ~= operator");
  if (!ctx.hints) ctx = { ...ctx, hints: {} };
  return emitAssertion(ctx, spec, await compileAssertionSide(ctx, spec.call));
}

/** Keep the original operands. Recompiling an already prepared comparison
 * would discard the literal-only numeric interpretation of bare hex. */
async function emitAssertion(
  ctx: CompileCtx,
  spec: AssertionSpec,
  lhs: Scalar,
  preparedRight?: Scalar,
  preparedDelta?: Scalar,
): Promise<AssertionCompilation> {
  const hints: CompileHints = ctx.hints ?? {};
  const message = spec.message ?? "";
  const done = (
    param: InputParam,
    rest: Pick<
      AssertionCompilation,
      "subject" | "expected" | "operator" | "fragment"
    >,
  ): AssertionCompilation => ({
    ...rest,
    param,
    message,
    readOnly: !hints.transact,
    hints,
  });

  // Bare assertion (no operator): the value must be a live boolean.
  if (spec.operator === undefined) {
    if (!isRuntimeValue(lhs) || kindOf(lhs) !== "Bool") {
      throw new ErrorException(
        !isRuntimeValue(lhs) && typeof lhs === "boolean"
          ? `this is ${lhs} whatever the chain says, so the assertion would check nothing`
          : "assert requires a condition, e.g. `assert [<call> >= <value>]` (a bare assert needs a boolean call)",
      );
    }
    if (lhs.nearOf) {
      const { left, right, delta } = lhs.nearOf;
      return emitAssertion(
        ctx,
        { ...spec, operator: "~=", expected: spec.call },
        left,
        right,
        delta,
      );
    }
    const bare = { subject: lhs };
    // assertTrue(eq(x, 0)) ≡ x EQ 0: drop the wrapper when we can.
    if (lhs.notOf) {
      return done(
        judged(exactRead(lhs.notOf), [constraint("Eq", 0n)], ctx),
        bare,
      );
    }
    // assertTrue(isValid(x)) ≡ x resolving: judge a zero-constraint
    // entry on the raw operand, so a failure reports the resolution's
    // own error (e.g. UnexpectedRevertData) instead of ConstraintFailed.
    if (lhs.validOf) {
      return done(judged(lhs.validOf, [], ctx), bare);
    }
    return done(
      judged(exactRead(lhs.param), [constraint("Eq", 1n)], ctx),
      bare,
    );
  }

  if (!(spec.operator in MIRRORED)) {
    throw new ErrorException(
      `unknown comparison operator "${spec.operator}". Use one of ${Object.keys(MIRRORED).join(", ")}. ${ASSERT_WRAP_HINT}`,
    );
  }
  if (!spec.expected) {
    throw new ErrorException(
      `operator "${spec.operator}" requires an expected value`,
    );
  }

  let rhs = preparedRight ?? (await compileAssertionSide(ctx, spec.expected));
  [lhs, rhs] = [comparisonLiteral(lhs, rhs), comparisonLiteral(rhs, lhs)];
  let op = spec.operator;
  // Put the live side on the left: `5 < $t::f()` ≡ `$t::f() > 5`.
  if (!isRuntimeValue(lhs) && isRuntimeValue(rhs)) {
    [lhs, rhs] = [rhs, lhs];
    op = MIRRORED[op];
  }

  const tolerance =
    spec.delta === undefined
      ? preparedDelta
      : spec.delta instanceof Num
        ? constOperand(spec.delta)
        : await compileAssertionSide(ctx, spec.delta);

  if (
    op === "~=" &&
    (isRuntimeValue(tolerance) || (isRuntimeValue(lhs) && isRuntimeValue(rhs)))
  ) {
    if (!tolerance)
      throw new ErrorException("the ~= operator requires a --delta value");
    const comparison = nearScalar(ctx, lhs, rhs, tolerance);
    if (!isRuntimeValue(comparison))
      throw new ErrorException(
        "nothing to assert on-chain: the comparison folded to a constant",
      );
    return done(judged(comparison.param, [constraint("Eq", 1n)], ctx), {
      subject: comparison,
      expected: rhs,
      operator: op,
      fragment: "ApproxEq",
    });
  }

  if (!isRuntimeValue(lhs) && !isRuntimeValue(rhs)) {
    throw new ErrorException(
      "nothing to assert on-chain: both sides are build-time constants",
    );
  }

  // ---- both sides live: nested comparison judged EQ 1 ----------------
  if (isRuntimeValue(lhs) && isRuntimeValue(rhs)) {
    const fragment = operatorFragment(op, ["Eq", "Ne", "Gt", "Lt", "Ge", "Le"]);
    const cmp = cmpCombine(ctx, CMP_SYMBOL[op], lhs, rhs);
    if (!isRuntimeValue(cmp)) {
      throw new ErrorException(
        "nothing to assert on-chain: the comparison folded to a constant",
      );
    }
    return done(judged(cmp.param, [constraint("Eq", 1n)], ctx), {
      subject: lhs,
      expected: rhs,
      operator: op,
      fragment,
    });
  }

  // ---- live side vs constant: constraint mapping ---------------------
  const live = lhs as Live;
  const cnst = rhs as Fixed;
  const category = kindOf(live);

  const fragment = operatorFragment(op, PLAIN_OPERATORS[category]);
  const sides = { subject: live, expected: cnst, operator: op, fragment };

  // A scaled live value (a ray rate, a wad price) is compared in ITS
  // units, so both the bound and the tolerance move up to meet it:
  // against a ray read, 0.05 is the whole number 5e25 and the rounding
  // below never has to fire.
  const scale = scaleOf(live);
  const upscale = (n: Num): Num =>
    scale ? n.mul(Num(10n ** BigInt(scale))) : n;
  const asWord = (n: Num): bigint => boundWord(upscale(n), fragment, n);

  if (category === "Bytes32" && kindOf(cnst) === "Bytes") {
    const cmp = cmpCombine(ctx, CMP_SYMBOL[op], live, cnst);
    if (isRuntimeValue(cmp))
      return done(judged(cmp.param, [constraint("Eq", 1n)], ctx), sides);
  }

  // Booleans fold != into EQ 0 / EQ 1 constraints.
  if (category === "Bool") {
    if (kindOf(cnst) !== "Bool") {
      throw new ErrorException(
        "a boolean return must be compared against true or false",
      );
    }
    const want = (cnst === true) === (fragment === "Eq");
    // x not-wrapped (eq(x, 0)): judge the inner value with the inverted
    // bound.
    if (live.notOf) {
      return done(
        judged(exactRead(live.notOf), [constraint("Eq", want ? 0n : 1n)], ctx),
        sides,
      );
    }
    // isValid(x) == true ≡ x resolving: same zero-constraint fold as the
    // bare form. Expecting false keeps the word comparison, since "does
    // not resolve" has no raw-entry spelling.
    if (live.validOf && want) {
      return done(judged(live.validOf, [], ctx), sides);
    }
    return done(
      judged(exactRead(live.param), [constraint("Eq", want ? 1n : 0n)], ctx),
      sides,
    );
  }

  const isApprox = fragment === "ApproxEq";
  let delta: bigint | undefined;
  if (isApprox) {
    if (tolerance === undefined) {
      throw new ErrorException("the ~= operator requires a --delta value");
    }
    const value = requireNum(tolerance as Fixed, "the delta");
    delta = wholeDelta(upscale(value), value);
    if (delta < 0n) throw new ErrorException(NEGATIVE_DELTA);
  }

  // Dynamic values (string/bytes envelopes) judge via keccak of their
  // decoded payload against the digest of the constant's own bytes: the
  // resolved envelope is spliced into `hash(bytes)`, whose digest covers
  // the payload itself, not the ABI envelope.
  if (category === "String" || category === "Bytes") {
    if (category === "String" && kindOf(cnst) !== "String")
      throw new ErrorException(
        "a string return must be compared against a string",
      );
    if (
      category === "Bytes" &&
      kindOf(cnst) !== "Bytes" &&
      kindOf(cnst) !== "Bytes32"
    )
      throw new ErrorException(
        "a bytes return must be compared against a hex value",
      );
    const [hashed, { paramData: digest }] = comparisonDigests(ctx, live, cnst);
    if (fragment === "Eq") {
      return done(judged(hashed, [constraint("Eq", digest)], ctx), sides);
    }
    return done(opJudge(ctx, "ne", false, hashed, BigInt(digest)), sides);
  }

  // Word categories.
  let expectedWord: bigint;
  switch (category) {
    case "Uint":
    case "Int": {
      // Check the bound after scaling and predicate-preserving rounding.
      expectedWord = asWord(requireNum(cnst, "the expected value"));
      if (!isApprox) {
        const param = compareOutsideRange(
          ctx,
          CMP_SYMBOL[op],
          live,
          cnst,
          expectedWord,
        );
        if (param)
          return done(judged(param, [constraint("Eq", 1n)], ctx), sides);
      }
      checkedRange(expectedWord, category === "Int");
      break;
    }
    case "Address": {
      if (kindOf(cnst) !== "Address") {
        throw new ErrorException(
          "an address return must be compared against an address",
        );
      }
      expectedWord = BigInt(String(cnst));
      break;
    }
    case "Bytes32": {
      if (kindOf(cnst) !== "Bytes32") {
        throw new ErrorException(
          "a bytes32 return must be compared against a 32-byte hex value",
        );
      }
      expectedWord = BigInt(String(cnst));
      break;
    }
    default:
      throw new ErrorException(`unsupported category ${category}`);
  }

  // A narrow unsigned read compared against one interval is judged raw,
  // with the interval cut to its type's range; anything else judges the
  // read `nav` checked.
  const narrow = category === "Int" ? undefined : uncheckedWord(live.param);
  const ranged =
    narrow &&
    rangedWordJudge(ctx, narrow.raw, narrow.max, fragment, expectedWord, delta);
  if (ranged) return done(ranged, sides);

  return done(
    wordJudge(ctx, live.param, fragment, expectedWord, {
      signed: category === "Int",
      delta,
    }),
    sides,
  );
}

/** The action `assert` emits: an `assertParam` call against the core,
 *  carrying its compilation beside the calldata. Downstream serialisers
 *  pick the transaction fields explicitly, so the extra property is
 *  inert on the wire. */
export interface AssertionAction extends TransactionAction {
  compiled: AssertionCompilation;
}

/** Wrap a compilation as the action `assert` returns. */
export function assertionAction(
  c: AssertionCompilation,
  failure?: string,
): AssertionAction {
  return {
    ...assertParamAction(c.param, c.message),
    readOnly: c.readOnly,
    ...(c.hints.crossChain ? { crossChain: true } : {}),
    ...(failure ? { failure } : {}),
    compiled: c,
  };
}

/** Whether an action came out of {@link assertionAction}. */
export function isAssertionAction(a: Action): a is AssertionAction {
  if (!isTransactionAction(a) || !("compiled" in a)) return false;
  const c = (a as { compiled?: unknown }).compiled;
  return typeof c === "object" && c !== null && "param" in c && "subject" in c;
}

/** Record that what `ctx` compiles reads another chain (see
 *  `CompileHints.crossChain`): the assertion carrying it is marked as
 *  crossing chains, and so is the smart batch it is compiled into. */
export function markCrossChain(ctx: CompileCtx): void {
  if (ctx.hints) ctx.hints.crossChain = true;
  const plan = ctx.interpreters.batchContext?.smartState?.plan;
  if (plan) plan.crossChain = true;
}
