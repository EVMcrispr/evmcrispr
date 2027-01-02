import {
  type AbiFunction,
  type AbiParameter,
  encodeAbiParameters,
  type Hex,
  keccak256,
  stringToHex,
} from "viem";
import type { Node } from "../types";
import { coerceAbiValue } from "../utils/encoders";
import { named, tupleNames, type Value } from "../utils/value";
import { arrayValuesParam, type TypedArrayArg } from "./arrays";
import { abiEqualityCallback } from "./collection-callback";
import {
  COLLECTIONS_ABI,
  canonicalArgSpec,
  canonicalBytesParam,
  collectionReadParam,
} from "./collections";
import {
  compareInputs,
  comparisonOperand,
  comparisonRead,
  comparisonWord,
  compileComparisonInput,
  formatParamType,
  wordOpParam,
} from "./compile";
import { type InputParam, rawParam, toWord } from "./erc8211";
import { GraphBuilder, graphParam } from "./graph";
import { abiKind, kindOf, liveRead } from "./live";
import { FOLD_EXIT, opSelector } from "./operators";
import { foldParam, includesWordParam } from "./recipes";

import { isRuntimeValue } from "./smart-types";
import type { CompileCtx, Scalar } from "./types";

/** Search by word only when a word match means value equality. Otherwise
 * compile the same typed comparison as an assertion over each element. */
export async function compileMembership(
  ctx: CompileCtx,
  array: TypedArrayArg,
  node: Node,
): Promise<Scalar> {
  const input = await compileComparisonInput(ctx, node, true);
  const { element, words } = array;
  const bool = (param: InputParam): Scalar => liveRead(param, "bool");
  const descriptor = formatParamType(element);
  const values = () =>
    canonicalArgSpec(ctx, { type: "bytes[]" }, arrayValuesParam(ctx, array));
  if (!Array.isArray(input)) {
    const item = comparisonOperand(ctx, input);
    if (words) {
      const cat = abiKind(element.type);
      if (isRuntimeValue(item) && cat === kindOf(item) && !item.scale)
        return bool(includesWordParam(ctx, words, item.param));
      if (!isRuntimeValue(item)) {
        const word = comparisonWord(cat, item);
        if (word !== undefined) {
          // eq(needle, element) ignores the accumulator. Both windows can
          // share its second word and the fold stops at the first match.
          const template: Hex = `${opSelector("eq")}${toWord(word).slice(2)}${toWord(0n).slice(2)}`;
          return bool(
            foldParam(
              ctx,
              "foldWords",
              words,
              ctx.operators,
              template,
              36n,
              [36n],
              0n,
              FOLD_EXIT.Any,
            ),
          );
        }
      }
    } else if (
      (element.type === "string" && kindOf(item) === "String") ||
      (element.type === "bytes" &&
        kindOf(item) === "Bytes" &&
        (!isRuntimeValue(item) || item.abiType.type === "bytes"))
    ) {
      // Resolve a dynamic needle once, outside the per-element callback.
      const needle = !isRuntimeValue(item)
        ? {
            kind: "value" as const,
            value: encodeAbiParameters(
              [element],
              [coerceAbiValue(element, item)],
            ),
          }
        : canonicalArgSpec(
            ctx,
            { type: "bytes" },
            canonicalBytesParam(ctx, item.param),
          );
      const index = collectionReadParam(ctx, "indexOfValues", [
        { kind: "value", value: descriptor },
        values(),
        needle,
        abiEqualityCallback(ctx, element),
      ]);
      return bool(
        wordOpParam(
          ctx,
          "ne",
          false,
          index,
          rawParam(toWord((1n << 256n) - 1n)),
        ),
      );
    }
  }
  // Capture live needles in the enclosing graph. A callback can itself
  // be nested in a map or filter whose parameters are only bound there.
  const outer = new GraphBuilder(ctx);
  const inputs: AbiParameter[] = [];
  const captures: number[] = [outer.literal({ type: "bytes" }, "0x")];
  const markers = new Map<string, { index: number; type: AbiParameter }>();
  const seed = keccak256(
    stringToHex(
      JSON.stringify(input, (_, v) => (typeof v === "bigint" ? String(v) : v)),
    ),
  );
  function bind(type: AbiParameter) {
    const index = inputs.length;
    const marker = keccak256(stringToHex(seed + index));
    inputs.push(type);
    markers.set(marker, { index, type });
    return rawParam(marker);
  }
  function capture(v: Value): Value {
    if (Array.isArray(v)) {
      const names = tupleNames(v);
      const items = v.map(capture);
      return names ? named(items, names) : items;
    }
    if (!isRuntimeValue(v)) return v;
    const type =
      v.collection?.transport === "words" ? { type: "bytes" } : v.abiType;
    captures.push(outer.wrap(outer.resolve(v.param, formatParamType(type))));
    return { ...v, param: bind(type) };
  }
  const test = compareInputs(
    ctx,
    "Eq",
    comparisonRead(bind(element), element),
    capture(input),
  );
  const graph = new GraphBuilder(ctx, markers);
  const result = !isRuntimeValue(test)
    ? graph.literal({ type: "bool" }, test)
    : graph.asType(graph.fragment(test.param), { type: "bool" });
  const callback = graph.callback(inputs, result);
  if (inputs.length === 1)
    return bool(
      collectionReadParam(ctx, "anyValues", [
        { kind: "value", value: descriptor },
        values(),
        { kind: "value", value: callback as never },
      ]),
    );
  const tuple = (
    COLLECTIONS_ABI.find((f) => f.name === "anyValues") as AbiFunction
  ).inputs[2] as AbiParameter & { components: readonly AbiParameter[] };
  const cb = outer.tuple(
    tuple,
    tuple.components.map((field) =>
      field.name === "constants"
        ? outer.array("bytes", captures)
        : outer.literal(field, callback[field.name as keyof typeof callback]),
    ),
  );
  return bool(
    graphParam(
      ctx,
      outer,
      outer.collection("anyValues", [
        outer.literal({ type: "string" }, descriptor),
        outer.resolve(arrayValuesParam(ctx, array), "bytes[]"),
        cb,
      ]),
    ),
  );
}
