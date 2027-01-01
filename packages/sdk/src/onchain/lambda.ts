/**
 * Fold/map lambda templates: compiling a helper-reference predicate into
 * the single-staticcall TEMPLATE the bounded folds and `mapWords` consume
 * (fixed calldata for `target` with the element substituted at the
 * window(s) in `elemOffsets`).
 *
 * The predicate is applied to a marker element operand — a live word the
 * expression compiler cannot fold away — and the compiled result must be
 * a single staticcall, producing a single WORD, whose calldata is
 * constant except for the marker word(s). A predicate reducing to ONE
 * Operations call flattens to direct Operations calldata (one staticcall
 * per element); any other staticcall — a composed `read`, a `pick`, a
 * direct call on another contract — keeps its own (target, calldata)
 * verbatim. The composed core form costs several staticcalls per element
 * where a direct form costs one, which is why the Operations flattening is
 * tried first. A build-time constant or a bytes/string result is
 * rejected: the engine reads one return word. Every marker occurrence
 * becomes one `elemOffsets` entry (ascending), so a definition that names
 * its parameter more than once substitutes at each place it appears.
 */
import type { Address, Hex } from "viem";
import {
  decodeAbiParameters,
  decodeFunctionData,
  getAddress,
  keccak256,
  stringToHex,
} from "viem";
import { ErrorException } from "../errors";
import type { HelperFunctionNode, Node } from "../types";
import { NodeType } from "../types";
import { operandNode, operandsOf, PRECOMPILED_OPERAND } from "./compile";
import { CORE_ABI } from "./core";
import { lookupOnchainDef, requireLiveParameters } from "./defs";
import { compileOnchainHelper } from "./dispatch";
import type { InputParam } from "./erc8211";
import { FETCHER_TYPE, rawParam } from "./erc8211";
import { kindOf, liveRead } from "./live";
import { opSelector, REDUCE_CMP, SIGNED_OVERLOADS } from "./operators";
import { isRuntimeValue } from "./smart-types";
import type { CompileCtx, Scalar } from "./types";
import { firstWordOf } from "./unchecked-words";

/** Shown when a face is handed something that is not a definition. */
const DEF_EXAMPLE: Record<number, string> = {
  1: "def @big! [x!: number] bool @bool!($x! >= 100)",
  2: "def @sum! [acc!: number  x!: number] number @calc!($acc! + $x!)",
};

/** The marker word standing in for the fold element while the predicate
 *  compiles — improbable enough that a collision with a genuine constant
 *  in the same predicate is not a practical concern. */
export const ELEMENT_MARKER: Hex = keccak256(
  stringToHex("evmcrispr/fold-element"),
);

/** The element placeholder as a live-call operand: `kind: "call"` keeps
 *  the expression compiler from constant-folding around it, and the raw
 *  marker word passes through `materializeWord` untouched. The category
 *  is the array's element category, so bool-element predicates
 *  (`@bool!(not $x)`) take their boolean paths. */
export function elementOperand(type = "uint256"): Scalar {
  return liveRead(rawParam(ELEMENT_MARKER), type);
}

/** The accumulator's marker, for the folds that carry one. Distinct from
 *  the element's so a two-parameter definition can name both. */
export const ACCUMULATOR_MARKER: Hex = keccak256(
  stringToHex("evmcrispr/fold-accumulator"),
);

/** The accumulator placeholder, same shape as {@link elementOperand}. */
export function accumulatorOperand(type = "uint256"): Scalar {
  return liveRead(rawParam(ACCUMULATOR_MARKER), type);
}

/** A single-staticcall lambda template: fixed calldata for `target` with
 *  the element windows at `elemOffsets` (ascending byte offsets). `target`
 *  is the Operations contract when the predicate flattened to one direct
 *  call; otherwise it is the compiled staticcall's own target verbatim —
 *  the core for a composed `read` or a `pick`, another contract for a
 *  direct single call. N>1 means the definition names its parameter more
 *  than once, e.g. `@calc!($x * $x)`. */
export interface LambdaTemplate {
  target: Address;
  /** Where the accumulator is stamped, when the body names it. Absent for
   *  a predicate, whose caller parks it on the first element window. */
  accOffset?: bigint;
  template: Hex;
  elemOffsets: readonly bigint[];
}

/**
 * Locate every aligned occurrence of the element marker in `bytes`
 * (hex without `0x`), returning ascending byte offsets into the template
 * after applying `base` (4 for a flattened Operations selector prefix).
 */
function findWindows(
  bytes: string,
  marker: Hex,
  what: string,
  label: string,
  base = 0,
): { offsets: bigint[]; zeroed: string } {
  const needle = marker.slice(2);
  const offsets: bigint[] = [];
  let from = 0;
  let zeroed = bytes;
  // Walk left-to-right so later overlapping writes win — matching the
  // contract's ascending stamp order (the element still wins on overlap
  // with the accumulator, because the engine writes the accumulator first).
  while (from <= zeroed.length - needle.length) {
    const at = zeroed.indexOf(needle, from);
    if (at === -1) break;
    if (at % 2 !== 0) {
      throw new ErrorException(
        `${label} must compile to a single staticcall over the element — the ${what} window is not byte-aligned`,
      );
    }
    offsets.push(BigInt(base + at / 2));
    zeroed = `${zeroed.slice(0, at)}${"0".repeat(64)}${zeroed.slice(at + needle.length)}`;
    from = at + needle.length;
  }
  return { offsets, zeroed };
}

/**
 * Both markers, with the rules the engine imposes on each.
 *
 * The element may be named any number of times: `_fold` and `_applyWords`
 * stamp every entry of the `elemOffsets` array. The ACCUMULATOR may be
 * named at most once, because the engine takes a single `accOffset` — so
 * `@calc!($acc + $acc)` has nowhere to put the second one.
 *
 * A body that never names the accumulator is fine, and is what every
 * predicate does. Its `accOffset` parks on the first element window: the
 * engine writes the accumulator before the elements, so the element
 * overwrites it and the value is never read.
 */
function findAllWindows(
  bytes: string,
  label: string,
  base = 0,
): { elemOffsets: bigint[]; accOffset?: bigint; zeroed: string } {
  const elem = findWindows(bytes, ELEMENT_MARKER, "element", label, base);
  const acc = findWindows(
    elem.zeroed,
    ACCUMULATOR_MARKER,
    "accumulator",
    label,
    base,
  );
  if (elem.offsets.length === 0) {
    throw new ErrorException(
      `${label} must compile to a single staticcall over the element — the element does not appear in the call`,
    );
  }
  if (acc.offsets.length > 1) {
    throw new ErrorException(
      `${label} names the accumulator ${acc.offsets.length} times, and a fold carries exactly one accumulator window — hold it in the element side of the expression instead`,
    );
  }
  return {
    elemOffsets: elem.offsets,
    accOffset: acc.offsets[0],
    zeroed: acc.zeroed,
  };
}

/** True when `node` (or a descendant) is a precompiled operand carrying
 *  the fold-element marker — the outer element leaked into an inner
 *  lambda's AST. Same global marker as the inner binder's, so admitting
 *  it would stamp the wrong binder's windows. */
function astCapturesOuterElement(node: Node): boolean {
  const pre = (node as unknown as Record<string, unknown>)[
    PRECOMPILED_OPERAND
  ] as Scalar | undefined;
  if (
    isRuntimeValue(pre) &&
    pre.param.fetcherType === FETCHER_TYPE.RawBytes &&
    pre.param.paramData.toLowerCase() === ELEMENT_MARKER.toLowerCase()
  ) {
    return true;
  }
  const rec = node as unknown as Record<string, unknown>;
  for (const key of ["args", "elements", "value", "target"] as const) {
    const v = rec[key];
    if (Array.isArray(v)) {
      if (v.some((k) => k != null && astCapturesOuterElement(k as Node))) {
        return true;
      }
    } else if (v && typeof v === "object" && "type" in (v as object)) {
      if (astCapturesOuterElement(v as Node)) return true;
    }
  }
  return false;
}

/**
 * Reduce a compiled predicate operand to a lambda template. The operand
 * must be a single staticcall producing a single-word value, with the
 * element marker appearing at least once in its calldata.
 *
 * A core `read(operators, selector, segments)` with every segment a
 * RAW_BYTES literal flattens to direct Operations calldata (the selector
 * plus the concatenated segments) — the single-staticcall fast path. Any
 * other staticcall keeps its `(target, calldata)` pair verbatim, which is
 * exactly the call its fetcher would have made: a composed core `read`
 * re-resolves its nested live calls per element and raw-returns the inner
 * returndata, a core `pick` returns its word, and a single call on
 * another contract folds directly at that contract. In every accepted
 * form the FIRST return word is the value — which is what the
 * word-category guard protects: a bytes/string result's first word is its
 * ABI offset, so those reject instead of silently folding offsets. Every
 * marker window is zeroed. The engine refuses an answer that is not one word,
 * so a read cut to its first word goes in uncut.
 *
 * With `direct`, a literal `read` on ANY contract flattens the same way,
 * to that contract's own calldata. The caller it sees is then the engine
 * running the lambda instead of the core, which is why this is opt-in.
 */
export function extractLambdaTemplate(
  ctx: CompileCtx,
  o: Scalar,
  label: string,
  { direct = false }: { direct?: boolean } = {},
): LambdaTemplate {
  const fail = (why: string): never => {
    throw new ErrorException(
      `${label} must compile to a single staticcall over the element — ${why}`,
    );
  };

  if (!isRuntimeValue(o)) {
    return fail("it folded to a build-time constant");
  }
  if (kindOf(o) === "Bytes" || kindOf(o) === "String") {
    return fail(
      `it produces a ${kindOf(o)} value, and the engine reads ONE return word per element — a bytes/string result's first word is its ABI offset, not the value`,
    );
  }
  if (o.param.fetcherType !== FETCHER_TYPE.StaticCall) {
    return fail("it resolves through a non-staticcall fetcher");
  }
  const [target, data] = decodeAbiParameters(
    [{ type: "address" }, { type: "bytes" }],
    firstWordOf(o.param).paramData,
  ) as [Hex, Hex];

  // Fast path: one direct Operations call, all segments literal. The
  // template flattens to the Operations calldata itself — one staticcall
  // per element. Marker troubles (absent, misaligned) fall through: the
  // general search over the whole calldata reports them.
  if (getAddress(target) === getAddress(ctx.core)) {
    let decoded: ReturnType<typeof decodeFunctionData> | undefined;
    try {
      decoded = decodeFunctionData({ abi: CORE_ABI, data });
    } catch {
      decoded = undefined;
    }
    if (decoded?.functionName === "read") {
      const [readTarget, selector, segments] = decoded.args as unknown as [
        InputParam,
        Hex,
        readonly InputParam[],
      ];
      const onOperators =
        readTarget.fetcherType === FETCHER_TYPE.RawBytes &&
        BigInt(readTarget.paramData) === BigInt(ctx.operators);
      if (
        (onOperators || (direct && isAddressWord(readTarget))) &&
        segments.every((seg) => seg.fetcherType === FETCHER_TYPE.RawBytes)
      ) {
        const bytes = segments.map((seg) => seg.paramData.slice(2)).join("");
        const marker = ELEMENT_MARKER.slice(2);
        const at = bytes.indexOf(marker);
        // Prefer the flat path only when every marker sits in the
        // concatenated segments (none in the read wrapper). Otherwise the
        // general form keeps the whole read calldata.
        if (at !== -1 && at % 2 === 0) {
          const { elemOffsets, accOffset, zeroed } = findAllWindows(
            bytes,
            label,
            4,
          );
          return {
            target: onOperators
              ? ctx.operators
              : getAddress(`0x${readTarget.paramData.slice(-40)}`),
            template: `0x${selector.slice(2)}${zeroed}`,
            elemOffsets,
            accOffset,
          };
        }
      }
    }
  }

  // General form: the staticcall's own (target, calldata) verbatim. For a
  // composed core read the nested live calls stay unresolved InputParams
  // in the calldata, re-resolved per element — several staticcalls per
  // element where the fast path costs one. A non-core single call folds
  // directly at its contract, as cheap as the fast path.
  const { elemOffsets, accOffset, zeroed } = findAllWindows(
    data.slice(2),
    label,
  );
  return {
    target: getAddress(target),
    template: `0x${zeroed}`,
    elemOffsets,
    accOffset,
  };
}

/** A literal, unconstrained address word. */
function isAddressWord(p: InputParam): boolean {
  return (
    p.fetcherType === FETCHER_TYPE.RawBytes &&
    p.constraints.length === 0 &&
    p.paramData.length === 66 &&
    BigInt(p.paramData) >> 160n === 0n
  );
}

/** A predicate split at its outer comparison: `inner <cmp> bound`, with
 *  the element inside `inner` only. `cmp` is a {@link REDUCE_CMP} value. */
export interface WordComparison {
  inner: InputParam;
  cmp: number;
  bound: bigint | InputParam;
}

/** Comparison selector to its `[element on the left, element on the
 *  right]` codes: `100 <= f(x)` is `f(x) >= 100`. */
const COMPARISONS: ReadonlyMap<string, readonly [number, number]> = (() => {
  const { EQ, NE, LT, LE, GT, GE } = REDUCE_CMP;
  const table = new Map<string, readonly [number, number]>();
  for (const [name, cmp, mirrored] of [
    ["eq", EQ, EQ],
    ["ne", NE, NE],
    ["lt", LT, GT],
    ["le", LE, GE],
    ["gt", GT, LT],
    ["ge", GE, LE],
  ] as const) {
    table.set(opSelector(name), [cmp, mirrored]);
    // The signed codes follow the unsigned orderings in the same order.
    if (SIGNED_OVERLOADS.has(name))
      table.set(opSelector(name, true), [cmp + 4, mirrored + 4]);
  }
  return table;
})();

const carriesElement = (p: InputParam): boolean =>
  p.paramData.toLowerCase().includes(ELEMENT_MARKER.slice(2));

/**
 * Split a compiled predicate at its outer comparison, when it is one
 * Operations comparison between a staticcall over the element and a value
 * that does not depend on the element. That is the shape `reduceWords`
 * evaluates with a single call per element: the engine runs `inner` and
 * compares its result with `bound` itself.
 *
 * The signedness is the comparison's own (the int256 overload the
 * compiler selected), and an element on the right-hand side mirrors the
 * ordering. Anything else returns undefined: a bare element on one side
 * has no call to run, and an element on both sides has no fixed bound.
 */
export function splitComparison(
  ctx: CompileCtx,
  o: Scalar,
): WordComparison | undefined {
  if (
    !isRuntimeValue(o) ||
    o.param.fetcherType !== FETCHER_TYPE.StaticCall ||
    o.param.constraints.length !== 0
  )
    return undefined;
  const [target, data] = decodeAbiParameters(
    [{ type: "address" }, { type: "bytes" }],
    o.param.paramData,
  ) as [Hex, Hex];
  if (getAddress(target) !== getAddress(ctx.core)) return undefined;
  let decoded: ReturnType<typeof decodeFunctionData>;
  try {
    decoded = decodeFunctionData({ abi: CORE_ABI, data });
  } catch {
    return undefined;
  }
  if (decoded.functionName !== "read") return undefined;
  const [readTarget, selector, segments] = decoded.args as unknown as [
    InputParam,
    Hex,
    readonly InputParam[],
  ];
  const sides = operandsOf(o.param) ?? segments;
  const codes = COMPARISONS.get(selector.toLowerCase());
  if (
    !codes ||
    sides.length !== 2 ||
    !isAddressWord(readTarget) ||
    BigInt(readTarget.paramData) !== BigInt(ctx.operators)
  )
    return undefined;
  const onLeft = carriesElement(sides[0]);
  if (onLeft === carriesElement(sides[1])) return undefined;
  const inner = sides[onLeft ? 0 : 1];
  const other = sides[onLeft ? 1 : 0];
  if (
    inner.fetcherType !== FETCHER_TYPE.StaticCall ||
    inner.constraints.length !== 0
  )
    return undefined;
  let bound: bigint | InputParam = other;
  if (
    other.fetcherType === FETCHER_TYPE.RawBytes &&
    other.constraints.length === 0
  ) {
    if (other.paramData.length !== 66) return undefined;
    bound = BigInt(other.paramData);
  }
  return { inner, cmp: codes[onLeft ? 0 : 1], bound };
}

/**
 * Compile a lambda argument (`@map!`, `@all!`, `@filter!`, …) into a
 * template.
 *
 * The lambda is a NAMED on-chain definition, taken by name with no
 * arguments: `def @big! [x!: number] bool @bool!($x! >= 100)` applied as
 * `@all!(caps @big!)`. The face supplies what the definition declares, as
 * precompiled marker operands, so each parameter substitutes wherever the
 * body names it — including more than once, which is how a body like
 * `@calc!($x * $x)` yields two windows.
 *
 * Returns the compiled operand alongside the template so callers can
 * enforce their own result category.
 */
export async function compileLambdaTemplate(
  ctx: CompileCtx,
  lambdaNode: Node | undefined,
  label: string,
  elementType = "uint256",
  arity = 1,
): Promise<LambdaTemplate & { operand: Scalar }> {
  const supplies =
    arity === 1
      ? "the face supplies the element"
      : "the face supplies the accumulator and the element";

  if (!lambdaNode || lambdaNode.type !== NodeType.HelperFunctionExpression) {
    throw new ErrorException(
      `${label} expects a named on-chain definition, e.g. ${DEF_EXAMPLE[arity] ?? DEF_EXAMPLE[1]}`,
    );
  }
  const lambda = lambdaNode as HelperFunctionNode;

  if (lambda.args.length > 0) {
    throw new ErrorException(
      `${label} takes the definition by NAME, with no arguments — ${supplies}. Write @${lambda.name} rather than @${lambda.name}(…)`,
    );
  }

  const def = lookupOnchainDef(ctx, lambda);
  if (!def) {
    throw new ErrorException(
      `${label} needs a \`def @name!\` definition, and @${lambda.name} is not one. Name the operation first: ${DEF_EXAMPLE[arity] ?? DEF_EXAMPLE[1]}`,
    );
  }

  const params = def.argDefs ?? [];
  requireLiveParameters(lambda.name, params);
  if (params.length !== arity) {
    throw new ErrorException(
      `${label} applies a definition of ${arity} parameter(s), and @${lambda.name} declares ${params.length} — ${supplies}`,
    );
  }

  // An outer element smuggled into this lambda's AST as a precompiled
  // marker would share the inner binder's global marker and stamp the
  // wrong windows. Reject before compile — never wrong offsets.
  if (astCapturesOuterElement(lambda)) {
    throw new ErrorException(
      `${label} captures the outer element inside a nested lambda — the element belongs to one binder, and capturing an enclosing one is unsupported`,
    );
  }

  // The face supplies the arguments the definition declares. Each is a
  // precompiled marker operand, so it lands wherever the body names the
  // corresponding parameter — including more than once. Two parameters
  // means a fold: the accumulator first, matching `f(acc, element)`.
  const supplied =
    arity === 2
      ? [
          operandNode(accumulatorOperand(elementType)),
          operandNode(elementOperand(elementType)),
        ]
      : [operandNode(elementOperand(elementType))];
  const synthetic: HelperFunctionNode = {
    ...lambda,
    args: supplied as never,
  };
  const o = await compileOnchainHelper(ctx, synthetic);
  return { ...extractLambdaTemplate(ctx, o, `${label} lambda`), operand: o };
}

/** {@link compileLambdaTemplate} with the boolean-result requirement of
 *  the fold predicates. */
export async function compilePredicateTemplate(
  ctx: CompileCtx,
  predNode: Node | undefined,
  label: string,
  elementType = "uint256",
): Promise<LambdaTemplate & { operand: Scalar }> {
  if (predNode && predNode.type === NodeType.HelperFunctionExpression) {
    // Surface the category error before the template-shape error: a
    // numeric lambda may well be a single call yet still not a predicate.
    const compiled = await compileLambdaTemplate(
      ctx,
      predNode,
      label,
      elementType,
    );
    if (
      isRuntimeValue(compiled.operand) &&
      kindOf(compiled.operand) !== "Bool"
    ) {
      throw new ErrorException(
        `${label} predicate must evaluate to a boolean, got a ${kindOf(compiled.operand)} value`,
      );
    }
    return compiled;
  }
  throw new ErrorException(
    `${label} expects a named on-chain definition returning bool, e.g. ${DEF_EXAMPLE[1]}`,
  );
}
