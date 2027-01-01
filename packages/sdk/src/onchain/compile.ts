import type { AbiFunction, AbiParameter, Hex } from "viem";
import {
  decodeAbiParameters,
  encodeAbiParameters,
  getAbiItem,
  getAddress,
  isAddress,
  isHex,
  keccak256,
  parseAbiItem,
  parseAbiParameters,
  stringToHex,
  toFunctionSelector,
} from "viem";
import { ErrorException, rethrowUnanswered } from "../errors";
import type { Module } from "../Module";
import type {
  Abi,
  Address,
  ArrayExpressionNode,
  CallExpressionNode,
  DestructureSlot,
  HelperFunctionNode,
  NamedArgNode,
  Node,
} from "../types";
import { BindingsSpace, NodeType } from "../types";
import { abiBindingKey, fetchAbi } from "../utils/abis";
import { isNum } from "../utils/args";
import {
  type ArithmeticToken,
  type ArithmeticTree,
  type CheckedRounding,
  checkedBinary,
  checkedInteger,
  checkedMod,
  checkedMulDiv,
  checkedNum,
  checkedRange,
  INT256_MAX,
  parseCheckedExpression,
  roundedExpressionParts,
} from "../utils/checkedArithmetic";
import {
  asNum,
  categoryOf,
  compareValues,
  everyListPair,
} from "../utils/compare";
import { encodeCalldata } from "../utils/encoders";
import { evaluateAll } from "../utils/evaluateAll";
import { rpow } from "../utils/fixed";
import { Num } from "../utils/Num";
import { stringValue } from "../utils/stringValue";
import { isTagged } from "../utils/value";
import { guardAbiInteger } from "./abi-guards";
import { COLLECTIONS_ADDRESS } from "./addresses";
import {
  arrayDimension,
  arrayEqualityParam,
  checkedArray,
  liveWordListEqualityParam,
  type TypedArrayArg,
  typedArrayArg,
  typedArrayFromOperand,
  typedArrayFromValue,
} from "./arrays";
import { boundRounding } from "./assert";
import { COLLECTION_SELECTORS } from "./collection-abi";
import {
  canonicalArgSpec,
  canonicalBytesParam,
  concatenateResolved,
} from "./collections";
import type { ArithOpName, CmpOpName, LogicOpName } from "./composition";
import {
  ARITH_FN,
  ARITH_SYMBOL,
  arithRejects,
  CMP_FN,
  CMP_SYMBOL,
  checkArith,
  checkCmp,
  checkLogic,
  isNumericCat,
  LOGIC_FN,
} from "./composition";
import type { ArgSpec } from "./construct";
import {
  buildCall,
  type CompiledCall,
  callParam,
  headWords,
  isDynamicParam,
} from "./construct";
import {
  CORE_ABI,
  encodeChain,
  encodeCond,
  encodeNav,
  encodeOpRead,
  encodePick,
  LEN_STEP,
  PAYLOAD_STEP,
} from "./core";
import {
  compileOnchainHelper,
  isBangHelperNode,
  setOperandCompiler,
} from "./dispatch";
import type { Constraint, InputParam } from "./erc8211";
import { constraint, rawParam, staticCallParam, toWord } from "./erc8211";
import { bytesPayloadParam, envelopeLenParam } from "./layout";
import {
  checkedWordParam,
  firstWordParam,
  registerUnchecked,
  wordLeaf,
  wordRange,
} from "./narrow-words";
import { operandNode, PRECOMPILED_OPERAND } from "./nodes";
import { OP_SELECTORS, opSelector } from "./operators";
import { isLiveArg } from "./reads";
import { sliceParam } from "./recipes";
import { interpretSmartValue, runtimeBinding, smartValueParam } from "./smart";
import { hasRuntimeValue, isRuntimeValue } from "./smart-types";
import type { Category, CompileCtx, Operand } from "./types";
import { constrainWord } from "./word-constraints";

// ---------------------------------------------------------------------------
//  Types
// ---------------------------------------------------------------------------

export type { ArithOpName, CmpOpName } from "./composition";
/** Re-exported from the construct layer (shared ABI shape rules). */
export { isDynamicParam } from "./construct";
/** Re-exported from the pure-types module and the composition table (the
 *  single source of truth for categories and operator acceptance). */
export type { Category, CompileCtx, CompileHints, Operand } from "./types";
export { operandNode, PRECOMPILED_OPERAND };

export function categoryFromAbiType(abiType: string): Category {
  if (/^uint\d*$/.test(abiType)) return "Uint";
  if (/^int\d*$/.test(abiType)) return "Int";
  if (abiType === "address") return "Address";
  if (abiType === "bool") return "Bool";
  if (abiType === "bytes32") return "Bytes32";
  if (abiType === "string") return "String";
  if (abiType === "bytes") return "Bytes";
  throw new ErrorException(
    `unsupported return type "${abiType}" for an assertion. Supported: uint*/int*, address, bool, bytes32, bytes, string`,
  );
}

/** A flattened `::` chain as the core's `chain` consumes it: `start`
 *  resolves to the first hop's target, `calls[i]` runs on the previous
 *  hop's first return word. */
export interface Chain {
  /** InputParam resolving to the first hop's target address. */
  start: InputParam;
  /** Set when `start` is a literal address (single-hop shortcut + ABI
   *  fetching for named hops). */
  startAddress?: Address;
  /** Plain abi.encodeCall entries, one per hop. */
  calls: Hex[];
  lastAbi: AbiFunction;
  /** Set once a hop with live arguments was folded into `start` as a
   *  `read` param — build-time address resolution stops there. */
  liveArgs?: boolean;
}

/** Express a chain as a single InputParam: a read-terminated chain's
 *  value is `start` itself, a one-hop chain rooted at a literal address is
 *  the call itself; anything longer routes through the core's `chain`. */
export function chainParam(ctx: CompileCtx, chain: Chain): InputParam {
  if (chain.calls.length === 0) {
    return chain.start;
  }
  if (chain.calls.length === 1 && chain.startAddress) {
    return staticCallParam(chain.startAddress, chain.calls[0]);
  }
  return staticCallParam(ctx.core, encodeChain(chain.start, chain.calls));
}

/** A lone dynamic output starts after its one-word head. Check the
 * original answer before a lens can replace that head with a new one.
 * Multiple outputs have their own layout, and extra returndata is fine. */
export function checkReturnOffset(
  ctx: CompileCtx,
  param: InputParam,
  outputs: readonly AbiParameter[],
): InputParam {
  return outputs.length === 1 && isDynamicParam(outputs[0])
    ? constrainWord(ctx, param, constraint("Eq", 32n))
    : param;
}

// ---------------------------------------------------------------------------
//  Operator composition primitives (core read splicing)
// ---------------------------------------------------------------------------

/** An Operations call composed from unresolved operands, as an InputParam:
 *  `read(operators, selector, args)` calldata at the CORE address — the
 *  core resolves each operand, splices the values after the selector and
 *  staticcalls the Operations contract. */
export function opReadParam(
  ctx: CompileCtx,
  selector: Hex,
  args: readonly InputParam[],
  constraints: Constraint[] = [],
): InputParam {
  const param = staticCallParam(
    ctx.core,
    encodeOpRead(
      COLLECTION_SELECTORS.has(selector)
        ? (ctx.collections ?? COLLECTIONS_ADDRESS)
        : ctx.operators,
      selector,
      args,
    ),
    constraints,
  );
  operands.set(param, args);
  return param;
}

const operands = new WeakMap<InputParam, readonly InputParam[]>();

/** What an operation was built from, with what is on record of each: its
 *  calldata does not say whether a first word was cut from a longer value. */
export const operandsOf = (
  param: InputParam,
): readonly InputParam[] | undefined => operands.get(param);

/** A constructed call against Operations (or Collections, by selector)
 *  on whichever core host {@link buildCall} chose. */
export function opCallParam(ctx: CompileCtx, call: CompiledCall): InputParam {
  const host = COLLECTION_SELECTORS.has(call.selector)
    ? (ctx.collections ?? COLLECTIONS_ADDRESS)
    : ctx.operators;
  return callParam(ctx, rawParam(toWord(BigInt(host))), call);
}

/** A binary word-operator call over two operands, picking the int256
 *  overload when `signed` and the operator has one. */
export function wordOpParam(
  ctx: CompileCtx,
  fn: string,
  signed: boolean,
  a: InputParam,
  b: InputParam,
): InputParam {
  return opReadParam(ctx, opSelector(fn, signed), [a, b]);
}

/** `hash(value)` — keccak256 of the DECODED payload of a string/bytes
 *  operand: the resolved envelope [0x20][len][payload] is spliced as the
 *  single `bytes` argument, so the digest covers the payload itself
 *  (keccak256 of the string bytes, not of the ABI envelope). */
export function hashParamOf(ctx: CompileCtx, value: InputParam): InputParam {
  return opReadParam(ctx, OP_SELECTORS.hash, [value]);
}

/** `parseUint(bytes)` over a spliced live string return — the bridge from
 *  decimal string values into arithmetic (the digest of a version
 *  segment, a numeric symbol suffix, ...). */
export function parseUintParamOf(
  ctx: CompileCtx,
  value: InputParam,
): InputParam {
  return opReadParam(ctx, OP_SELECTORS.parseUint, [value]);
}

/** `byteLen(value)` — the DECODED byte length of a string/bytes operand
 *  (its envelope spliced as the single `bytes` argument). */
export function byteLenParamOf(ctx: CompileCtx, value: InputParam): InputParam {
  return opReadParam(ctx, OP_SELECTORS.byteLen, [value]);
}

// ---------------------------------------------------------------------------
//  Const operands
// ---------------------------------------------------------------------------

/** Return a folded operand to the interpreter without guessing its type from
 * its spelling or sign. The ABI encoder still sees the declared kind. */
export function constantValue({
  cat,
  value,
}: Extract<Operand, { kind: "const" }>) {
  if (typeof value === "string") return stringValue(cat, value);
  return value instanceof Num ? value.withSigned(cat === "Int") : value;
}

export function constOperand(value: unknown): Operand {
  return knownOperand(value, true);
}

function knownOperand(
  value: unknown,
  strictAddress = false,
): Extract<Operand, { kind: "const" }> {
  // Read targets and call arguments retain checksum validation. Comparisons
  // accept any case, just as categoryOf does for the interpreter.
  const cat = categoryOf(value);
  if (strictAddress && cat === "Address" && !isAddress(String(value)))
    return { kind: "const", cat: "Bytes", value: String(value) };
  if (!cat)
    throw new ErrorException(
      `cannot use a value of type ${typeof value} in an assertion expression`,
    );
  if (cat === "Bool") return { kind: "const", cat, value: value === true };
  if (isNumericCat(cat)) return { kind: "const", cat, value: asNum(value)! };
  return {
    kind: "const",
    cat,
    value: cat === "Address" ? getAddress(String(value)) : String(value),
  };
}

/**
 * How a fractional constant resolves to its word.
 *
 * `exact` is the default and the only safe choice inside arithmetic: there
 * is no integer answer to `x + 0.5`, so it errors. A comparison against an
 * integer-valued operand DOES have an exact integer form, because rounding
 * the bound in the direction the predicate points preserves the predicate
 * (`x >= 0.5` ⟺ `x >= 1`); those callers pass `floor`/`ceil`.
 */
export type ConstRounding = "exact" | "floor" | "ceil";

export function constBigInt(
  o: Operand & { kind: "const" },
  rounding: ConstRounding = "exact",
): bigint {
  const v = o.value;
  if (typeof v === "boolean") return v ? 1n : 0n;
  if (v instanceof Num || isNum(v)) {
    const num = v instanceof Num ? v : Num(v as any);
    if (num.unit % num.den !== 0n) {
      if (rounding !== "exact") {
        const word = num.mul(Num(num.unit));
        return rounding === "floor" ? word.floorBigInt() : word.ceilBigInt();
      }
      throw new ErrorException(
        "on-chain values are integers — scale fractional amounts to base units (e.g. wei) first",
      );
    }
    return num.toScaledBigInt();
  }
  if (typeof v === "string" && isHex(v)) return BigInt(v);
  if (typeof v === "string" && isAddress(v)) return BigInt(getAddress(v));
  throw new ErrorException(
    `cannot use a ${o.cat} value as a number in an assertion expression`,
  );
}

/** Materialize an operand as an InputParam for an operator slot reading a
 *  raw 32-byte word. Live params pass through untouched — bool returns are
 *  0/1 words and signed returns are two's-complement words, so no
 *  conversion is ever needed; constants become RAW_BYTES literal words
 *  with negative values encoded as their two's-complement word. */
export function materializeWord(_ctx: CompileCtx, o: Operand): InputParam {
  if (o.kind === "call") return o.param;
  return rawParam(toWord(constBigInt(o)));
}

/** {@link materializeWord} for an operation that may be signed. An unsigned
 *  value has to fit int256 there, or its word would read as a negative number:
 *  a constant is refused now, and a live one fails when it is resolved, through
 *  a checked addition that keeps the arithmetic Panic(0x11). */
export function operandWord(
  ctx: CompileCtx,
  o: Operand,
  signed: boolean,
): InputParam {
  const p = materializeWord(ctx, o);
  if (!signed || o.cat !== "Uint") return p;
  if (o.kind === "const") {
    checkedRange(constBigInt(o), true);
    return p;
  }
  const max = rawParam(toWord(INT256_MAX));
  const overflow = wordOpParam(ctx, "add", true, max, rawParam(toWord(1n)));
  return staticCallParam(
    ctx.core,
    encodeCond(wordOpParam(ctx, "le", false, p, max), p, overflow),
  );
}

/** Beside a signed number, a known one that is not negative is signed too:
 *  `@ifElse!($ok ? $vault::!{pnl()(int256)} : 0)`. */
export function signedAlike(a: Operand, b: Operand): [Operand, Operand] {
  const beside = (one: Operand, other: Operand): Operand =>
    one.kind === "const" &&
    one.cat === "Uint" &&
    other.cat === "Int" &&
    constBigInt(one) <= INT256_MAX
      ? { ...one, cat: "Int" }
      : one;
  return [beside(a, b), beside(b, a)];
}

/** Whether two operands can stand in for one another as branches of a
 *  merge point (`orElse`'s fallback, `cond`'s then/else): both travel as
 *  raw words through the core and the judge compares whichever one
 *  resolved, so a branch of a different category would be compared as if
 *  it were the other. Signed and unsigned are the one pair that shares an
 *  encoding: a word is a word, and the int256 overloads read it
 *  two-complement either way. */
export function branchCompatible(a: Category, b: Category): boolean {
  const numeric = (c: Category) => c === "Uint" || c === "Int";
  return a === b || (numeric(a) && numeric(b));
}

/** Materialize an operand as a bool-word InputParam. */
function materializeBool(_ctx: CompileCtx, o: Operand): InputParam {
  if (o.kind === "call") {
    if (o.cat !== "Bool") {
      throw new ErrorException(
        `expected a boolean operand, got a ${o.cat} value — compare it first (e.g. \`x > 0\`)`,
      );
    }
    return o.param;
  }
  if (o.cat !== "Bool") {
    throw new ErrorException(
      `expected a boolean operand, got a ${o.cat} constant`,
    );
  }
  // A 0/1 raw word decodes as bool.
  return rawParam(toWord(o.value === true ? 1n : 0n));
}

// ---------------------------------------------------------------------------
//  Call expressions (`target::method(args)` and `::`-chains)
// ---------------------------------------------------------------------------

function flattenCallNodes(node: CallExpressionNode): {
  hops: CallExpressionNode[];
  rootTarget: Node;
} {
  const hops: CallExpressionNode[] = [];
  let cur: Node = node;
  while (cur.type === NodeType.CallExpression) {
    hops.unshift(cur as CallExpressionNode);
    cur = (cur as CallExpressionNode).target as Node;
  }
  return { hops, rootTarget: cur };
}

const CHAIN_RESOLVE_ERROR =
  "could not resolve an intermediate chain target at build time to fetch its ABI — use the inline form ::{method(argTypes)(returnType)} for chained calls";

/** Resolve the address a chain prefix returns, via a build-time eth_call.
 *  Only needed to fetch the ABI of a named (non-inline) later hop. A prefix
 *  carrying live arguments (a read param) cannot be resolved at build
 *  time — the core evaluating it is a judge-time dependency. */
async function resolveChainAddress(
  ctx: CompileCtx,
  start: InputParam,
  startAddress: Address | undefined,
  calls: Hex[],
  liveArgs: boolean | undefined,
): Promise<Address> {
  if (liveArgs) {
    throw new ErrorException(CHAIN_RESOLVE_ERROR);
  }
  const client = await ctx.module.getClient();

  const callWord0 = async (to: Address, data: Hex): Promise<Address> => {
    let result: Hex | undefined;
    try {
      ({ data: result } = await client.call({ to, data }));
    } catch (err) {
      rethrowUnanswered(err);
      result = undefined;
    }
    if (!result || result.length < 2 + 64) {
      throw new ErrorException(CHAIN_RESOLVE_ERROR);
    }
    const word = result.slice(2, 2 + 64);
    if (!word.startsWith("0".repeat(24))) {
      throw new ErrorException(CHAIN_RESOLVE_ERROR);
    }
    return getAddress(`0x${word.slice(24)}`);
  };

  let addr: Address;
  if (startAddress) {
    addr = startAddress;
  } else if (start.fetcherType === 1) {
    // STATIC_CALL start: run the wrapped prefix expression off-chain.
    const [to, data] = decodeAbiParameters(
      [{ type: "address" }, { type: "bytes" }],
      start.paramData,
    ) as [Address, Hex];
    addr = await callWord0(to, data);
  } else {
    // RAW_BYTES start carrying the address word.
    addr = getAddress(`0x${start.paramData.slice(2 + 24, 2 + 64)}`);
  }
  for (const call of calls) {
    addr = await callWord0(addr, call);
  }
  return addr;
}

async function hopAbi(
  ctx: CompileCtx,
  hop: CallExpressionNode,
  chain: Pick<Chain, "start" | "startAddress" | "calls" | "liveArgs">,
): Promise<AbiFunction> {
  if (hop.inputTypes && hop.outputTypes) {
    const sig = `function ${hop.method}${hop.inputTypes} view returns ${hop.outputTypes}`;
    return parseAbiItem(sig) as AbiFunction;
  }
  const addr =
    chain.calls.length === 0 && chain.startAddress
      ? chain.startAddress
      : await resolveChainAddress(
          ctx,
          chain.start,
          chain.startAddress,
          chain.calls,
          chain.liveArgs,
        );
  return loadFunctionAbi(ctx.module, addr, hop.method);
}

/** Compile an argument node list into ArgSpecs, turning nested `::` calls
 *  and `!` helpers into live params and interpreting everything else at
 *  build time. Shared by plain hop compilation and `::!` read hops. */
export async function compileArgSpecs(
  ctx: CompileCtx,
  argNodes: readonly Node[],
  fnAbi: AbiFunction,
  method: string,
): Promise<ArgSpec[]> {
  if (argNodes.length !== fnAbi.inputs.length) {
    throw new ErrorException(
      `${method} expects ${fnAbi.inputs.length} argument(s), got ${argNodes.length}`,
    );
  }
  const specs: ArgSpec[] = [];
  for (let i = 0; i < argNodes.length; i++) {
    const arg = argNodes[i];
    const input = fnAbi.inputs[i];
    const bound = runtimeBinding(ctx, arg);
    if (bound) {
      specs.push(
        canonicalArgSpec(ctx, input, smartValueParam(ctx, input, bound)),
      );
    } else if (
      (arg.type === NodeType.ArrayExpression ||
        arg.type === NodeType.DestructurePattern) &&
      ctx.interpreters.batchContext?.smart
    ) {
      const value = await interpretSmartValue(ctx, arg);
      specs.push(
        hasRuntimeValue(value)
          ? canonicalArgSpec(ctx, input, smartValueParam(ctx, input, value))
          : { kind: "value", value },
      );
    } else if (arg.type === NodeType.CallExpression) {
      specs.push(
        await compileLiveCallArg(ctx, arg as CallExpressionNode, input, method),
      );
    } else if (isBangHelperNode(arg)) {
      specs.push(await compileLiveHelperArg(ctx, arg, input, method));
    } else {
      specs.push({
        kind: "value",
        value: (await ctx.interpreters.interpretNode(arg)) as never,
      });
    }
  }
  return specs;
}

/** A compiled hop: plain fixed calldata, or — when any argument is live —
 *  a read construction the chain folds into its `start`. */
type CompiledHop =
  | { kind: "plain"; data: Hex }
  | { kind: "read"; call: CompiledCall };

/** Compile a hop's argument list. With every argument constant the hop
 *  is plain calldata staticcalled from the chain so far (a fixed address
 *  or an earlier read's value); any live argument turns it into a read
 *  construction that splices the argument at assertion time. */
async function compileHopArgs(
  ctx: CompileCtx,
  hop: CallExpressionNode,
  fnAbi: AbiFunction,
): Promise<CompiledHop> {
  if (!hop.args.some((arg) => isLiveArg(ctx, arg))) {
    if (hop.args.length !== fnAbi.inputs.length) {
      throw new ErrorException(
        `${hop.method} expects ${fnAbi.inputs.length} argument(s), got ${hop.args.length}`,
      );
    }
    const argVals = await ctx.interpreters.interpretNodes(hop.args);
    return { kind: "plain", data: encodeCalldata(fnAbi, argVals) };
  }
  const specs = await compileArgSpecs(ctx, hop.args, fnAbi, hop.method);
  return { kind: "read", call: buildCall(ctx, fnAbi, specs) };
}

/** Fold a read hop into a chain: the accumulated prefix becomes the
 *  read's target param and the chain restarts from the read value. */
function readParam(
  ctx: CompileCtx,
  chain: Chain,
  call: CompiledCall,
): InputParam {
  return callParam(ctx, chainParam(ctx, chain), call);
}

/** Compile a `::` call expression (possibly chained) into a Chain. */
export async function compileChain(
  ctx: CompileCtx,
  node: CallExpressionNode,
  opts: {
    /** Accept a void LAST hop. A revert probe's call has no value to
     *  assert on — reverting is the point — and revert-guard functions
     *  typically return nothing. Mid-chain hops still need values. */
    voidTail?: boolean;
  } = {},
): Promise<Chain> {
  const { hops, rootTarget } = flattenCallNodes(node);

  // A plain `::` hop is a build-time call: the interpreter eth_calls it
  // while the script builds. An on-chain expression is judged later, so
  // every hop of it must be a `::!` read — the marker is what says the
  // value is fetched at assertion time rather than frozen into calldata.
  const plain = hops.find((hop) => !hop.bang);
  if (plain) {
    throw new ErrorException(
      `${plain.method}() is a build-time \`::\` call and cannot be read on-chain; write \`::!{${plain.method}(argTypes)(returnTypes) args…}\` so it is read at assertion time`,
    );
  }

  let startAddress: Address | undefined;
  let start: InputParam;

  // The head may be any operand (a bang helper, a variable, a literal),
  // not just an address. A constant head is the fixed start of the chain;
  // a live head is spliced as the read target word — the core still
  // requires it to resolve to a clean address word (InvalidAddressWord
  // otherwise); the win is computed heads like
  // `@bytes!($reg::!{packedPool()(uint256)} ">>" 96)::!{fee()(uint24)}`.
  const head = await compileOperand(ctx, rootTarget);
  if (head.kind === "const") {
    if (head.cat !== "Address") {
      throw new ErrorException(
        `a ::! read target must resolve to an address, got ${String(head.value)}`,
      );
    }
    startAddress = getAddress(head.value as string);
    start = rawParam(toWord(BigInt(startAddress)));
  } else {
    start = head.param;
  }

  let calls: Hex[] = [];
  let lastAbi: AbiFunction | undefined;
  let liveArgs = false;

  for (let i = 0; i < hops.length; i++) {
    const hop = hops[i];
    const last = i === hops.length - 1;
    // The next hop reads from THIS hop's value, so it must be a single
    // word (any single-word value is acceptable — the core enforces the
    // clean address word on-chain).
    const nextBang = hops[i + 1]?.bang === true;
    if (hop.bang && !(hop.inputTypes && hop.outputTypes)) {
      throw new ErrorException(
        "a ::! hop requires the inline ABI form ::!{method(argTypes)(returnTypes) args}",
      );
    }
    const fnAbi = await hopAbi(ctx, hop, {
      start,
      startAddress,
      calls,
      liveArgs,
    });
    if (
      (!fnAbi.outputs || fnAbi.outputs.length === 0) &&
      !(opts.voidTail && last)
    ) {
      throw new ErrorException(
        `${hop.method} has no return value to assert on`,
      );
    }

    if (!last && hop.returnDestructure) {
      // A mid-chain lens: select the next hop's address from this hop's
      // return, wrapping the chain so far in pick (raw word) or nav
      // (typed navigation) and continuing from the wrapped expression.
      const hopPath = lensPath(hop.returnDestructure);
      const { terminal, resolved } = walkNavPath(
        fnAbi.outputs,
        hopPath,
        hop.method,
      );
      if (
        nextBang
          ? !SINGLE_WORD_ABI.test(terminal.type)
          : terminal.type !== "address"
      ) {
        throw new ErrorException(
          nextBang
            ? `a ::! read target must be a single-word value; the lens on ${hop.method} selects ${terminal.type.startsWith("tuple") ? "a struct" : terminal.type}`
            : `a chained call must continue on an address; the lens on ${hop.method} selects ${terminal.type.startsWith("tuple") ? "a struct" : terminal.type}`,
        );
      }
      const compiled = await compileHopArgs(ctx, hop, fnAbi);
      let prefix: InputParam;
      if (compiled.kind === "read") {
        prefix = readParam(
          ctx,
          { start, startAddress, calls, lastAbi: fnAbi },
          compiled.call,
        );
        liveArgs = true;
      } else {
        calls.push(compiled.data);
        prefix = chainParam(ctx, {
          start,
          startAddress,
          calls,
          lastAbi: fnAbi,
        });
      }
      prefix = checkReturnOffset(ctx, prefix, fnAbi.outputs);
      const data = pickableIndex(fnAbi.outputs, resolved)
        ? encodePick(prefix, BigInt(resolved[0]))
        : encodeNav(
            prefix,
            formatReturnTuple(fnAbi.outputs),
            resolved.map(BigInt),
          );
      start = staticCallParam(ctx.core, data);
      startAddress = undefined;
      calls = [];
      lastAbi = fnAbi;
      continue;
    }
    if (!last) {
      if (nextBang) {
        if (
          fnAbi.outputs.length !== 1 ||
          !SINGLE_WORD_ABI.test(fnAbi.outputs[0].type)
        ) {
          throw new ErrorException(
            `a ::! read target must be a single-word value, or select one with a lens (e.g. ${hop.method}(...)[_ $ _]); ${hop.method} returns (${fnAbi.outputs.map((o) => o.type).join(", ")})`,
          );
        }
      } else if (
        fnAbi.outputs.length !== 1 ||
        fnAbi.outputs[0].type !== "address"
      ) {
        throw new ErrorException(
          `every chained call except the last must return a single address, or select one with a lens (e.g. ${hop.method}(...)[_ $ _]); ${hop.method} returns (${fnAbi.outputs.map((o) => o.type).join(", ")})`,
        );
      }
    }
    const compiled = await compileHopArgs(ctx, hop, fnAbi);
    if (compiled.kind === "read") {
      // The read value replaces the chain so far: it resolves this hop's
      // return, and (mid-chain) its first word is the next hop's target.
      start = readParam(
        ctx,
        { start, startAddress, calls, lastAbi: fnAbi },
        compiled.call,
      );
      startAddress = undefined;
      calls = [];
      liveArgs = true;
    } else {
      calls.push(compiled.data);
    }
    lastAbi = fnAbi;
  }

  return { start, startAddress, calls, lastAbi: lastAbi!, liveArgs };
}

/** Resolve a return-destructure lens into a navigation path: one index per
 *  nesting level. `[_ $ _]` = [1]; `[[_ $]]` = [0, 1] (element 1 of return
 *  value 0); `[[_ _ _ [_ $]]]` = [0, 3, 1]. Exactly one `$` overall.
 *  A `...` rest marker anchors the slots after it from the end, yielding
 *  negative indices: `[... $ _]` = [-2]; `[[... $]]` = [0, -1]. Fixed-arity
 *  levels resolve them to positive positions at build time; dynamic arrays
 *  keep them negative for on-chain from-the-end resolution. */
export function lensPath(slots: unknown[]): number[] {
  let path: number[] | undefined;
  const walk = (level: unknown[], prefix: number[]): void => {
    const restAt = level.indexOf("...");
    if (restAt !== -1 && level.indexOf("...", restAt + 1) !== -1) {
      throw new ErrorException(
        "an assertion lens can contain at most one ... per nesting level",
      );
    }
    for (let i = 0; i < level.length; i++) {
      const slot = level[i];
      if (slot === "...") continue;
      // Slots after a rest marker are end-anchored (negative index).
      const index = restAt !== -1 && i > restAt ? i - level.length : i;
      if (slot === "$") {
        if (path !== undefined) {
          throw new ErrorException(
            "an assertion lens must contain exactly one $ to select a value",
          );
        }
        path = [...prefix, index];
      } else if (Array.isArray(slot)) {
        walk(slot, [...prefix, index]);
      }
    }
  };
  walk(slots, []);
  if (path === undefined) {
    throw new ErrorException(
      "an assertion lens must contain a $ to select the return value",
    );
  }
  return path;
}

/** Apply a return-lens to an already-DECODED value: the off-chain twin of
 *  {@link lensSelectData}. Walks the path {@link lensPath} computes, with
 *  end-anchored (negative) indices resolved against the actual lengths —
 *  so `[... $]` selects the same element the on-chain `nav` selects. A
 *  single non-tuple value counts as a one-slot tuple, matching how a
 *  single-return call decodes. */
export function applyValueLens(
  value: unknown,
  slots: DestructureSlot[],
): unknown {
  const path = lensPath(slots);
  let current: unknown = Array.isArray(value) ? value : [value];
  for (const index of path) {
    if (!Array.isArray(current)) {
      throw new ErrorException(
        "a lens descends into a value that is not a tuple or array",
      );
    }
    const pos = index < 0 ? current.length + index : index;
    if (pos < 0 || pos >= current.length) {
      throw new ErrorException(
        `lens index ${index} out of bounds (length ${current.length})`,
      );
    }
    current = current[pos];
  }
  return current;
}

/** Reinterpret a `[_ $]` argument as lens slots. The grammar parses it as
 *  an array literal whose elements arrive as `_`, `$`, `...` (barewords in
 *  raw nodes, plain strings once evaluated) and nested arrays — anything
 *  else is not a lens. Helper nodes cannot carry a return-lens, so faces
 *  that take one accept it as an ordinary argument and funnel it through
 *  here. `context` names the selection in the missing-lens message. */
export function lensSlots(value: unknown, context: string): DestructureSlot[] {
  const elements = Array.isArray(value)
    ? value
    : (value as Node)?.type === NodeType.ArrayExpression
      ? ((value as any).elements as unknown[])
      : undefined;
  if (!elements) {
    throw new ErrorException(`expected a [_ $] lens ${context}`);
  }
  return elements.map((el): DestructureSlot => {
    if (Array.isArray(el) || (el as Node)?.type === NodeType.ArrayExpression) {
      return lensSlots(el, context);
    }
    const word =
      typeof el === "string" || (isTagged(el) && el.kind === "Text")
        ? String(el)
        : (el as Node)?.type === NodeType.Bareword
          ? String((el as any).value)
          : undefined;
    if (word === "_") return null;
    if (word === "$" || word === "...") return word;
    throw new ErrorException(
      "a value lens can only contain `$` (take), `_` (skip), `...` (rest) and nested `[ ]`",
    );
  });
}

const SINGLE_WORD_ABI = /^(u?int\d*|address|bool|bytes32)$/;
const ARRAY_SUFFIX = /\[(\d*)\]$/;

/** Formats ABI output parameters as the parenthesized return-tuple
 *  descriptor `nav`'s typed mode consumes, structs written as
 *  parenthesized tuples: "((address,uint256)[],address)". */
export function formatReturnTuple(outputs: readonly AbiParameter[]): string {
  return `(${outputs.map(formatParamType).join(",")})`;
}

export function formatParamType(p: AbiParameter): string {
  if (p.type.startsWith("tuple")) {
    const components =
      (p as { components?: readonly AbiParameter[] }).components ?? [];
    return `(${components.map(formatParamType).join(",")})${p.type.slice(5)}`;
  }
  return p.type;
}

/** Whether a single-level lens selection can compile to the cheaper raw
 *  `pick`: every output before the selection occupies exactly one head
 *  word (single-word static value, or the offset word of a dynamic value)
 *  and the selection itself is a single-word static value. */
function pickableIndex(
  outputs: readonly AbiParameter[],
  resolved: number[],
): boolean {
  if (resolved.length !== 1 || resolved[0] < 0) return false;
  const index = resolved[0];
  if (!SINGLE_WORD_ABI.test(outputs[index]?.type ?? "")) return false;
  for (let j = 0; j < index; j++) {
    const t = outputs[j].type;
    const singleHead =
      SINGLE_WORD_ABI.test(t) ||
      t === "string" ||
      t === "bytes" ||
      /\[\]$/.test(t);
    if (!singleHead) return false;
  }
  return true;
}

/** Walks the ABI type tree along a lens path, validating every step the
 *  core will take at execution time. Returns the terminal type and
 *  the resolved path: negative (end-anchored) indices are converted to
 *  positive positions wherever the arity is known at build time (tuples,
 *  fixed arrays, the top-level return values); dynamic arrays keep them
 *  negative for the core's on-chain from-the-end resolution. */
export function walkNavPath(
  outputs: readonly AbiParameter[],
  path: number[],
  method: string,
): { terminal: AbiParameter; resolved: number[] } {
  let current = { type: "tuple", components: outputs } as AbiParameter;
  const resolved: number[] = [];
  for (const index of path) {
    const suffix = current.type.match(ARRAY_SUFFIX);
    if (suffix) {
      if (suffix[1] === "") {
        // Dynamic array: length is unknown at build time; the core
        // resolves negative indices (and bounds-checks) on-chain.
        resolved.push(index);
      } else {
        const n = Number(suffix[1]);
        const pos = index < 0 ? n + index : index;
        if (pos < 0 || pos >= n) {
          throw new ErrorException(
            `index ${index} is out of range for the ${current.type} value in ${method}`,
          );
        }
        resolved.push(pos);
      }
      current = {
        ...current,
        type: current.type.slice(0, -suffix[0].length),
      } as AbiParameter;
    } else if (current.type === "tuple") {
      const components =
        (current as { components?: readonly AbiParameter[] }).components ?? [];
      const pos = index < 0 ? components.length + index : index;
      if (pos < 0 || pos >= components.length) {
        throw new ErrorException(
          `component index ${index} is out of range (${components.length} value(s)) in ${method}`,
        );
      }
      resolved.push(pos);
      current = components[pos];
    } else {
      throw new ErrorException(
        `cannot select into a ${current.type} value of ${method} — the lens indexes tuples (structs) and arrays`,
      );
    }
  }
  return { terminal: current, resolved };
}

/** Input guard for legacy dynamic helpers: string, bytes, or a dynamic
 * array of static elements. Whole-value lenses in lensSelectData also
 * support static composites and dynamically encoded element types. */
function checkNavigableDynamic(
  terminal: AbiParameter,
  method: string,
  context: string,
): void {
  const suffix = terminal.type.match(ARRAY_SUFFIX);
  const isDynArray = suffix?.[1] === "";
  if (!isDynArray && terminal.type !== "string" && terminal.type !== "bytes") {
    throw new ErrorException(
      `${context} must select a single value; the selection in ${method} is ${terminal.type.startsWith("tuple") ? "a struct" : terminal.type}`,
    );
  }
  if (isDynArray) {
    const element = {
      ...terminal,
      type: terminal.type.slice(0, -2),
    } as AbiParameter;
    if (isDynamicParam(element)) {
      throw new ErrorException(
        `${context} can select arrays of static elements only; ${terminal.type} elements are dynamic`,
      );
    }
  }
}

/**
 * The one word a read face judges, out of `base`'s returndata encoding
 * `outputs`: head word `pickWord` through a core `pick` (word 0 when
 * absent). A word that holds a narrow value
 * (`uint8`, `address`) is read through `nav` instead, which checks it for
 * its declared type; the raw read stays on record for a caller that
 * judges it within the type's range.
 */
export function returnWordParam(
  ctx: { core: Address },
  base: InputParam,
  outputs: readonly AbiParameter[],
  pickWord?: bigint,
): InputParam {
  const leaf = wordLeaf(outputs, pickWord ?? 0n);
  const narrow = leaf && wordRange(leaf.type);
  if (pickWord === undefined && !narrow) return firstWordParam(ctx, base);
  const raw =
    pickWord === undefined
      ? base
      : staticCallParam(ctx.core, encodePick(base, pickWord));
  if (!narrow) return raw;
  return checkedWordParam(
    ctx.core,
    base,
    formatReturnTuple(outputs),
    leaf.path,
    leaf.type,
    raw,
  );
}

/** Fold a lens selection over a resolved value into the core calldata
 *  that extracts it: raw `pick` when the target word position is static
 *  and its type admits every word, typed `nav` otherwise, so a narrow
 *  word (`uint8`, `address`) is range-checked for its declared type.
 *  `raw` is the unchecked `pick` of such a word, for a caller that judges
 *  it within the type's range itself. `outputs` describes the
 *  value's ABI shape — a call's return tuple, or an error's arguments
 *  once `revertData` has stripped the selector. Every ABI terminal is
 *  representable, including static arrays and tuples; each consumer
 *  checks its own accepted types. */
export function lensSelectData(
  base: InputParam,
  outputs: readonly AbiParameter[],
  slots: unknown[],
  context: string,
): { data: Hex; terminal: AbiParameter; raw?: Hex } {
  const path = lensPath(slots);
  const { terminal, resolved } = walkNavPath(outputs, path, context);
  const nav = encodeNav(base, formatReturnTuple(outputs), resolved.map(BigInt));
  if (SINGLE_WORD_ABI.test(terminal.type) && pickableIndex(outputs, resolved)) {
    const pick = encodePick(base, BigInt(resolved[0]));
    return wordRange(terminal.type)
      ? { data: nav, terminal, raw: pick }
      : { data: pick, terminal };
  }
  return { data: nav, terminal };
}

/**
 * Compile a call expression into the InputParam that resolves its value,
 * folding a destructure lens into `pick` (raw word, when the target word
 * position is static) or `nav` (typed navigation) around the chain. The
 * terminal is what the resolved bytes decode as: the complete canonical ABI
 * value, including static composites without a dynamic envelope.
 */
export async function compileCallValue(
  ctx: CompileCtx,
  node: CallExpressionNode,
  groupOutputs = false,
): Promise<{ param: InputParam; terminal: AbiParameter }> {
  const chain = await compileChain(ctx, node);
  const outputs = chain.lastAbi.outputs!;
  const base = checkReturnOffset(ctx, chainParam(ctx, chain), outputs);

  if (!node.returnDestructure) {
    if (outputs.length > 1) {
      if (groupOutputs) {
        // A return tuple is already its ABI body. Only a dynamic tuple
        // needs a new outer offset when carried as a single value.
        const terminal = { type: "tuple", components: outputs } as const;
        const param = isDynamicParam(terminal)
          ? concatenateResolved(ctx, [rawParam(toWord(32n)), base])
          : base;
        return { param, terminal };
      }
      throw new ErrorException(
        `${node.method} returns multiple values; use a destructure lens to select one, e.g. \`${node.method}(...)[_ $ _]\``,
      );
    }
    // A single return value: the returndata is the value's encoding (word
    // or envelope). A word is the first one, whatever else the contract
    // answers, and a narrow one must still prove in range.
    const terminal = outputs[0];
    if (wordRange(terminal.type) || SINGLE_WORD_ABI.test(terminal.type))
      return { param: returnWordParam(ctx, base, outputs), terminal };
    // A fixed-size list or tuple goes into calldata as it is, so it is cut to
    // the words it declares. A dynamic value carries its own length.
    if (!isDynamicParam(terminal))
      return {
        param: staticCallParam(
          ctx.core,
          encodeNav(base, `(${formatParamType(terminal)})`, [0n]),
        ),
        terminal,
      };
    return { param: base, terminal };
  }

  const { data, terminal, raw } = lensSelectData(
    base,
    outputs,
    node.returnDestructure,
    node.method,
  );
  const param = staticCallParam(ctx.core, data);
  if (raw)
    registerUnchecked(param, staticCallParam(ctx.core, raw), terminal.type);
  return { param, terminal };
}

// ---------------------------------------------------------------------------
//  Nested live call arguments
// ---------------------------------------------------------------------------

function wordTypesCompatible(declared: string, actual: string): boolean {
  const integer = (type: string) => /^u?int\d*$/.test(type);
  // An integer of the other sign is checked when it runs, by its value.
  return (
    categoryFromAbiType(declared) === categoryFromAbiType(actual) ||
    (integer(declared) && integer(actual))
  );
}

/** Compile a nested `::` call used as a call ARGUMENT into a live segment:
 *  single-word selections contribute a 32-byte word segment; dynamic
 *  selections (via `nav`) contribute their variable-size envelope. */
async function compileLiveCallArg(
  ctx: CompileCtx,
  node: CallExpressionNode,
  input: AbiParameter,
  method: string,
): Promise<ArgSpec> {
  const { param, terminal } = await compileCallValue(ctx, node);
  if (SINGLE_WORD_ABI.test(terminal.type)) {
    if (!wordTypesCompatible(input.type, terminal.type)) {
      throw new ErrorException(
        `the nested call ${node.method} resolves a ${terminal.type} value, but parameter ${input.name ?? ""} of ${method} is ${input.type}`,
      );
    }
    return {
      kind: "word",
      param: guardAbiInteger(
        ctx,
        param,
        categoryFromAbiType(terminal.type),
        input.type,
      ),
    };
  }
  if (formatParamType(terminal) !== formatParamType(input)) {
    throw new ErrorException(
      `the nested call ${node.method} resolves a ${formatParamType(terminal)} value, but parameter ${input.name ?? ""} of ${method} is ${formatParamType(input)} — adjust the lens to select a matching value`,
    );
  }
  return canonicalArgSpec(ctx, terminal, param);
}

/**
 * The padded payload size of a dynamic selection's resolved envelope, when
 * the shape makes it derivable — which is what lets a LATER argument's
 * offset be computed from this one.
 *
 * `bytes`/`string` round their byte length up to whole words. An array of
 * static elements is its element count times the element's head footprint.
 * Anything whose size depends on its own contents (a dynamic tuple, an
 * array of dynamic elements) has no derivation, so it stays last.
 */
function _dynPayloadSize(
  ctx: CompileCtx,
  param: InputParam,
  terminal: AbiParameter,
): bigint | InputParam | undefined {
  if (terminal.type === "bytes" || terminal.type === "string") {
    return bytesPayloadParam(ctx, param);
  }
  const suffix = terminal.type.match(/\[(\d*)\]$/);
  if (suffix && suffix[1] === "") {
    const element = {
      ...terminal,
      type: terminal.type.slice(0, -suffix[0].length),
    } as AbiParameter;
    if (isDynamicParam(element)) return undefined;
    // [count][elements…] — the count word is part of the envelope head, so
    // the payload is the elements alone.
    const words = headWords(element);
    return wordOpParam(
      ctx,
      "mul",
      false,
      envelopeLenParam(ctx, param),
      rawParam(toWord(32n * BigInt(words))),
    );
  }
  return undefined;
}

/** Compile a `!` helper used as a call ARGUMENT into a live word segment
 *  (folding to a constant when the helper does). */
async function compileLiveHelperArg(
  ctx: CompileCtx,
  node: HelperFunctionNode,
  input: AbiParameter,
  _method: string,
): Promise<ArgSpec> {
  const o = await compileOnchainHelper(ctx, node);
  if (o.kind === "const") {
    return { kind: "value", value: constantValue(o) };
  }
  if (o.collection) {
    const array = await typedArrayArg(ctx, node, node.name);
    const actual = {
      ...array.element,
      type: `${array.element.type}[]`,
    } as AbiParameter;
    if (formatParamType(actual) !== formatParamType(input))
      throw new ErrorException(
        `@${node.name} returns ${formatParamType(actual)}, expected ${formatParamType(input)}`,
      );
    return canonicalArgSpec(ctx, input, array.param);
  }
  // An integer goes into any other, and is checked if it may not fit.
  const integers =
    /^u?int\d*$/.test(o.abiType?.type ?? "") && /^u?int\d*$/.test(input.type);
  if (o.abiType && !integers) {
    if (formatParamType(o.abiType) !== formatParamType(input))
      throw new ErrorException(
        `@${node.name} returns ${formatParamType(o.abiType)}, expected ${formatParamType(input)}`,
      );
    return canonicalArgSpec(ctx, input, o.param);
  }
  if (!SINGLE_WORD_ABI.test(input.type)) {
    if (
      (input.type === "string" && o.cat === "String") ||
      (input.type === "bytes" && o.cat === "Bytes")
    )
      return canonicalArgSpec(ctx, input, o.param);
    throw new ErrorException(`@${node.name} cannot fill ${input.type}`);
  }
  if (o.scale)
    throw new ErrorException(
      `@${node.name} must be converted to raw integer units before ABI encoding`,
    );
  if (
    categoryFromAbiType(input.type) !== o.cat &&
    !(/^(u?int)/.test(input.type) && isNumericCat(o.cat))
  )
    throw new ErrorException(
      `@${node.name} returns ${o.cat}, expected ${input.type}`,
    );
  return {
    kind: "word",
    param: guardAbiInteger(ctx, o.param, o.cat, input.type),
  };
}

// ---------------------------------------------------------------------------
//  Operand compilation (dispatch)
// ---------------------------------------------------------------------------

/** A selected scalar travels as an ABI word or a dynamic payload. Fixed
 * bytes share a word category but consumers still need their exact width. */
export function scalarRead(
  param: InputParam,
  type: AbiParameter,
): Extract<Operand, { kind: "call" }> {
  const cat = /^bytes\d+$/.test(type.type)
    ? "Bytes32"
    : categoryFromAbiType(type.type);
  return { kind: "call", param, cat, abiType: type };
}

/** Compile a call expression used as a *nested* operand (inside an
 *  expression): the selection must land on a single word. */
async function compileCallOperand(
  ctx: CompileCtx,
  node: CallExpressionNode,
): Promise<Operand> {
  const { param, terminal } = await compileCallValue(ctx, node);
  const cat = categoryFromAbiType(terminal.type);
  if (node.returnDestructure && !isNumericCat(cat) && cat !== "Bool") {
    // Historical surface: nested lens selections feed the word machine.
    if (cat === "String" || cat === "Bytes") {
      throw new ErrorException(
        `a destructure lens inside an expression can only select single-word values, got ${terminal.type}`,
      );
    }
  }
  return { kind: "call", param, cat };
}

/** Compile a scalar assertion side. Its lens is already folded into
 * the param. A list comparison keeps the ABI shape in comparisonRead. */
export async function compileTopCall(
  ctx: CompileCtx,
  node: CallExpressionNode,
): Promise<Operand> {
  const { param, terminal } = await compileCallValue(ctx, node);
  return scalarRead(param, terminal);
}

/** Compile any node into a nested-expression operand. */
export async function compileOperand(
  ctx: CompileCtx,
  node: Node,
): Promise<Operand> {
  const preCompiled = (node as unknown as Record<string, unknown>)[
    PRECOMPILED_OPERAND
  ];
  if (preCompiled) return preCompiled as Operand;
  const bound = runtimeBinding(ctx, node);
  if (bound) return bound.operand;
  if (node.type === NodeType.CallExpression) {
    return compileCallOperand(ctx, node as CallExpressionNode);
  }
  if (isBangHelperNode(node)) {
    return compileOnchainHelper(ctx, node);
  }
  const value = await ctx.interpreters.interpretNode(node);
  return constOperand(value);
}

/** As `compileOperand`, with the type of what a call returns, lists and tuples
 *  included. */
export async function compileTypedOperand(
  ctx: CompileCtx,
  node: Node,
): Promise<Operand> {
  if (node.type !== NodeType.CallExpression) return compileOperand(ctx, node);
  const { param, terminal } = await compileCallValue(
    ctx,
    node as CallExpressionNode,
  );
  if (/^tuple|\[/.test(terminal.type))
    return { kind: "call", param, abiType: terminal, cat: "Bytes" };
  return scalarRead(param, terminal);
}

/** Compile the argument of a chain-call slot (@balance!, @codeHash!, …) — must
 *  be a `::` call expression or chain. */
export async function requireChainArg(
  ctx: CompileCtx,
  helper: string,
  node: Node | undefined,
): Promise<Chain> {
  if (!node || node.type !== NodeType.CallExpression) {
    throw new ErrorException(
      `@${helper} expects a \`::!\` call expression, e.g. @${helper}($target::!{method()(returnType)})`,
    );
  }
  if ((node as CallExpressionNode).returnDestructure) {
    throw new ErrorException(
      `@${helper} does not support a destructure lens on its call`,
    );
  }
  return compileChain(ctx, node as CallExpressionNode);
}

/** Compile the call argument of a chain-consuming helper that works on
 *  dynamic values (@len!, @bytelen!, @split!, @includes!, @charset!,
 *  @hash!). Returns the raw chain param plus the lens selection (when
 *  present) so each helper can route through `nav` as it needs.
 *
 *  A nested `!` helper face resolving a string/bytes value is accepted
 *  too (e.g. @str.lower!(@token:symbol!(DAI))): its compiled operand
 *  passes through as a synthetic single-output result, so every dynamic
 *  face composes over faces the same way it composes over `::` calls. */
export async function chainArgWithLens(
  ctx: CompileCtx,
  helper: string,
  node: Node | undefined,
): Promise<{
  param: InputParam;
  outputs: readonly AbiParameter[];
  path?: number[];
  terminal?: AbiParameter;
}> {
  if (node && isBangHelperNode(node)) {
    const o = await compileOnchainHelper(ctx, node);
    if (o.kind !== "call" || (o.cat !== "String" && o.cat !== "Bytes")) {
      throw new ErrorException(
        `@${helper} nested helper argument must resolve a string/bytes value on-chain. ${wordPreimageHint()}`,
      );
    }
    return {
      param: o.param,
      outputs: [{ type: o.cat === "String" ? "string" : "bytes" }],
    };
  }
  if (!node || node.type !== NodeType.CallExpression) {
    throw new ErrorException(
      `@${helper} expects a \`::!\` call expression, e.g. @${helper}($target::!{method()(returnType)})`,
    );
  }
  const call = node as CallExpressionNode;
  const chain = await compileChain(ctx, call);
  const outputs = chain.lastAbi.outputs!;
  const param = checkReturnOffset(ctx, chainParam(ctx, chain), outputs);
  if (!call.returnDestructure) return { param, outputs };

  const path = lensPath(call.returnDestructure);
  const { terminal, resolved } = walkNavPath(outputs, path, call.method);
  checkNavigableDynamic(terminal, call.method, `a lens inside @${helper}`);
  return { param, outputs, path: resolved, terminal };
}

/** Require a {@link chainArgWithLens} result to select a string or bytes
 *  value: the bytes operators (hash, byteLen, indexOf, slice, foldBytes)
 *  consume the value's DECODED payload, which only exists for a canonical
 *  string/bytes envelope. */
export function requireBytesLike(
  arg: {
    outputs: readonly AbiParameter[];
    path?: number[];
    terminal?: AbiParameter;
  },
  helper: string,
): void {
  const t = arg.path ? arg.terminal?.type : arg.outputs[0]?.type;
  if (arg.path === undefined && arg.outputs.length !== 1) {
    throw new ErrorException(
      `@${helper} needs a single string or bytes return value; select one with a lens`,
    );
  }
  if (t !== "string" && t !== "bytes") {
    throw new ErrorException(
      `@${helper} needs a string or bytes value, got ${t ?? "none"}. ${wordPreimageHint(t)}`,
    );
  }
}

/** What to write when a bytes operator is handed a value that is not a
 *  string or bytes. Such a value has two byte forms (an address is 32 bytes
 *  ABI-encoded and 20 packed), and choosing one silently would compute a
 *  digest or a length the author did not ask for, so the script names the
 *  encoder. `wrap` spells the examples inside the face that takes the bytes
 *  (`@hash!(…)`). Packed encoding is offered for single-word types
 *  only: a live array or tuple has no packed face. */
export function wordPreimageHint(
  type?: string,
  wrap: (encoderCall: string) => string = (call) => call,
): string {
  const t = type ?? "<type>";
  const spell = (encoder: string) => wrap(`@abi.${encoder}!("${t}" …)`);
  const composite = /[[(]/.test(t);
  return composite
    ? `Its bytes are its ABI encoding: write ${spell("encode")}.`
    : `It has two byte forms, so name one: ${spell("encode")} for the 32-byte ABI word, or ${spell("encodePacked")} for the packed bytes.`;
}

/** Wrap the selected value of a {@link chainArgWithLens} result in `nav`
 *  when a lens is present, so downstream data ops consume the selection's
 *  canonical envelope as if the call had returned it directly. */
export function lensedDataOperand(
  ctx: CompileCtx,
  arg: {
    param: InputParam;
    outputs: readonly AbiParameter[];
    path?: number[];
  },
): InputParam {
  if (!arg.path) return arg.param;
  return staticCallParam(
    ctx.core,
    encodeNav(arg.param, formatReturnTuple(arg.outputs), arg.path.map(BigInt)),
  );
}

/** Interpret a helper argument as a build-time integer constant
 *  (negative allowed — signed indices resolve on-chain). */
export async function constIntArg(
  ctx: CompileCtx,
  helper: string,
  what: string,
  node: Node | undefined,
): Promise<bigint> {
  if (!node)
    throw new ErrorException(`@${helper} is missing its ${what} argument`);
  const value = await ctx.interpreters.interpretNode(node);
  if (!isNum(value))
    throw new ErrorException(`@${helper} ${what} must be an integer`);
  return constBigInt(knownOperand(Num(value)));
}

// ---------------------------------------------------------------------------
//  Arithmetic / comparison / logic composition
// ---------------------------------------------------------------------------

function foldArith(op: ArithOpName, l: bigint, r: bigint): bigint {
  switch (op) {
    case "Add":
      return l + r;
    case "Sub":
      return l - r;
    case "Mul":
      return l * r;
    case "Div":
      if (r === 0n) throw new ErrorException("division by zero");
      return l / r;
    case "Mod":
      if (r === 0n) throw new ErrorException("modulo by zero");
      return l % r;
    case "Exp":
      if (r < 0n) throw new ErrorException("negative exponent");
      return l ** r;
    case "Min":
      return l < r ? l : r;
    case "Max":
      return l > r ? l : r;
    case "AbsDiff":
      return l > r ? l - r : r - l;
  }
}

/** The category an operand contributes to a composition check. Constants
 *  are coerced leniently (an address or bytes32 literal folds to its word
 *  via `constBigInt`), so only their signedness matters. */
function constLenientCat(o: Operand): Category {
  if (o.kind === "const" && o.cat !== "Bool")
    return o.cat === "Int" ? "Int" : "Uint";
  return o.cat;
}

/** Combine two numeric operands with an Operations arithmetic function,
 *  folding when both are build-time constants. Acceptance and result categories
 *  come from the composition table. */
export function arithCombine(
  ctx: CompileCtx,
  op: ArithOpName,
  l: Operand,
  r: Operand,
): Operand {
  // A live string operand coerces through parseUint: the resolved string
  // payload must be decimal ASCII (anything else reverts on-chain), so a
  // split version segment composes straight into arithmetic.
  const coerce = (o: Operand): Operand =>
    o.kind === "call" && o.cat === "String"
      ? { kind: "call", param: parseUintParamOf(ctx, o.param), cat: "Uint" }
      : o;
  l = coerce(l);
  r = coerce(r);
  for (const o of [l, r]) {
    if (o.kind === "call") {
      const reason = arithRejects(o.cat);
      if (reason) throw new ErrorException(reason);
    }
  }
  // Scale bookkeeping. Adding requires a common scale; multiplying and
  // dividing just accumulate one, so their operands are left as they are.
  let scale = resultScale(op, scaleOf(l), scaleOf(r));
  if (op === "Exp") {
    // An exponent counts repetitions, not units, so it never carries a
    // scale of its own.
    if (scaleOf(r)) {
      throw new ErrorException(
        "an exponent counts repetitions, so it cannot carry decimal places",
      );
    }
    // `x ^ n` over a SCALED base is fixed-point exponentiation: plain
    // integer exp would multiply the scale in too, leaving the word after
    // about four steps. The unit falls out of the scale itself.
    const base = scaleOf(l);
    if (base) {
      scale = base;
      const unit = 10n ** BigInt(base);
      if (l.kind === "const" && r.kind === "const") {
        return {
          kind: "const",
          cat: "Uint",
          value: Num.fromScaled(
            rpow(constBigInt(l), constBigInt(r), unit),
            unit,
          ),
        };
      }
      if (l.cat === "Int" || r.cat === "Int") {
        throw new ErrorException(
          "fixed-point exponentiation needs unsigned operands",
        );
      }
      return {
        kind: "call",
        param: opReadParam(ctx, OP_SELECTORS.rpow, [
          materializeWord(ctx, l),
          materializeWord(ctx, r),
          rawParam(toWord(unit)),
        ]),
        cat: "Uint",
        scale,
      };
    }
  } else if (op !== "Mul" && op !== "Div") {
    ({ l, r } = alignScales(ctx, l, r));
  } else if (op === "Div" && scale < 0) {
    throw new ErrorException(
      `dividing a value with ${scaleOf(l)} decimal places by one with ${scaleOf(r)} leaves a fraction — scale the numerator up first`,
    );
  }
  const check = checkArith(op, constLenientCat(l), constLenientCat(r));
  if (!check.ok) throw new ErrorException(check.reason);
  if (l.kind === "const" && r.kind === "const") {
    const word = foldArith(op, constBigInt(l), constBigInt(r));
    const value = Num.fromScaled(
      word,
      10n ** BigInt(scale),
      check.result === "Int",
    );
    return constOperand(value);
  }
  const signed = l.cat === "Int" || r.cat === "Int";
  const scaled = <T extends Operand>(o: T): T =>
    scale ? ({ ...o, scale } as T) : o;
  // A fractional constant FACTOR has an exact on-chain form even though it
  // has no integer form of its own: scaling by 3/4 is one 512-bit mulDiv.
  // Must come before materializeWord, which has no integer to hand back.
  const fused = fuseRationalFactor(ctx, op, l, r, signed, check.result);
  if (fused) return scaled(fused);
  const lp = operandWord(ctx, l, signed);
  const rp = operandWord(ctx, r, signed);
  // mul-then-div fuses into one 512-bit mulDiv read, so a * b / c never
  // reverts on an intermediate past 2^256 (unsigned only: there is no
  // signed mulDiv on-chain).
  if (op === "Div" && !signed && l.kind === "call" && l.mulOf) {
    return scaled({
      kind: "call",
      param: opReadParam(ctx, OP_SELECTORS.mulDiv, [
        l.mulOf.a,
        l.mulOf.b,
        rp,
        rawParam(toWord(0n)),
      ]),
      cat: check.result,
    });
  }
  return scaled({
    kind: "call",
    param: wordOpParam(ctx, ARITH_FN[op], signed, lp, rp),
    cat: check.result,
    ...(op === "Mul" && !signed ? { mulOf: { a: lp, b: rp } } : {}),
  });
}

/** The decimal places a power-of-ten unit stands for, or undefined when
 *  the unit is not a power of ten. */
export function decimalScale(base: bigint): number | undefined {
  let s = 0;
  let v = base;
  while (v > 1n && v % 10n === 0n) {
    v /= 10n;
    s += 1;
  }
  return v === 1n ? s : undefined;
}

/** Decimal places the operand's word carries; absent means a plain
 *  integer. */
export function scaleOf(o: Operand): number {
  if (o.kind === "call") return o.scale ?? 0;
  if (!(o.value instanceof Num) || o.value.unit === 1n) return 0;
  const scale = decimalScale(o.value.unit);
  if (scale === undefined)
    throw new ErrorException(
      "On-chain decimal arithmetic needs a power-of-ten unit",
    );
  return scale;
}

/** Changing the unit keeps a known value exact until it becomes a word. */
function rescaleConstant(
  o: Extract<Operand, { kind: "const" }>,
  target: number,
) {
  return o.value instanceof Num
    ? { ...o, value: o.value.scale(10n ** BigInt(target)) }
    : o;
}

/** A live word has to multiply on-chain to reach the new scale. */
function rescaleTo(ctx: CompileCtx, o: Operand, target: number): Operand {
  const delta = target - scaleOf(o);
  if (delta === 0) return o;
  if (o.kind === "const") return rescaleConstant(o, target);
  const factor = 10n ** BigInt(delta);
  return {
    kind: "call",
    param: wordOpParam(
      ctx,
      "mul",
      o.cat === "Int",
      o.param,
      rawParam(toWord(factor)),
    ),
    cat: o.cat,
    scale: target,
  };
}

/**
 * Bring both operands to a common scale so their words are comparable and
 * addable. Rescaling UP only — scaling down would divide away precision
 * the caller never agreed to lose.
 */
function alignScales(
  ctx: CompileCtx,
  l: Operand,
  r: Operand,
): { l: Operand; r: Operand; scale: number } {
  const scale = Math.max(scaleOf(l), scaleOf(r));
  return { l: rescaleTo(ctx, l, scale), r: rescaleTo(ctx, r, scale), scale };
}

/** Scale of an arithmetic result: multiplying adds decimal places and
 *  dividing removes them, while the additive family needs both sides at
 *  one scale and keeps it. */
function resultScale(op: ArithOpName, l: number, r: number): number {
  if (op === "Mul") return l + r;
  if (op === "Div") return l - r;
  return Math.max(l, r);
}

/** The positive rational behind a fractional constant operand, if that is
 *  what this operand is. Integers are left alone — plain mul/div is
 *  cheaper than a mulDiv — and negatives bail to the signed path, which
 *  has no mulDiv to fuse into. */
function positiveFraction(
  o: Operand,
): { num: bigint; den: bigint } | undefined {
  if (o.kind !== "const" || !(o.value instanceof Num)) return undefined;
  const v = o.value;
  if (v.unit !== 1n || v.isInteger() || v.num <= 0n) return undefined;
  return { num: v.num, den: v.den };
}

/**
 * Scaling by a rational is exact on-chain: `x * 3/4` is `mulDiv(x, 3, 4)`
 * and `x / (3/4)` is `mulDiv(x, 4, 3)`, both through the 512-bit
 * intermediate so the product never has to fit a word. Without this a rate
 * literal or a percentage would have to be pre-scaled by hand, since the
 * factor itself is not an integer.
 */
function fuseRationalFactor(
  ctx: CompileCtx,
  op: ArithOpName,
  l: Operand,
  r: Operand,
  signed: boolean,
  cat: Category,
): Operand | undefined {
  if (signed || (op !== "Mul" && op !== "Div")) return undefined;
  // The live side stays the multiplicand; a constant denominator or
  // numerator becomes the other two mulDiv slots.
  const live = l.kind === "call" ? l : op === "Mul" ? r : undefined;
  if (live?.kind !== "call") return undefined;
  const factor = positiveFraction(live === l ? r : l);
  if (!factor) return undefined;
  const [a, b] =
    op === "Mul" ? [factor.num, factor.den] : [factor.den, factor.num];
  return {
    kind: "call",
    param: opReadParam(ctx, OP_SELECTORS.mulDiv, [
      live.param,
      rawParam(toWord(a)),
      rawParam(toWord(b)),
      rawParam(toWord(0n)),
    ]),
    cat,
  };
}

/** keccak256 of a string value's raw UTF-8 payload bytes — what `hash`
 *  computes over a spliced live string return (the digest covers the
 *  decoded payload, not the ABI envelope). */
export function stringDigest(value: string): Hex {
  return keccak256(stringToHex(value));
}

/** When the unsigned value exceeds int256.max or the signed one is
 * negative, the unsigned side is strictly greater for every operator. */
function unsignedWins(op: CmpOpName, unsignedLeft: boolean): boolean {
  return (
    op === "Ne" ||
    (unsignedLeft ? op === "Gt" || op === "Ge" : op === "Lt" || op === "Le")
  );
}

/** A bound outside the other sign's range decides the comparison.
 * Still resolve and validate the live word once: unsigned x >= 0 always
 * succeeds, and x < 0 always fails. Neither masks a failed read. */
export function compareOutsideRange(
  ctx: CompileCtx,
  op: CmpOpName,
  live: Extract<Operand, { kind: "call" }>,
  fixed: Extract<Operand, { kind: "const" }>,
  bound: bigint,
  liveLeft = true,
): InputParam | undefined {
  if (live.cat === fixed.cat) return;
  checkedRange(bound, fixed.cat === "Int");
  // A negative fraction is still below every uint even if rounding
  // turned the comparison into x < 0 or x >= 0.
  const negative = fixed.value instanceof Num && fixed.value.num < 0n;
  if (!negative && bound <= INT256_MAX) return;
  const unsignedLeft = live.cat === "Uint" ? liveLeft : !liveLeft;
  const holds = unsignedWins(op, unsignedLeft);
  return wordOpParam(
    ctx,
    holds ? "ge" : "lt",
    false,
    live.param,
    rawParam(toWord(0n)),
  );
}

export function comparisonLiteral(o: Operand, other: Operand): Operand {
  return o.kind === "const" && o.hexLiteral && isNumericCat(other.cat)
    ? constOperand(BigInt(String(o.value)))
    : o;
}

function isArrayOperand(o: Operand, other: Operand) {
  if (o.kind !== "call") return false;
  if (
    o.collection?.transport === "words" &&
    other.kind === "const" &&
    (other.cat === "Bytes" || other.cat === "Bytes32")
  )
    return false;
  return !!o.collection || ARRAY_SUFFIX.test(o.abiType?.type ?? "");
}

function comparisonArray(
  ctx: CompileCtx,
  o: Operand,
): TypedArrayArg | undefined {
  if (o.kind !== "call") return;
  if (o.collection) return typedArrayFromOperand(ctx, o, "bool!");
  if (o.abiType && ARRAY_SUFFIX.test(o.abiType.type))
    return typedArrayFromValue(ctx, o.param, o.abiType, "bool!");
}

/** Hash the decoded payloads. A packed word sequence can be checked
 * against literal bytes. An ABI array has a different envelope, and two
 * live collections need element types to compare them. */
export function comparisonDigests(
  ctx: CompileCtx,
  left: Operand,
  right: Operand,
): [InputParam, InputParam] {
  const digest = (o: Operand, other: Operand): InputParam => {
    if (o.kind === "const")
      return rawParam(
        o.cat === "String"
          ? stringDigest(String(o.value))
          : keccak256(o.value as Hex),
      );
    if (
      isArrayOperand(o, other) ||
      (o.abiType && !["string", "bytes", "bytes32"].includes(o.abiType.type))
    )
      throw new ErrorException(
        "dynamic bytes equality requires bytes operands",
      );
    return hashParamOf(
      ctx,
      o.cat === "Bytes32" ? canonicalBytesParam(ctx, o.param) : o.param,
    );
  };
  return [digest(left, right), digest(right, left)];
}

/** Combine two operands with a typed comparison. */
export function cmpCombine(
  ctx: CompileCtx,
  op: CmpOpName,
  l: Operand,
  r: Operand,
): Operand {
  [l, r] = [comparisonLiteral(l, r), comparisonLiteral(r, l)];
  if (l.kind === "const" && r.kind === "const")
    return constOperand(compareValues(op, constantValue(l), constantValue(r)));
  const check = checkCmp(op, l.cat, r.cat);
  if (!check.ok) throw new ErrorException(check.reason);

  if (
    l.cat === "Bytes" &&
    r.cat === "Bytes" &&
    l.kind === "call" &&
    r.kind === "call"
  ) {
    const a = comparisonArray(ctx, l);
    const b = comparisonArray(ctx, r);
    if (a && b) {
      const same: Operand = {
        kind: "call",
        cat: "Bool",
        param: arrayEqualityParam(ctx, a, b),
      };
      return op === "Eq" ? same : notCombine(ctx, same);
    }
  }

  const compare = (a: InputParam, b: InputParam, signed = false): Operand => ({
    kind: "call",
    cat: "Bool",
    param: wordOpParam(ctx, CMP_FN[op], signed, a, b),
  });
  if (l.cat === "String" || l.cat === "Bytes" || r.cat === "Bytes")
    return compare(...comparisonDigests(ctx, l, r));

  // Bool vs const bool: fold into the operand itself or its negation.
  if (l.cat === "Bool") {
    if (l.kind === "const")
      return l.value === (op === "Eq") ? r : notCombine(ctx, r);
    if (r.kind === "const")
      return r.value === (op === "Eq") ? l : notCombine(ctx, l);
    return compare(materializeBool(ctx, l), materializeBool(ctx, r));
  }
  // Encode a constant in the live word's units, as a direct assertion
  // does. The direction of rounding reverses with the operand order.
  const fixed = l.kind === "const" ? l : r;
  const live = l.kind === "call" ? l : r;
  if (
    fixed.kind === "const" &&
    live.kind === "call" &&
    isNumericCat(live.cat)
  ) {
    const liveLeft = l.kind === "call";
    const scaled = rescaleConstant(fixed, scaleOf(live));
    const bound = constBigInt(scaled, boundRounding(op, !liveLeft));
    const param = compareOutsideRange(ctx, op, live, fixed, bound, liveLeft);
    if (param) return { kind: "call", cat: "Bool", param };
    const signed = live.cat === "Int";
    const word = rawParam(toWord(checkedRange(bound, signed)));
    return liveLeft
      ? compare(live.param, word, signed)
      : compare(word, live.param, signed);
  }

  ({ l, r } = alignScales(ctx, l, r));
  const left = materializeWord(ctx, l);
  const right = materializeWord(ctx, r);
  if (l.cat === r.cat) return compare(left, right, l.cat === "Int");

  // With the high bit clear, signed comparison is exact. Otherwise the
  // unsigned value wins, even when both words have identical bits.
  const unsignedLeft = l.cat === "Uint";
  const wins = unsignedWins(op, unsignedLeft);
  const high = wordOpParam(
    ctx,
    wins ? "gt" : "le",
    false,
    unsignedLeft ? left : right,
    rawParam(toWord(INT256_MAX)),
  );
  return logicCombine(ctx, wins ? "or" : "and", compare(left, right, true), {
    kind: "call",
    cat: "Bool",
    param: high,
  });
}

/** Boolean negation: fold consts, wrap calls in `eq(inner, 0)`. */
export function notCombine(ctx: CompileCtx, o: Operand): Operand {
  if (o.kind === "const") {
    if (o.cat !== "Bool")
      throw new ErrorException("`not` needs a boolean operand");
    return { kind: "const", cat: "Bool", value: o.value !== true };
  }
  const inner = materializeBool(ctx, o);
  return {
    kind: "call",
    param: wordOpParam(ctx, "eq", false, inner, rawParam(toWord(0n))),
    cat: "Bool",
    notOf: inner,
  };
}

function logicCombine(
  ctx: CompileCtx,
  op: LogicOpName,
  l: Operand,
  r: Operand,
): Operand {
  const check = checkLogic(op, l.cat, r.cat);
  if (!check.ok) throw new ErrorException(check.reason);

  // Numeric xor is bitwise (the table reports a numeric result).
  if (check.result !== "Bool") {
    if (l.kind === "const" && r.kind === "const") {
      const value = constBigInt(l) ^ constBigInt(r);
      return { kind: "const", cat: "Uint", value: Num.fromBigInt(value) };
    }
    const lp = materializeWord(ctx, l);
    const rp = materializeWord(ctx, r);
    return {
      kind: "call",
      param: wordOpParam(ctx, "bitXor", false, lp, rp),
      cat: "Uint",
    };
  }

  const lb = l;
  const rb = r;

  // Partial constant folding.
  if (lb.kind === "const" || rb.kind === "const") {
    const cnst = (lb.kind === "const" ? lb : rb) as Operand & {
      kind: "const";
    };
    const other = lb.kind === "const" ? rb : lb;
    const cv = cnst.value === true;
    if (other.kind === "const") {
      const ov = other.value === true;
      const value =
        op === "and" ? cv && ov : op === "or" ? cv || ov : cv !== ov;
      return { kind: "const", cat: "Bool", value };
    }
    if (op === "and")
      return cv ? other : { kind: "const", cat: "Bool", value: false };
    if (op === "or")
      return cv ? { kind: "const", cat: "Bool", value: true } : other;
    return cv ? notCombine(ctx, other) : other;
  }

  // On clean 0/1 bool words the bitwise operators coincide with logical
  // ones.
  const lp = materializeBool(ctx, lb);
  const rp = materializeBool(ctx, rb);
  return {
    kind: "call",
    param: wordOpParam(ctx, LOGIC_FN[op], false, lp, rp),
    cat: "Bool",
  };
}

// ---------------------------------------------------------------------------
//  Legacy scale-aware expression recipes and boolean expressions
// ---------------------------------------------------------------------------

interface OpInfo {
  prec: number;
  assoc: "left" | "right";
  arity: "binary" | "prefix";
}

const NUM_OPS: Record<string, OpInfo> = {
  xor: { prec: 1, assoc: "left", arity: "binary" },
  "+": { prec: 2, assoc: "left", arity: "binary" },
  "-": { prec: 2, assoc: "left", arity: "binary" },
  "*": { prec: 3, assoc: "left", arity: "binary" },
  "/": { prec: 3, assoc: "left", arity: "binary" },
  "//": { prec: 3, assoc: "left", arity: "binary" },
  "%": { prec: 3, assoc: "left", arity: "binary" },
  "^": { prec: 4, assoc: "right", arity: "binary" },
};

const BOOL_OPS: Record<string, OpInfo> = {
  or: { prec: 1, assoc: "left", arity: "binary" },
  xor: { prec: 2, assoc: "left", arity: "binary" },
  and: { prec: 3, assoc: "left", arity: "binary" },
  not: { prec: 4, assoc: "right", arity: "prefix" },
  "==": { prec: 5, assoc: "left", arity: "binary" },
  "!=": { prec: 5, assoc: "left", arity: "binary" },
  "<": { prec: 5, assoc: "left", arity: "binary" },
  "<=": { prec: 5, assoc: "left", arity: "binary" },
  ">": { prec: 5, assoc: "left", arity: "binary" },
  ">=": { prec: 5, assoc: "left", arity: "binary" },
};

const NUM_OP_SET = new Set(Object.keys(NUM_OPS));
const BOOL_OP_SET = new Set(Object.keys(BOOL_OPS));

const OPERATOR_CHARS = /[+\-*/%^<>=!]/;

/** Detect `($a>0)`-style barewords where operator spacing is missing. */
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

const UNARY_MINUS = "unary-";
const PREFIX_PREC: Record<string, number> = { [UNARY_MINUS]: 10, not: 4 };

// Lists are expression inputs only. They never masquerade as an EVM word
// or a dynamic bytes payload.
export type ComparisonInput = Operand | ComparisonInput[];

function comparisonInput(value: unknown, live = false): ComparisonInput {
  if (Array.isArray(value))
    return value.map((item) => comparisonInput(item, live));
  if (live && isRuntimeValue(value)) return value.operand;
  return knownOperand(value);
}

export async function compileComparisonInput(
  ctx: CompileCtx,
  node: Node,
  nested = false,
): Promise<ComparisonInput> {
  if (!isLiveArg(ctx, node)) {
    const value = await ctx.interpreters.interpretNode(node);
    if (!nested && node.type === NodeType.BytesLiteral)
      return { ...knownOperand(value), hexLiteral: true };
    return comparisonInput(value);
  }
  if (node.type === NodeType.ArrayExpression) {
    const { elements } = node as ArrayExpressionNode;
    const named = elements.some((el) => el.type === NodeType.NamedArg);
    return evaluateAll(ctx.interpreters, elements, async (el) => {
      if (!named) return compileComparisonInput(ctx, el, true);
      if (el.type !== NodeType.NamedArg)
        throw new ErrorException(
          "arrays cannot mix record entries (name:value) with positional elements",
        );
      const entry = el as NamedArgNode;
      return [
        constOperand(entry.name),
        await compileComparisonInput(ctx, entry.value, true),
      ];
    });
  }
  if (
    node.type === NodeType.VariableIdentifier ||
    node.type === NodeType.DestructurePattern
  )
    return comparisonInput(await interpretSmartValue(ctx, node), true);
  if (node.type === NodeType.CallExpression) {
    const { param, terminal } = await compileCallValue(
      ctx,
      node as CallExpressionNode,
      true,
    );
    return comparisonRead(ctx, param, terminal);
  }
  return compileOperand(ctx, node);
}

export function comparisonRead(
  ctx: CompileCtx,
  param: InputParam,
  type: AbiParameter,
): Operand {
  const fixed = /^bytes(\d+)$/.exec(type.type);
  if (fixed && type.type !== "bytes32")
    return {
      kind: "call",
      cat: "Bytes",
      param: sliceParam(
        ctx,
        canonicalBytesParam(ctx, param),
        0n,
        BigInt(fixed[1]),
      ),
    };
  return type.type === "tuple" || ARRAY_SUFFIX.test(type.type)
    ? { kind: "call", param, cat: "Bytes", abiType: type }
    : { kind: "call", param, cat: categoryFromAbiType(type.type) };
}

export function scalar(value: ComparisonInput): Operand {
  if (Array.isArray(value))
    throw new ErrorException(
      "lists only support == and != against other lists",
    );
  if (isTuple(value))
    throw new ErrorException(
      'unsupported return type "tuple" for a scalar operation, use a destructure lens to select one field',
    );
  return value;
}

/** A constant can share a word with the array element only in the
 * overlap of their ranges. In particular -1 and uint256.max differ. */
export function comparisonWord(
  cat: Category,
  item: Extract<Operand, { kind: "const" }>,
) {
  if (item.value instanceof Num && isNumericCat(cat)) {
    if (!item.value.isInteger()) return;
    const n = checkedRange(item.value.toBigInt(), item.cat === "Int");
    if (cat !== item.cat && (n < 0n || n > INT256_MAX)) return;
    return n;
  }
  if (cat === item.cat) return constBigInt(item);
}

/** Encode a known list with the live array's dimensions, including every
 * length and offset. Live elements and incompatible shapes are handled
 * by the caller. */
function knownListDigest(type: AbiParameter, list: ComparisonInput[]) {
  function encode(item: ComparisonInput, abi: AbiParameter): unknown {
    if (Array.isArray(item)) {
      const row = arrayDimension(abi);
      const fields =
        abi.type === "tuple" && "components" in abi
          ? abi.components
          : undefined;
      if (
        fields
          ? fields.length !== item.length
          : !row || (row.length && item.length !== Number(row.length))
      )
        return;
      const values = [];
      for (const [i, child] of item.entries()) {
        const value = encode(child, fields ? fields[i] : row!.element);
        if (value === undefined) return;
        values.push(value);
      }
      return values;
    }
    if (item.kind !== "const") return;
    const word = SINGLE_WORD_ABI.test(abi.type);
    if (!word && abi.type !== "bytes" && abi.type !== "string") return;
    const cat = categoryFromAbiType(abi.type);
    if (word) {
      const value = comparisonWord(cat, item);
      return value === undefined ? undefined : toWord(value);
    }
    if (cat === "Bytes" && (item.cat === "Bytes" || item.cat === "Bytes32"))
      return String(item.value).length % 2 ? undefined : item.value;
    if (cat === item.cat) return item.value;
  }
  const values = encode(list, type);
  if (values === undefined) return;
  // Keep the full word even when a constant exceeds a narrow integer's
  // range. It compares unequal without truncation or an encoding error.
  const layout = formatParamType(type).replace(
    /\b(?:u?int\d*|address|bool)\b/g,
    "bytes32",
  );
  return keccak256(encodeAbiParameters(parseAbiParameters(layout), [values]));
}

type TupleRead = Extract<Operand, { kind: "call" }> & {
  abiType: { type: "tuple"; components: readonly AbiParameter[] };
};

export function isTuple(input: ComparisonInput): input is TupleRead {
  return (
    !Array.isArray(input) &&
    input.kind === "call" &&
    input.abiType?.type === "tuple"
  );
}

function tupleEquality(
  ctx: CompileCtx,
  tuple: TupleRead,
  other: ComparisonInput,
  nested: boolean,
): Operand {
  // Validate the entire tuple before selecting a field. Even a mismatched
  // arity must not turn a malformed return into a successful inequality.
  const checked = (o: TupleRead) =>
    staticCallParam(
      ctx.core,
      encodeNav(o.param, formatReturnTuple([o.abiType]), [0n]),
    );
  const hash = (o: TupleRead) =>
    hashParamOf(ctx, canonicalBytesParam(ctx, checked(o)));
  const fields = (o: TupleRead) => {
    const param = checked(o);
    const descriptor = formatReturnTuple([o.abiType]);
    return o.abiType.components.map((field, i) =>
      comparisonRead(
        ctx,
        staticCallParam(
          ctx.core,
          encodeNav(param, descriptor, [0n, BigInt(i)]),
        ),
        field,
      ),
    );
  };
  const bool = (param: InputParam): Operand => ({
    kind: "call",
    cat: "Bool",
    param,
  });
  if (
    isTuple(other) &&
    formatParamType(tuple.abiType) === formatParamType(other.abiType)
  )
    return bool(wordOpParam(ctx, "eq", false, hash(tuple), hash(other)));
  if (Array.isArray(other)) {
    const digest = knownListDigest(tuple.abiType, other);
    if (digest)
      return bool(wordOpParam(ctx, "eq", false, hash(tuple), rawParam(digest)));
  }
  const mismatch = (o: TupleRead) =>
    wordOpParam(ctx, "lt", false, hash(o), rawParam(toWord(0n)));
  if (!Array.isArray(other) && !isTuple(other)) {
    const array = comparisonArray(ctx, other);
    if (array) return arrayEquality(ctx, array, fields(tuple), mismatch(tuple));
    if (!nested)
      throw new ErrorException(
        'unsupported return type "tuple" for a scalar comparison, compare with a list',
      );
    return bool(mismatch(tuple));
  }
  const same = listEquality(
    ctx,
    fields(tuple),
    isTuple(other) ? fields(other) : other,
    nested,
  );
  if (same.kind === "call") return same;
  return isTuple(other)
    ? logicCombine(ctx, "or", bool(mismatch(tuple)), bool(mismatch(other)))
    : bool(mismatch(tuple));
}

/** Below four words the cost of the graph can exceed the repeated reads.
 * Scaled or differently signed live values need scalar comparisons. */
function liveListWords(element: AbiParameter, list: ComparisonInput[]) {
  if (list.length < 4 || !SINGLE_WORD_ABI.test(element.type)) return;
  const cat = categoryFromAbiType(element.type);
  const words: (bigint | InputParam)[] = [];
  for (const item of list) {
    if (Array.isArray(item)) return;
    if (item.kind === "call") {
      if (item.cat !== cat || item.scale) return;
      words.push(item.param);
    } else {
      const word = comparisonWord(cat, item);
      if (word === undefined) return;
      words.push(word);
    }
  }
  return words;
}

/** Check the whole return before its length, so even a length mismatch
 * cannot hide a malformed element. Only index when the lengths agree. */
function arrayEquality(
  ctx: CompileCtx,
  array: TypedArrayArg,
  list: ComparisonInput[],
  onMismatch?: InputParam,
): Operand {
  const { param, element } = array;
  const type = { ...element, type: `${element.type}[]` } as AbiParameter;
  const descriptor = formatReturnTuple([type]);
  const checked = checkedArray(ctx, array);
  const digest = knownListDigest(type, list);
  if (digest) {
    const hash = hashParamOf(ctx, canonicalBytesParam(ctx, checked));
    return {
      kind: "call",
      cat: "Bool",
      param: wordOpParam(ctx, "eq", false, hash, rawParam(digest)),
    };
  }
  const words = !onMismatch && liveListWords(element, list);
  if (words)
    return {
      kind: "call",
      cat: "Bool",
      param: liveWordListEqualityParam(ctx, checked, type, words),
    };
  const length = lenParam(ctx, checked, [type], [0]);
  const fits = wordOpParam(
    ctx,
    "eq",
    false,
    length,
    rawParam(toWord(BigInt(list.length))),
  );
  if (!list.length) return { kind: "call", cat: "Bool", param: fits };
  const items = list.map((_, i) =>
    comparisonRead(
      ctx,
      staticCallParam(ctx.core, encodeNav(param, descriptor, [0n, BigInt(i)])),
      element,
    ),
  );
  const same = compareInputs(ctx, "Eq", items, list);
  return {
    kind: "call",
    cat: "Bool",
    param: staticCallParam(
      ctx.core,
      encodeCond(
        fits,
        materializeBool(ctx, same),
        onMismatch ?? rawParam(toWord(0n)),
      ),
    ),
  };
}

function listEquality(
  ctx: CompileCtx,
  list: ComparisonInput[],
  other: ComparisonInput,
  nested: boolean,
): Operand {
  if (!Array.isArray(other)) {
    const array = comparisonArray(ctx, other);
    if (array) return arrayEquality(ctx, array, list);
    if (nested) return constOperand(false);
    throw new ErrorException(
      "lists only support == and != against other lists",
    );
  }
  let same = constOperand(true);
  const matches = everyListPair(list, other, (a, b) => {
    const test = compareInputs(ctx, "Eq", a, b, true);
    if (test.kind === "const") return test.value === true;
    same = logicCombine(ctx, "and", same, test);
    return true;
  });
  return matches ? same : constOperand(false);
}

export function compareInputs(
  ctx: CompileCtx,
  op: CmpOpName,
  l: ComparisonInput,
  r: ComparisonInput,
  nested = false,
): Operand {
  let same: Operand;
  if (Array.isArray(l) || Array.isArray(r) || isTuple(l) || isTuple(r)) {
    if (op !== "Eq" && op !== "Ne")
      throw new ErrorException("lists only support == and !=");
  }
  if (isTuple(l)) same = tupleEquality(ctx, l, r, nested);
  else if (isTuple(r)) same = tupleEquality(ctx, r, l, nested);
  else if (Array.isArray(l)) same = listEquality(ctx, l, r, nested);
  else if (Array.isArray(r)) same = listEquality(ctx, r, l, nested);
  else {
    if (nested && isArrayOperand(l, r) !== isArrayOperand(r, l))
      return constOperand(false);
    return cmpCombine(ctx, op, l, r);
  }
  return op === "Eq" ? same : notCombine(ctx, same);
}

type ExprToken = { op: string } | { operand: ComparisonInput };

async function tokenize(
  ctx: CompileCtx,
  nodes: Node[],
  ops: Set<string>,
  label: string,
  rejected: Set<string>,
  rejectedHint: string,
): Promise<ExprToken[]> {
  const tokens: ExprToken[] = [];
  for (const node of nodes) {
    if (node.type === NodeType.Bareword) {
      const value = String((node as any).value);
      if (value === "(" || value === ")" || ops.has(value)) {
        tokens.push({ op: value });
        continue;
      }
      if (rejected.has(value)) {
        throw new ErrorException(
          `Operator '${value}' is not valid in ${label}. ${rejectedHint}`,
        );
      }
      detectMissingSpaces(value, ops);
    }
    tokens.push({
      operand:
        ops === BOOL_OP_SET
          ? await compileComparisonInput(ctx, node)
          : await compileOperand(ctx, node),
    });
  }
  return tokens;
}

function applyOp(
  ctx: CompileCtx,
  op: string,
  output: ComparisonInput[],
  mode: "num" | "bool",
): void {
  if (op === UNARY_MINUS || op === "not") {
    if (output.length < 1)
      throw new ErrorException(`Missing operand for '${op}'`);
    const operand = scalar(output.pop()!);
    if (op === "not") {
      output.push(notCombine(ctx, operand));
    } else {
      output.push(
        arithCombine(
          ctx,
          "Sub",
          { kind: "const", cat: "Int", value: Num.fromBigInt(0n) },
          operand,
        ),
      );
    }
    return;
  }
  if (output.length < 2)
    throw new ErrorException(`Missing operand for '${op}'`);
  const r = output.pop()!;
  const l = output.pop()!;
  if (op in ARITH_SYMBOL && mode === "num") {
    output.push(arithCombine(ctx, ARITH_SYMBOL[op], scalar(l), scalar(r)));
  } else if (op in CMP_SYMBOL) {
    output.push(compareInputs(ctx, CMP_SYMBOL[op], l, r));
  } else if (op === "and" || op === "or" || op === "xor") {
    output.push(logicCombine(ctx, op, scalar(l), scalar(r)));
  } else {
    throw new ErrorException(`Unknown operator '${op}'`);
  }
}

function shouldPop(
  stackOp: string,
  currentOp: string,
  ops: Record<string, OpInfo>,
): boolean {
  if (stackOp in PREFIX_PREC) {
    const c = ops[currentOp];
    if (!c) return false;
    return PREFIX_PREC[stackOp] >= c.prec;
  }
  const s = ops[stackOp];
  const c = ops[currentOp];
  if (!s || !c) return false;
  if (c.assoc === "left") return s.prec >= c.prec;
  return s.prec > c.prec;
}

function evaluateTokens(
  ctx: CompileCtx,
  tokens: ExprToken[],
  ops: Record<string, OpInfo>,
  mode: "num" | "bool",
  label: string,
): Operand {
  const output: ComparisonInput[] = [];
  const opStack: string[] = [];
  let prevWasValue = false;

  for (const token of tokens) {
    if ("operand" in token) {
      output.push(token.operand);
      prevWasValue = true;
      continue;
    }
    const op = token.op;
    if (op === "(") {
      opStack.push("(");
      prevWasValue = false;
      continue;
    }
    if (op === ")") {
      while (opStack.length > 0 && opStack[opStack.length - 1] !== "(") {
        applyOp(ctx, opStack.pop()!, output, mode);
      }
      if (opStack.length === 0)
        throw new ErrorException("Mismatched parentheses");
      opStack.pop();
      prevWasValue = true;
      continue;
    }

    const isUnaryMinus = op === "-" && !prevWasValue && mode === "num";
    const isPrefix = ops[op]?.arity === "prefix";
    if ((isPrefix || isUnaryMinus) && !prevWasValue) {
      opStack.push(isUnaryMinus ? UNARY_MINUS : op);
      prevWasValue = false;
      continue;
    }

    if (!ops[op]) {
      throw new ErrorException(`Operator '${op}' is not valid in ${label}`);
    }
    while (
      opStack.length > 0 &&
      opStack[opStack.length - 1] !== "(" &&
      shouldPop(opStack[opStack.length - 1], op, ops)
    ) {
      applyOp(ctx, opStack.pop()!, output, mode);
    }
    opStack.push(op);
    prevWasValue = false;
  }

  while (opStack.length > 0) {
    if (opStack[opStack.length - 1] === "(")
      throw new ErrorException("Mismatched parentheses");
    applyOp(ctx, opStack.pop()!, output, mode);
  }

  if (output.length !== 1) {
    throw new ErrorException(`Invalid ${label} expression`);
  }
  return scalar(output[0]);
}

/** Compile internal scale-aware recipes or boolean expressions. Public calc uses compileCheckedExpr. */
export async function compileExpr(
  ctx: CompileCtx,
  nodes: Node[],
  mode: "num" | "bool",
): Promise<Operand> {
  const label = mode === "num" ? "@calc!" : "@bool!";
  if (nodes.length === 0) {
    throw new ErrorException(`${label} requires at least one argument`);
  }
  const [ops, opSet, rejected, hint] =
    mode === "num"
      ? ([
          NUM_OPS,
          NUM_OP_SET,
          new Set([...BOOL_OP_SET].filter((o) => !NUM_OP_SET.has(o))),
          "Use @bool!(...) for comparisons and logic.",
        ] as const)
      : ([
          BOOL_OPS,
          BOOL_OP_SET,
          new Set([...NUM_OP_SET].filter((o) => !BOOL_OP_SET.has(o))),
          "Use @calc!(...) for arithmetic.",
        ] as const);

  const tokens = await tokenize(ctx, nodes, opSet, label, rejected, hint);
  const result = evaluateTokens(ctx, tokens, ops, mode, label);

  if (mode === "num" && !isNumericCat(result.cat)) {
    throw new ErrorException(`${label} must evaluate to a numeric value`);
  }
  if (mode === "bool" && result.cat !== "Bool") {
    throw new ErrorException(`${label} must evaluate to a boolean value`);
  }
  return result;
}

// ---------------------------------------------------------------------------
//  Bang helper compilation
// ---------------------------------------------------------------------------

/** Wrap core-primitive calldata (read/pick/nav/chain) as a call operand on
 *  the core contract. */
export function coreCall(
  ctx: CompileCtx,
  data: Hex,
  cat: Category,
): Extract<Operand, { kind: "call" }> {
  const param = staticCallParam(ctx.core, data);
  const cut =
    cat !== "String" &&
    cat !== "Bytes" &&
    PASSES_ON.has(data.slice(0, 10).toLowerCase());
  return { kind: "call", param: cut ? firstWordParam(ctx, param) : param, cat };
}

/** The core functions that pass on what they resolved as it came, with more
 *  words than one when a contract answered so. */
const PASSES_ON = new Set(
  CORE_ABI.filter((f) =>
    ["cond", "orElse", "chain", "resolve"].includes(f.name),
  ).map((f) => toFunctionSelector(f) as string),
);

/** Wrap plain Operations calldata (all arguments fixed at composition time)
 *  as a call operand pointed straight at the Operations contract. */
export function opsCall(ctx: CompileCtx, data: Hex, cat: Category): Operand {
  return {
    kind: "call",
    param: staticCallParam(ctx.operators, data),
    cat,
  };
}

/** Compile `@len!`-style length access: a nav path ending in the LEN
 *  sentinel returns the decoded length of the navigated dynamic value. */
export function lenParam(
  ctx: CompileCtx,
  param: InputParam,
  outputs: readonly AbiParameter[],
  path: readonly number[],
): InputParam {
  return staticCallParam(
    ctx.core,
    encodeNav(param, formatReturnTuple(outputs), [
      ...path.map(BigInt),
      LEN_STEP,
    ]),
  );
}

/** Compile payload access: a nav path ending in the PAYLOAD sentinel
 *  returns the navigated string/bytes value's raw payload — exact byte
 *  length, no envelope, no padding — so a nav over the result re-enters
 *  it with an ordinary descriptor. Appended to the base nav's own path,
 *  one core frame. The terminal must be string/bytes (callers guard with
 *  {@link requireBytesLike}); the contract refuses everything else. */
export function payloadParam(
  ctx: CompileCtx,
  param: InputParam,
  outputs: readonly AbiParameter[],
  path: readonly number[],
): InputParam {
  return staticCallParam(
    ctx.core,
    encodeNav(param, formatReturnTuple(outputs), [
      ...path.map(BigInt),
      PAYLOAD_STEP,
    ]),
  );
}

/** Compile the (possibly array-wrapped) operand list of a variadic helper
 *  (@min!, @max!, @absDiff!). */
export async function variadicOperands(
  ctx: CompileCtx,
  node: HelperFunctionNode,
  helper: string,
): Promise<Operand[]> {
  let argNodes: Node[] = node.args as unknown as Node[];
  if (argNodes.length === 1 && argNodes[0].type === NodeType.ArrayExpression) {
    argNodes = (argNodes[0] as any).elements as Node[];
  }
  if (argNodes.length < 2) {
    throw new ErrorException(`@${helper} needs at least two operands`);
  }
  return evaluateAll(ctx.interpreters, argNodes, async (n) => {
    const operand = await compileOperand(ctx, n);
    if (isNumericCat(operand.cat)) return operand;
    if (
      helper === "absDiff!" &&
      operand.kind === "const" &&
      operand.cat === "String" &&
      isNum(operand.value)
    )
      return constOperand(Num(operand.value));
    throw new ErrorException(`@${helper} operands must be numeric`);
  });
}

// ---------------------------------------------------------------------------
//  ABI loading
// ---------------------------------------------------------------------------

/** Load the ABI function fragment for `method` on `target`. */
export async function loadFunctionAbi(
  module: Module,
  target: Address,
  method: string,
): Promise<AbiFunction> {
  const chainId = await module.getChainId();
  let abi = module.bindingsManager.getBindingValue(
    abiBindingKey(chainId, target),
    BindingsSpace.ABI,
  ) as Abi | undefined;

  if (!abi) {
    const client = await module.getClient();
    const [, fetched] = await fetchAbi(target, client);
    abi = fetched;
  }

  const item = getAbiItem({ abi, name: method }) as AbiFunction | undefined;
  if (item?.type !== "function") {
    throw new ErrorException(
      `function "${method}" not found in ABI of ${target}`,
    );
  }
  return item;
}

// A user-defined on-chain helper is inlined by compiling its body, and the
// dispatcher is where that is noticed — but it cannot import this module
// without closing a cycle. Hand it the entry point instead.
setOperandCompiler(compileOperand, compileTypedOperand);

/** Checked integer expression compiler. Kept separate from fixed-point recipes. */
export async function compileCheckedExpr(
  ctx: CompileCtx,
  nodes: Node[],
  mode: CheckedRounding = "trunc",
): Promise<Operand> {
  const operators = new Set([
    "+",
    "-",
    "*",
    "/",
    "//",
    "%",
    "^",
    "xor",
    "(",
    ")",
  ]);
  const tokens: ArithmeticToken<Operand>[] = [];
  for (const node of nodes) {
    if (node.type === NodeType.Bareword)
      detectMissingSpaces(String((node as any).value), operators);
    if (
      node.type === NodeType.Bareword &&
      operators.has(String((node as any).value))
    ) {
      tokens.push({ op: String((node as any).value) });
    } else {
      const operand = await compileOperand(ctx, node);
      if (!isNumericCat(operand.cat) || scaleOf(operand)) {
        throw new ErrorException(
          "Checked arithmetic requires unscaled integer operands; convert explicitly to raw integer units",
        );
      }
      if (operand.kind === "const")
        checkedRange(
          checkedInteger(operand.value).value,
          operand.cat === "Int",
        );
      tokens.push({ value: operand });
    }
  }
  const tree = parseCheckedExpression(tokens);
  const parts = roundedExpressionParts(tree, mode);
  const constant = (o: Operand) => ({
    value: constBigInt(o as Operand & { kind: "const" }),
    signed: o.cat === "Int",
  });
  const folded = (value: ReturnType<typeof checkedInteger>): Operand => ({
    kind: "const",
    cat: value.signed ? "Int" : "Uint",
    value: checkedNum(value),
  });
  const promote = (o: Operand, signed: boolean): InputParam =>
    operandWord(ctx, o, signed);
  const binary = (op: string, a: Operand, b: Operand): Operand => {
    if (a.kind === "const" && b.kind === "const")
      return folded(checkedBinary(op, constant(a), constant(b)));
    const signed =
      op === "^" ? a.cat === "Int" : a.cat === "Int" || b.cat === "Int";
    let bp = promote(b, op === "^" ? false : signed);
    if (op === "^" && b.cat === "Int") {
      if (b.kind === "const") checkedRange(constBigInt(b), false);
      else {
        const valid = wordOpParam(ctx, "ge", true, bp, rawParam(toWord(0n)));
        const overflow = wordOpParam(
          ctx,
          "add",
          true,
          rawParam(toWord(INT256_MAX)),
          rawParam(toWord(1n)),
        );
        bp = staticCallParam(ctx.core, encodeCond(valid, bp, overflow));
      }
    }
    const ap = promote(a, signed);
    const fn = op === "xor" ? "bitXor" : ARITH_FN[ARITH_SYMBOL[op]];
    const selector =
      op === "^"
        ? toFunctionSelector(`exp(${signed ? "int256" : "uint256"},uint256)`)
        : opSelector(fn, op === "xor" ? false : signed);
    return {
      kind: "call",
      cat: signed ? "Int" : "Uint",
      param: opReadParam(ctx, selector, [ap, bp]),
    };
  };
  const run = (t: ArithmeticTree<Operand>): Operand => {
    if ("value" in t) return t.value;
    if (t.op === "neg")
      return binary(
        "-",
        { kind: "const", cat: "Int", value: Num(0n) },
        run(t.left),
      );
    if (
      t.op === "%" &&
      "op" in t.left &&
      (t.left.op === "+" || t.left.op === "*" || t.left.op === "^")
    ) {
      const a = run(t.left.left);
      const b = run(t.left.right!);
      const m = run(t.right!);
      if (a.kind === "const" && b.kind === "const" && m.kind === "const")
        return folded(
          checkedMod(t.left.op, constant(a), constant(b), constant(m)),
        );
      if (t.left.op === "^") {
        // Exponent signedness is independent of the base/modulus domain:
        // a negative exponent must not narrow a full-width uint256 base.
        const signed = a.cat === "Int" || m.cat === "Int";
        const valueType = signed ? "int256" : "uint256";
        const exponentType = b.cat === "Int" ? "int256" : "uint256";
        return {
          kind: "call",
          cat: signed ? "Int" : "Uint",
          param: opReadParam(
            ctx,
            toFunctionSelector(
              `powMod(${valueType},${exponentType},${valueType})`,
            ),
            [promote(a, signed), materializeWord(ctx, b), promote(m, signed)],
          ),
        };
      }
      const signed = [a, b, m].some((o) => o.cat === "Int");
      const selector =
        t.left.op === "+"
          ? signed
            ? OP_SELECTORS.addModInt
            : OP_SELECTORS.addMod
          : signed
            ? OP_SELECTORS.mulModInt
            : OP_SELECTORS.mulMod;
      return {
        kind: "call",
        cat: signed ? "Int" : "Uint",
        param: opReadParam(
          ctx,
          selector,
          [a, b, m].map((o) => promote(o, signed)),
        ),
      };
    }
    return binary(t.op, run(t.left), run(t.right!));
  };
  if (!parts) return run(tree);
  const values = parts.map(run);
  const a = values[0];
  const b: Operand =
    parts.length === 3
      ? values[1]
      : { kind: "const", cat: "Uint", value: Num(1n) };
  const d = values[values.length - 1];
  if (a.kind === "const" && b.kind === "const" && d.kind === "const")
    return folded(checkedMulDiv(constant(a), constant(b), constant(d), mode));
  const signed = [a, b, d].some((o) => o.cat === "Int");
  return {
    kind: "call",
    cat: signed ? "Int" : "Uint",
    param: opReadParam(
      ctx,
      signed ? OP_SELECTORS.mulDivInt : OP_SELECTORS.mulDiv,
      [
        promote(a, signed),
        promote(b, signed),
        promote(d, signed),
        rawParam(toWord(mode === "floor" ? 1n : 2n)),
      ],
    ),
  };
}
