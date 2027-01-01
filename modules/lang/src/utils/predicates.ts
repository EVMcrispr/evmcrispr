import {
  asCondition,
  ErrorException,
  type HelperFunctionNode,
  type Node,
  NodeType,
} from "@evmcrispr/sdk";
import type { CompileCtx, Operand } from "@evmcrispr/sdk/onchain";
import {
  type ArgSpec,
  arrayLengthParam,
  arrayValuesParam,
  canonicalArgSpec,
  categoryFromAbiType,
  collectionReadParam,
  compileCollectionCallback,
  compilePredicateTemplate,
  FOLD_EXIT,
  filterWordsParam,
  foldParam,
  formatParamType,
  lookupOnchainDef,
  packedArrayOperand,
  REDUCE,
  reduceWordsParam,
  typedArrayArg,
  typedArrayFromOperand,
  wordCountParam,
} from "@evmcrispr/sdk/onchain/compiler";
import type { AbiParameter } from "viem";
import { wordCallbackTemplate, wordReduction } from "./wordCallback";

type Mode = "all" | "any";
type Predicate = Mode | "count" | "filter" | "find";
type Source = Awaited<ReturnType<typeof typedArrayArg>>;

export async function quantify<T>(
  mode: Mode,
  items: T[],
  fn: (item: T) => Promise<unknown>,
) {
  const decisive = mode === "any";
  for (const item of items) {
    if (
      asCondition(await fn(item), `@${mode}: what the predicate returns`) ===
      decisive
    )
      return decisive;
  }
  return !decisive;
}

export async function predicateCallback(
  ctx: CompileCtx,
  name: Predicate,
  node: Node,
  element: AbiParameter,
): ReturnType<typeof compileCollectionCallback> {
  const compiled = await compileCollectionCallback(ctx, node, [element]);
  if (compiled.output.type !== "bool")
    throw new ErrorException(
      `@${name}! ${name === "filter" ? "callback" : "predicate"} must return bool`,
    );
  return compiled;
}

function overValues(
  ctx: CompileCtx,
  method: "allValues" | "anyValues" | "filterValues",
  array: Source,
  callback: ArgSpec,
) {
  return collectionReadParam(ctx, method, [
    { kind: "value", value: formatParamType(array.element) },
    canonicalArgSpec(ctx, { type: "bytes[]" }, arrayValuesParam(ctx, array)),
    callback,
  ]);
}

/** A comparison over a single word call can be reduced directly. */
async function reduce(ctx: CompileCtx, array: Source, fn: Node, mode: number) {
  if (!array.words) return;
  const r = await wordReduction(ctx, fn, array.element);
  if (r)
    return reduceWordsParam(
      ctx,
      array.words,
      r.target,
      r.template,
      r.elemOffsets,
      mode,
      r.cmp,
      r.bound,
    );
}

export async function compileQuantifier(
  ctx: CompileCtx,
  node: HelperFunctionNode,
  mode: Mode,
): Promise<Operand> {
  const [source, fn] = node.args;
  const array = await typedArrayArg(ctx, source, `${mode}!`);
  const def =
    fn.type === NodeType.HelperFunctionExpression
      ? lookupOnchainDef(ctx, fn)
      : undefined;
  // A direct call must still return a canonical bool.
  if (!array.words || def?.bodyNode.type === NodeType.CallExpression) {
    const { callbackSpec } = await predicateCallback(
      ctx,
      mode,
      fn,
      array.element,
    );
    return {
      kind: "call",
      cat: "Bool",
      param: overValues(ctx, `${mode}Values`, array, callbackSpec),
    };
  }
  const all = mode === "all";
  const reduced = await reduce(ctx, array, fn, all ? REDUCE.All : REDUCE.Any);
  if (reduced) return { kind: "call", cat: "Bool", param: reduced };

  const tpl = await compilePredicateTemplate(
    ctx,
    fn,
    `@${mode}!`,
    categoryFromAbiType(array.element.type),
  );
  // The predicate ignores the accumulator. The first element window may
  // double as its slot because the element wins on overlap.
  return {
    kind: "call",
    cat: "Bool",
    param: foldParam(
      ctx,
      "foldWords",
      array.words,
      tpl.target,
      tpl.template,
      tpl.elemOffsets[0],
      tpl.elemOffsets,
      all ? 1n : 0n,
      all ? FOLD_EXIT.All : FOLD_EXIT.Any,
    ),
  };
}

export async function compileFilter(
  ctx: CompileCtx,
  node: HelperFunctionNode,
  mode: "filter" | "count",
): Promise<Operand> {
  const [source, fn] = node.args;
  const array = await typedArrayArg(ctx, source, `${mode}!`);
  const { callbackSpec, output } = await predicateCallback(
    ctx,
    mode,
    fn,
    array.element,
  );
  if (mode === "count") {
    const reduced = await reduce(ctx, array, fn, REDUCE.Count);
    if (reduced) return { kind: "call", cat: "Uint", param: reduced };
  }
  if (array.words) {
    const tpl = await wordCallbackTemplate(ctx, fn, [array.element], output, {
      checkedBool: true,
    });
    if (tpl) {
      const param = filterWordsParam(
        ctx,
        array.words,
        tpl.target,
        tpl.template,
        tpl.elemOffsets,
      );
      return mode === "count"
        ? { kind: "call", cat: "Uint", param: wordCountParam(ctx, param) }
        : {
            kind: "call",
            cat: "Bytes",
            param,
            collection: { element: array.element, transport: "words" },
          };
    }
  }
  const kept = packedArrayOperand(
    ctx,
    overValues(ctx, "filterValues", array, callbackSpec),
    array.element,
    { validated: true },
  );
  return mode === "count"
    ? {
        kind: "call",
        cat: "Uint",
        param: arrayLengthParam(
          ctx,
          typedArrayFromOperand(ctx, kept, "count!"),
        ),
      }
    : kept;
}
