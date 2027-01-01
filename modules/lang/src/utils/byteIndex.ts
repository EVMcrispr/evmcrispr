import {
  checkedInteger,
  checkedRange,
  ErrorException,
  type HelperFunctionNode,
} from "@evmcrispr/sdk";
import type { CompileCtx, Operand } from "@evmcrispr/sdk/onchain";
import { rawParam, toWord } from "@evmcrispr/sdk/onchain";
import type { ArgSpec } from "@evmcrispr/sdk/onchain/compiler";
import { buildCall, callParam } from "@evmcrispr/sdk/onchain/compiler";
import { type AbiFunction, parseAbiItem } from "viem";
import { indexParam } from "./genericCollections";
import { byteSource } from "./onchain";

export function byteIndex(value: unknown): number {
  const integer = checkedInteger(value).value;
  checkedRange(integer, true);
  return Number(integer);
}
export function decodeStringSlice(value: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      value,
    );
  } catch {
    throw new ErrorException(
      "String byte range cuts a UTF-8 character; use bytes.at or bytes.slice for raw bytes",
    );
  }
}

export async function byteRange(
  ctx: CompileCtx,
  node: HelperFunctionNode,
  helper: `${"str" | "bytes"}.${"slice" | "at"}!`,
): Promise<Operand> {
  const [input, start, end] = node.args;
  const source = await byteSource(ctx, helper, input);
  const single = helper.endsWith(".at!");
  const strings = helper.startsWith("str.");
  const name = {
    "str.at!": "stringAt",
    "str.slice!": "stringSlice",
    "bytes.at!": "byteAt",
    "bytes.slice!": "sliceRange",
  }[helper];
  // One runtime-sized live (the source) among words: the `read` host
  // with literal offsets, the source spliced last.
  const specs: ArgSpec[] = [
    { kind: "dyn", param: source },
    { kind: "word", param: await indexParam(ctx, start) },
  ];
  if (!single)
    specs.push(
      end
        ? { kind: "word", param: await indexParam(ctx, end) }
        : { kind: "value", value: ((1n << 255n) - 1n) as never },
    );
  const types = single ? "(bytes,int256)" : "(bytes,int256,int256)";
  const fn = parseAbiItem(
    `function ${name}${types} pure returns (bytes)`,
  ) as AbiFunction;
  const param = callParam(
    ctx,
    rawParam(toWord(BigInt(ctx.operators))),
    buildCall(ctx, fn, specs),
  );
  return { kind: "call", param, cat: strings ? "String" : "Bytes" };
}
