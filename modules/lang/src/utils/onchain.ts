import {
  byteLenParamOf,
  type HelperCompile,
  isRuntimeValue,
  kindOf,
  liveRead,
  OP_SELECTORS,
  opReadParam,
} from "@evmcrispr/sdk/onchain";

/**
 * Word-array argument plumbing of the lang on-chain faces — now shared
 * across modules from `@evmcrispr/sdk/onchain` (the crypto merkle face
 * folds the same payloads); re-exported here for the lang helpers.
 */
export {
  type CallArrayArg,
  constWordsPayload,
  wordArrayPath,
  wordsArg,
  wordsPayload,
} from "@evmcrispr/sdk/onchain/compiler";

import {
  ErrorException,
  isHexString,
  isString,
  isTagged,
  type Node,
  NodeType,
} from "@evmcrispr/sdk";
import type { BytesPart, CompileCtx } from "@evmcrispr/sdk/onchain";
import {
  compileOperand,
  concatParam,
  type InputParam,
  isBangHelperNode,
  lensedDataOperand,
  type Scalar,
} from "@evmcrispr/sdk/onchain";
import {
  chainArgWithLens,
  compileOnchainHelper,
  requireBytesLike,
} from "@evmcrispr/sdk/onchain/compiler";
import { type Hex, stringToHex } from "viem";

/**
 * A string ARGUMENT of one of the string faces — the needle, the
 * replacement, the delimiter — which may be a build-time constant or a
 * live call resolving one.
 *
 * Returns the constant text alongside the compiled part when it is known,
 * because the guards that only make sense for a constant (an empty needle
 * matches everywhere, so the assertion could never fail) have to be
 * written against the text rather than the operand.
 */
export async function stringArg(
  ctx: CompileCtx,
  node: Node,
  helper: string,
  label: string,
): Promise<{ part: BytesPart; text?: string }> {
  const o = await compileOperand(ctx, node);
  if (isRuntimeValue(o)) {
    if (o.abiType.type !== "string" && o.abiType.type !== "bytes") {
      throw new ErrorException(
        `@${helper} ${label} must resolve a string or bytes value, got a ${kindOf(o)} value`,
      );
    }
    return { part: o.param };
  }
  if (!isTagged(o)) {
    throw new ErrorException(`@${helper} ${label} must be a string`);
  }
  return { part: stringToHex(o.value), text: o.value };
}

/** A single ABI string or bytes payload, including one selected by a lens. */
export async function byteSource(
  ctx: CompileCtx,
  helper: string,
  node: Node,
): Promise<InputParam> {
  const arg = await chainArgWithLens(ctx, helper, node);
  requireBytesLike(arg, helper);
  return lensedDataOperand(ctx, arg);
}

/** Unary operations on the payload of an ABI string or bytes result. */
export function byteOperation(
  op: "length" | "toUpper" | "toLower",
): HelperCompile {
  return async (ctx, node) => {
    const helper = node.name.endsWith("!") ? node.name : `${node.name}!`;
    if (node.args.length !== 1)
      throw new ErrorException(`@${helper} expects a single call argument`);
    const source = await byteSource(ctx, helper, node.args[0]);
    return op === "length"
      ? liveRead(byteLenParamOf(ctx, source), "uint256")
      : liveRead(opReadParam(ctx, OP_SELECTORS[op], [source]), "string");
  };
}

type Join = "str.concat!" | "str.join!" | "bytes.concat!";

/** A join coalesces literal runs around its delimiters, so the caller
 * handles literals when this returns undefined. */
export async function livePart(
  ctx: CompileCtx,
  helper: Join,
  node: Node,
): Promise<InputParam | undefined> {
  if (node.type === NodeType.CallExpression)
    return byteSource(ctx, helper, node);
  if (!isBangHelperNode(node)) return undefined;
  const operand = await compileOnchainHelper(ctx, node);
  if (
    !isRuntimeValue(operand) ||
    (operand.abiType.type !== "string" && operand.abiType.type !== "bytes")
  )
    throw new ErrorException(
      `@${helper} live parts must resolve ${helper === "bytes.concat!" ? "bytes/string" : "string/bytes"} values`,
    );
  return operand.param;
}

export async function concatOperands(
  ctx: CompileCtx,
  helper: Exclude<Join, "str.join!">,
  nodes: Node[],
): Promise<Scalar> {
  const parts: BytesPart[] = [];
  for (const node of nodes) {
    const live = await livePart(ctx, helper, node);
    if (live) {
      parts.push(live);
      continue;
    }
    const value = await ctx.interpreters.interpretNode(node);
    if (helper === "bytes.concat!") {
      if (!isHexString(value))
        throw new ErrorException(
          "@bytes.concat! constant parts must be hex bytes values",
        );
      parts.push(String(value) as Hex);
    } else {
      if (!isString(value))
        throw new ErrorException("@str.concat! constant parts must be strings");
      parts.push(stringToHex(String(value)));
    }
  }
  return liveRead(
    concatParam(ctx, parts),
    helper === "bytes.concat!" ? "bytes" : "string",
  );
}
