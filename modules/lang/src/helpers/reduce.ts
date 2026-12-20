import type { CallExpressionNode, HelperFunctionNode } from "@evmcrispr/sdk";
import {
  checkedRange,
  defineHelper,
  ErrorException,
  encodeParams,
  NodeType,
} from "@evmcrispr/sdk";
import {
  canonicalBytesParam,
  compileOperand,
  isBangHelperNode,
  opSelector,
  toWord,
  unwrapBytesParam,
} from "@evmcrispr/sdk/onchain";
import {
  arrayValuesParam,
  canonicalArgSpec,
  categoryFromAbiType,
  collectionReadParam,
  compileArgSpecs,
  compileCallValue,
  compileCollectionCallback,
  constIntArg,
  FOLD_EXIT,
  foldParam,
  formatParamType,
  lookupOnchainDef,
} from "@evmcrispr/sdk/onchain/compiler";
import type { AbiFunction, AbiParameter, Hex } from "viem";
import { parseAbiItem } from "viem";
import type Lang from "..";
import { arrayArg, constantType } from "../utils/genericCollections";
import { wordsArg } from "../utils/onchain";
import { wordCallbackTemplate } from "../utils/wordCallback";

/**
 * Binary Operations lambdas a fold accumulator composes with.
 *
 * The template is a left fold, `f(<accumulator at 4>, <element at 36>)`,
 * so a reducer earns a place here only if it is COMMUTATIVE and
 * ASSOCIATIVE over 256-bit words. Then neither the argument order nor the
 * bracketing can change the answer, and the window convention stays
 * invisible to the script.
 *
 * That is why the non-commutative ops stay out. `sub`, `div`, `mod`,
 * `exp`, `shl` and `shr` would all encode fine — `foldParam` takes the
 * two window offsets independently, so `(36n, 4n)` even gives the flipped
 * order for free — but `@reduce!(caps sub 1000)` computes
 * `((1000 - c0) - c1) …` while half of readers will picture `c - acc`,
 * and the two differ silently in the value rather than loudly in a
 * revert. They can come back once the language can say which side the
 * accumulator sits on.
 *
 * `absDiff` is commutative but not associative, so a left fold over it is
 * a distance chain with no statable meaning.
 */
const REDUCERS = [
  "add",
  "mul",
  "min",
  "max",
  "bitAnd",
  "bitOr",
  "bitXor",
] as const;

/** Reducers whose signed overload exists (the intersection of REDUCERS
 *  with SIGNED_OVERLOADS). The bitwise three are word operations with no
 *  signed reading, so they stay unsigned over an `int256[]` too. */
const SIGNED_REDUCERS = new Set(["add", "mul", "min", "max"]);

/** Comparisons are binary `(uint256,uint256)` Operations functions too, so
 *  they would encode — but folding a comparison IS `@all!`/`@any!`, which
 *  already exist with the right exit modes. Named so the error can say so
 *  instead of listing the whole vocabulary. */
const COMPARISONS = new Set(["eq", "ne", "lt", "gt", "le", "ge", "bitSet"]);

const UINT_MAX = 2n ** 256n - 1n;
const INT_MIN = -(2n ** 255n);
const INT_MAX = 2n ** 255n - 1n;

/**
 * The initial accumulator that makes a reducer collapse: fold anything
 * with it and the answer is still it. A non-absorbing initial value is a
 * legitimate clamp (`min 500` is "the smallest cap, but no more than
 * 500"), so only the absorbing one is worth rejecting.
 *
 * It depends on the overload, which is why this is a function of `signed`
 * rather than a table. Nothing is below 0 in unsigned order, so
 * `min 0` collapses — but in signed order 0 is an ordinary clamp and only
 * the most negative word absorbs.
 */
function absorbingInit(
  name: string,
  signed: boolean,
): { word: bigint; identity: string } | undefined {
  switch (name) {
    case "mul":
      return { word: 0n, identity: "1" };
    case "bitAnd":
      return { word: 0n, identity: "a word of all ones" };
    case "bitOr":
      return { word: UINT_MAX, identity: "0" };
    case "min":
      return signed
        ? { word: INT_MIN, identity: "the largest signed word" }
        : { word: 0n, identity: "the largest word" };
    case "max":
      return signed
        ? { word: INT_MAX, identity: "the smallest signed word" }
        : { word: UINT_MAX, identity: "0" };
    default:
      // add and bitXor have no absorbing element.
      return undefined;
  }
}

export default defineHelper<Lang>({
  name: "reduce",
  description: "Reduce an array to a single value by applying a helper.",
  compileDescription:
    "Accumulator comes first. Generic values and repeated accumulators accept composed ABI-typed definitions; word folds also accept associative operator names.",
  returnType: "any",
  args: [
    {
      name: "arr",
      type: "array",
      description: "Source array",
    },
    {
      name: "fn",
      type: "helper",
      description: "Reducer helper receiving `(accumulator, element)`",
    },
    { name: "initial", type: "any", description: "Initial accumulator value" },
  ],
  async run(_, { arr, fn, initial }) {
    let acc = initial;
    for (const item of arr) {
      acc = await fn(acc, item);
    }
    return acc;
  },
  compile: async (ctx, node) => {
    if (node.args.length !== 3) {
      throw new ErrorException(
        "@reduce! expects (call fn initial), e.g. @reduce!($vault::!{caps()(uint256[])} add 0)",
      );
    }
    const array = await arrayArg(ctx, node.args[0], "reduce!");
    const named =
      node.args[1]?.type === NodeType.HelperFunctionExpression
        ? lookupOnchainDef(ctx, node.args[1].name)
        : undefined;
    if (!array.words || named) {
      let accumulator: AbiParameter | undefined =
        named?.argDefs[0]?.abiType ?? named?.returnAbiType;
      const body = named?.bodyNode as CallExpressionNode | undefined;
      if (
        !accumulator &&
        body?.type === NodeType.CallExpression &&
        body.inputTypes &&
        body.outputTypes
      ) {
        const direct = parseAbiItem(
          `function ${body.method}${body.inputTypes} view returns ${body.outputTypes}`,
        ) as AbiFunction;
        if (direct.outputs.length === 1) accumulator = direct.outputs[0];
      }
      if (!accumulator) {
        const initialNode = node.args[2];
        if (initialNode.type === NodeType.CallExpression) {
          accumulator = (
            await compileCallValue(ctx, initialNode as CallExpressionNode)
          ).terminal;
        } else if (isBangHelperNode(initialNode)) {
          const initial = await compileOperand(ctx, initialNode);
          accumulator = initial.kind === "call" ? initial.abiType : undefined;
          accumulator ??= {
            type:
              initial.cat === "Int"
                ? "int256"
                : initial.cat === "Uint"
                  ? "uint256"
                  : initial.cat === "Bool"
                    ? "bool"
                    : initial.cat === "Address"
                      ? "address"
                      : initial.cat === "String"
                        ? "string"
                        : "bytes",
          };
        } else {
          accumulator = constantType(
            await ctx.interpreters.interpretNode(initialNode),
          );
          // A generic numeric accumulator initialized by a positive literal
          // inherits signed array arithmetic, just as the word fold does.
          if (
            accumulator.type === "uint256" &&
            /^int\d*$/.test(array.element.type) &&
            named?.argDefs[0]?.type === "number"
          )
            accumulator = { type: "int256" };
        }
      }
      const fn: AbiFunction = {
        type: "function",
        name: "initial",
        stateMutability: "pure",
        inputs: [accumulator],
        outputs: [accumulator],
      };
      const { callbackSpec, output } = await compileCollectionCallback(
        ctx,
        node.args[1],
        [accumulator, array.element],
      );
      if (formatParamType(output) !== formatParamType(accumulator))
        throw new ErrorException(
          "@reduce! callback must preserve the accumulator ABI type",
        );
      const specs = await compileArgSpecs(
        ctx,
        [node.args[2]],
        { ...fn, inputs: [accumulator] },
        "reduce initial",
      );
      const initial = specs[0];
      const tpl =
        array.words && initial.kind === "value"
          ? await wordCallbackTemplate(
              ctx,
              node.args[1],
              [accumulator, array.element],
              output,
            )
          : undefined;
      if (tpl && initial.kind === "value") {
        const encoded = encodeParams(
          [accumulator],
          [initial.value] as never,
          "reduce initial",
        );
        return {
          kind: "call",
          param: foldParam(
            ctx,
            "foldWords",
            array.words!,
            tpl.target,
            tpl.template,
            tpl.accOffset ?? tpl.elemOffsets[0],
            tpl.elemOffsets,
            BigInt(encoded),
            FOLD_EXIT.Full,
          ),
          cat: categoryFromAbiType(output.type),
          abiType: output,
        };
      }
      const initialSpec =
        initial.kind === "value"
          ? {
              kind: "value" as const,
              value: encodeParams(
                [accumulator],
                [initial.value] as never,
                "reduce initial",
              ),
            }
          : canonicalArgSpec(
              ctx,
              { type: "bytes" },
              canonicalBytesParam(ctx, initial.param),
            );
      const result = collectionReadParam(ctx, "foldValues", [
        { kind: "value", value: formatParamType(array.element) },
        { kind: "value", value: formatParamType(accumulator) },
        canonicalArgSpec(
          ctx,
          { type: "bytes[]" },
          arrayValuesParam(ctx, array),
        ),
        initialSpec,
        callbackSpec,
      ]);
      return {
        kind: "call",
        param: unwrapBytesParam(ctx, result),
        cat:
          output.type.startsWith("tuple") || output.type.includes("[")
            ? "Bytes"
            : categoryFromAbiType(output.type),
        abiType: output,
        ...(output.type.endsWith("[]")
          ? {
              collection: {
                element: { ...output, type: output.type.slice(0, -2) },
                transport: "abi" as const,
              },
            }
          : {}),
      };
    }
    const { payload, elemType } = await wordsArg(ctx, node.args[0], "reduce!");
    const elemCat = categoryFromAbiType(elemType);

    const fnNode = node.args[1];

    let name: string | undefined;
    if (fnNode.type === NodeType.HelperFunctionExpression) {
      name = (fnNode as HelperFunctionNode).name.replace(/!$/, "");
    } else {
      const value = await ctx.interpreters.interpretNode(fnNode);
      if (typeof value === "string") name = value;
    }
    if (name && COMPARISONS.has(name)) {
      throw new ErrorException(
        `@reduce! folds values, not comparisons — folding \`${name}\` over the elements is what @all! and @any! already do, with the exit that stops early`,
      );
    }
    if (!name || !(REDUCERS as readonly string[]).includes(name)) {
      throw new ErrorException(
        `@reduce! reduces with a binary Operations lambda — one of ${REDUCERS.join(", ")} — got ${name ?? "an unsupported reducer"}. Order-sensitive operations are excluded as BARE names because the accumulator is always the LEFT argument and a wrong guess about the side would change the value silently. Name it instead and the order is written down: def @subFrom! \`$acc: number $e: number -> number\` @calc!($acc - $e)`,
      );
    }
    const init = await constIntArg(ctx, "reduce!", "initial", node.args[2]);
    // The elements' own signedness picks the overload. Without it `min`
    // over an int256[] would read two's-complement negatives as huge
    // positives and return the wrong element. The bitwise reducers have
    // no signed reading, so they stay on the uint256 overload either way.
    const signed = elemCat === "Int" && SIGNED_REDUCERS.has(name);
    // The initial value has to be a number those elements could hold: -1
    // over a uint256[] would be read as the largest one. A bitwise reducer
    // takes a mask, where -1 is the word of all ones.
    if (SIGNED_REDUCERS.has(name)) checkedRange(init, signed);
    const absorbing = absorbingInit(name, signed);
    // Compared as WORDS, so `-1` and `2^256 - 1` are recognised as the
    // same accumulator rather than two spellings that behave alike.
    if (absorbing && toWord(init) === toWord(absorbing.word)) {
      throw new ErrorException(
        `@reduce! with \`${name}\` and that initial accumulator always yields the accumulator itself — the identity for \`${name}\` over these elements is ${absorbing.identity}`,
      );
    }
    // <fn>(<accumulator>, <element>): accumulator window at 4, element
    // window at 36 — the canonical foldWords convention.
    const template: Hex = `0x${opSelector(name, signed).slice(2)}${toWord(0n).slice(2)}${toWord(0n).slice(2)}`;
    return {
      kind: "call",
      param: foldParam(
        ctx,
        "foldWords",
        payload,
        ctx.operators,
        template,
        4n,
        [36n],
        init,
        FOLD_EXIT.Full,
      ),
      cat: signed ? "Int" : "Uint",
    };
  },
});
