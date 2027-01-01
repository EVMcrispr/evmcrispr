/**
 * P1 read-face plumbing: compile a known-ABI single read into an operand.
 * With a target fixed at composition time and literal arguments it is
 * plain calldata (a direct staticcall); a live target or live arguments
 * (`::!` calls or on-chain helpers) fold the call into a core `read` or
 * `get`, made against whatever the target resolves to when the assertion
 * runs. Arguments arrive as AST nodes or as pre-resolved `{ value }`
 * defaults.
 */
import type { AbiFunction, AbiParameter, Address, Hex } from "viem";
import { getAddress } from "viem";
import { ErrorException } from "../errors";
import type { DestructurePatternNode, DestructureSlot, Node } from "../types";
import { BindingsSpace, NodeType } from "../types";
import { encodeCalldata } from "../utils/encoders";
import { coerceArgType, validateArgType } from "../utils/schema";
import { isAddressValue, isTagged, unwrap } from "../utils/value";
import {
  checkReturnOffset,
  compileOperand,
  compileTypedOperand,
  coreCall,
  materializeWord,
  PRECOMPILED_OPERAND,
  returnWordParam,
  wordOpParam,
} from "./compile";
import type { ArgSpec } from "./construct";
import { buildCall, callParam } from "./construct";
import { encodeCond, encodeRead } from "./core";
import { operandAs } from "./def-types";
import { isBangHelperNode } from "./dispatch";
import type { InputParam } from "./erc8211";
import { rawParam, staticCallParam, toWord } from "./erc8211";
import { kindOf, liveRead } from "./live";
import { firstWordOf, selectedOutput } from "./narrow-words";
import type { Live } from "./smart-types";
import { hasRuntimeValue, isRuntimeValue } from "./smart-types";
import type { CompileCtx } from "./types";

/** Validate fixed arguments before a primitive conversion can erase their kind. */
export async function fixedArg(
  ctx: CompileCtx,
  node: Node,
  name: string,
  type: "address" | "bytes32" | "bytes",
): Promise<Hex> {
  const input = await ctx.interpreters.interpretNode(node);
  const value = coerceArgType(input, type);
  validateArgType(name, value, type);
  return type === "address"
    ? getAddress(String(value))
    : (String(value) as Hex);
}

/** The contract a read face reads: an address fixed at composition time,
 *  or a parameter resolving to one when the assertion runs. */
export type ReadTarget = Address | InputParam;

/** A token selected at execution time may be the native currency. Only
 * resolve the selected uint256 read, so address zero is never called. */
export function tokenRead(
  ctx: CompileCtx,
  token: InputParam,
  native: InputParam,
  erc20: InputParam,
): Live {
  const isNative = wordOpParam(ctx, "eq", false, token, rawParam(toWord(0n)));
  // coreCall cuts the selected answer once, even if a token pads its reply.
  return coreCall(
    ctx,
    encodeCond(isNative, firstWordOf(native), firstWordOf(erc20)),
    "uint256",
  );
}

const isLiveSlot = (ctx: CompileCtx, slot: DestructureSlot): boolean =>
  Array.isArray(slot)
    ? slot.some((inner) => isLiveSlot(ctx, inner))
    : slot !== null &&
      isLiveNode(ctx, { type: NodeType.VariableIdentifier, value: slot });

/** A value that exists only when the batch or the assertion runs: a `::!`
 *  call, a `!` helper, a variable of the smart batch that holds one, or a
 *  list with one inside. */
const isLiveNode = (ctx: CompileCtx, node: Node): boolean =>
  // A list written only with variables is read as a pattern.
  (node.type === NodeType.DestructurePattern &&
    (node as DestructurePatternNode).slots.some((slot) =>
      isLiveSlot(ctx, slot),
    )) ||
  node.type === NodeType.CallExpression ||
  isBangHelperNode(node) ||
  PRECOMPILED_OPERAND in (node as unknown as Record<string, unknown>) ||
  (node.type === NodeType.VariableIdentifier &&
    hasRuntimeValue(
      ctx.module.bindingsManager.getBindingValue(
        String(node.value),
        BindingsSpace.USER,
      ),
    )) ||
  (node.type === NodeType.ArrayExpression &&
    ((node as { elements?: Node[] }).elements ?? []).some((element) =>
      isLiveNode(
        ctx,
        element.type === NodeType.NamedArg
          ? (element as unknown as { value: Node }).value
          : element,
      ),
    ));

/**
 * The target of a read face from its argument node. A `::!` call or an
 * on-chain helper that yields an address is a live target; anything else
 * is interpreted at composition time and passed through `resolve` (a
 * symbol lookup, a default), or read as an address.
 */
export async function readTarget(
  ctx: CompileCtx,
  helper: string,
  node: Node,
  resolve?: (value: unknown) => Address | Promise<Address>,
): Promise<ReadTarget> {
  let value: unknown;
  if (isLiveNode(ctx, node)) {
    const o = await compileTypedOperand(ctx, node);
    if (isRuntimeValue(o)) {
      if (o.abiType.type !== "address") {
        throw new ErrorException(
          `@${helper} reads a contract: its live target must resolve to an address, got a ${o.abiType.type} value`,
        );
      }
      return materializeWord(ctx, o);
    }
    value = o;
  } else value = await ctx.interpreters.interpretNode(node);
  if (
    isTagged(value) &&
    value.kind !== "Address" &&
    !(resolve && value.kind === "Text" && !isAddressValue(value.value))
  )
    throw new ErrorException(
      `@${helper} reads a contract: expected an address, got ${value.kind}`,
    );
  const name = `@${helper} target`;
  if (resolve) {
    // A symbol can be resolved freely. Check literal casing before a lookup
    // can replace it with a checksummed address.
    if (isAddressValue(value)) validateArgType(name, value, "address");
    value = await resolve(unwrap(value));
  }
  validateArgType(name, value, "address");
  return getAddress(String(value));
}

/** Whether a read-face argument is resolved when the assertion runs (a
 *  `::!` call or an on-chain helper) and not when the script is built. */
export const isLiveArg = (ctx: CompileCtx, node: Node | undefined): boolean =>
  node !== undefined && isLiveNode(ctx, node);

/**
 * `target.<data>` as a parameter, for complete calldata built at
 * composition time: a direct staticcall to a fixed target, or a core
 * `read` (the selector, then the rest of the calldata as one literal
 * segment) against a live one.
 */
export function targetCallParam(
  ctx: CompileCtx,
  target: ReadTarget,
  data: Hex,
): InputParam {
  if (typeof target === "string") return staticCallParam(target, data);
  const rest = `0x${data.slice(10)}` as Hex;
  return staticCallParam(
    ctx.core,
    encodeRead(
      target,
      data.slice(0, 10) as Hex,
      rest === "0x" ? [] : [rawParam(rest)],
    ),
  );
}

/** A read-face argument: an AST node, or a pre-resolved default value. */
export type ReadArg = Node | { value: unknown };

const isValueArg = (a: ReadArg): a is { value: unknown } =>
  typeof (a as { type?: unknown }).type !== "string";

async function argSpec(
  ctx: CompileCtx,
  arg: ReadArg,
  fn: string,
  input: AbiParameter,
): Promise<ArgSpec> {
  if (isValueArg(arg)) {
    return { kind: "value", value: arg.value };
  }
  const node = arg;
  // An operand a caller already compiled (operandNode) is a value like any
  // other; without this it would fall through to the interpreter, which
  // sees only the synthetic bareword.
  if (isLiveNode(ctx, node)) {
    const o = await compileOperand(ctx, node);
    if (!isRuntimeValue(o)) {
      return { kind: "value", value: o };
    }
    if (kindOf(o) === "String" || kindOf(o) === "Bytes") {
      throw new ErrorException(
        `a live argument of ${fn} must resolve a single word, got a ${kindOf(o)} value`,
      );
    }
    const checked = operandAs(ctx, fn, input, o);
    return { kind: "word", param: materializeWord(ctx, checked) };
  }
  return {
    kind: "value",
    value: await ctx.interpreters.interpretNode(node),
  };
}

/**
 * Compile `target.fn(args)` into an operand: plain calldata when every
 * argument is a build-time value, a core `read`/`get` when any is live.
 * `pickWord` unwraps one word of a multi-value return through a core
 * `pick`, so the operand stays a single word wherever it
 * nests — a single constraint only inspects the first word, but a nested splice
 * would otherwise carry the whole returndata. A word that holds a narrow
 * value (`uint8`, `address`) is read through `nav`, which checks it for
 * the type `fnAbi` declares.
 */
export async function callReadOperand(
  ctx: CompileCtx,
  target: ReadTarget,
  fnAbi: AbiFunction,
  args: readonly ReadArg[],
  pickWord?: bigint,
): Promise<Live> {
  if (args.length !== fnAbi.inputs.length) {
    throw new ErrorException(
      `${fnAbi.name} expects ${fnAbi.inputs.length} argument(s), got ${args.length}`,
    );
  }
  const specs: ArgSpec[] = [];
  for (const [i, arg] of args.entries()) {
    specs.push(await argSpec(ctx, arg, fnAbi.name, fnAbi.inputs[i]));
  }
  let param: InputParam;
  if (typeof target === "string" && specs.every((s) => s.kind === "value")) {
    const values = specs.map((s) => (s as { value: unknown }).value);
    param = staticCallParam(target, encodeCalldata(fnAbi, values));
  } else {
    param = callParam(
      ctx,
      typeof target === "string" ? rawParam(toWord(BigInt(target))) : target,
      buildCall(ctx, fnAbi, specs),
    );
  }
  const type = selectedOutput(fnAbi.outputs, pickWord);
  if (type.type !== "string" && type.type !== "bytes") {
    param = returnWordParam(ctx, param, fnAbi.outputs, pickWord);
  } else {
    param = checkReturnOffset(ctx, param, fnAbi.outputs);
  }
  return liveRead(param, type);
}
