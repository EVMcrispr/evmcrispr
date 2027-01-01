/** The EVM types that the signature of a `def @name!` declares. */
import type { AbiParameter } from "viem";
import { ErrorException } from "../errors";
import type { Node } from "../types";
import { NodeType } from "../types";
import { Num } from "../utils/Num";
import { conformToAbi } from "../utils/paramTypes";
import { validateArgType } from "../utils/schema";
import { guardAbiInteger } from "./abi-guards";
import { isNumericCat } from "./composition";
import { abiDescriptor } from "./expressions";
import { kindOf, liveRead } from "./live";
import { PRECOMPILED_OPERAND } from "./nodes";
import { isLiveArg } from "./reads";
import { isRuntimeValue } from "./smart-types";
import type { CompileCtx, Scalar } from "./types";
import { uncheckedWord } from "./unchecked-words";

type Compile = (ctx: CompileCtx, node: Node) => Promise<unknown>;
/** A number keeps its sign and scale. Only an explicit ABI integer narrows it. */
type DefinitionType = AbiParameter | "number";

const range = (type: string): [bigint, bigint] | undefined => {
  const m = /^(u?)int(\d*)$/.exec(type);
  if (!m) return undefined;
  const bits = BigInt(m[2] || "256");
  return m[1]
    ? [0n, (1n << bits) - 1n]
    : [-(1n << (bits - 1n)), (1n << (bits - 1n)) - 1n];
};

/** Whether every value of one type is one of the other, encoded the same. */
function contains(wanted: AbiParameter, given: AbiParameter): boolean {
  const list = /^(.*)\[(\d*)\]$/;
  const [to, from] = [list.exec(wanted.type), list.exec(given.type)];
  if (to || from)
    return (
      !!to &&
      !!from &&
      to[2] === from[2] &&
      contains({ ...wanted, type: to[1] }, { ...given, type: from[1] })
    );
  if (wanted.type === "tuple" && given.type === "tuple") {
    const fields = (t: AbiParameter) =>
      (t as { components: readonly AbiParameter[] }).components;
    return (
      fields(wanted).length === fields(given).length &&
      fields(wanted).every((field, i) => contains(field, fields(given)[i]))
    );
  }
  const [has, takes] = [range(given.type), range(wanted.type)];
  return has && takes
    ? has[0] >= takes[0] && has[1] <= takes[1]
    : given.type === wanted.type;
}

/** `operand` as `type`. A live integer that may not fit is checked when the
 *  assertion runs. */
export function operandAs(
  ctx: CompileCtx,
  name: string,
  type: DefinitionType,
  operand: Scalar,
): Scalar {
  if (type === "number") {
    if (!isRuntimeValue(operand)) validateArgType(name, operand, type);
    else if (operand.collection || !isNumericCat(kindOf(operand)))
      throw new ErrorException(
        `${name} must be a number, got ${operand.collection ? "a list" : kindOf(operand)}`,
      );
    return operand;
  }
  const wanted = range(type.type);
  if (!isRuntimeValue(operand)) {
    const value = conformToAbi(name, type, operand);
    return !wanted || value === operand ? operand : (value as Num);
  }
  if (!wanted) {
    const given = operand.abiType;
    if (contains(type, given)) return operand;
    // The same word.
    if (type.type === "bytes32" && given.type === "uint256" && !operand.scale)
      return { ...operand, abiType: type };
    const lists = given.type.endsWith("]") && type.type.endsWith("]");
    throw new ErrorException(
      `${name} is not a value for ${abiDescriptor(type)}: it is ${abiDescriptor(given)}${lists ? ". To check each item when it runs, use @map! with a definition that takes the type of one" : ""}`,
    );
  }
  if (
    operand.collection ||
    (kindOf(operand) !== "Uint" && kindOf(operand) !== "Int")
  )
    throw new ErrorException(
      `${name} is not a value for ${type.type}: it is ${operand.collection ? "a list" : operand.abiType.type}`,
    );
  if (operand.scale)
    throw new ErrorException(
      `${name} has decimals, and ${type.type} is a whole number: convert it to base units first`,
    );
  const given = operand.abiType.type;
  const has = range(given);
  if (has && has[0] >= wanted[0] && has[1] <= wanted[1])
    return given === type.type ? operand : { ...operand, abiType: type };
  // A read that is checked already stays so: what a call may take unchecked,
  // as its contract checks it, is any value here.
  const { max } = uncheckedWord(operand.param) ?? {};
  if (max !== undefined && wanted[0] === 0n && max <= wanted[1])
    return { ...operand, abiType: type };
  return liveRead(
    guardAbiInteger(ctx, operand.param, kindOf(operand), type.type),
    type,
  );
}

/** In quoted signatures, address and the other shared types have no ABI
 *  annotation. Live operands still need their EVM type checked. */
export function definitionType(
  { type, abiType }: { type?: unknown; abiType?: AbiParameter },
  live: boolean,
): DefinitionType | undefined {
  if (abiType) return abiType;
  if (type === "number") return type;
  if (
    live &&
    typeof type === "string" &&
    /^(address|bool|string|bytes|bytes32)$/.test(type)
  )
    return { type };
}

/** Whether a live value of one type can be given as the other. */
export const convertible = (from: AbiParameter, to: AbiParameter): boolean =>
  abiDescriptor(from) === abiDescriptor(to) ||
  (!!range(from.type) && !!range(to.type));

/** The node that stands for a parameter of `type` in the body. */
export async function argumentAs(
  ctx: CompileCtx,
  name: string,
  type: DefinitionType,
  node: Node,
  compile: Compile,
): Promise<Node> {
  if (isLiveArg(ctx, node)) {
    const operand = (await compile(ctx, node)) as Scalar;
    const typed = operandAs(ctx, name, type, operand);
    return typed === operand && type !== "number"
      ? node
      : ({
          type: NodeType.HelperFunctionExpression,
          name: `${type === "number" ? type : type.type}!`,
          args: [],
          [PRECOMPILED_OPERAND]: typed,
        } as unknown as Node);
  }
  if (type !== "number" && node.type === NodeType.DestructurePattern)
    return node;
  const value = await ctx.interpreters.interpretNode(node);
  if (type === "number") {
    validateArgType(name, value, type);
    return { type: NodeType.StringLiteral, value };
  }
  const typed = conformToAbi(name, type, value);
  return typed !== value && typed instanceof Num
    ? { type: NodeType.NumberLiteral, value: typed.toString() }
    : node;
}
