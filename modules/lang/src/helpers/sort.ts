import {
  asNum,
  type Data,
  defineHelper,
  ErrorException,
  NodeType,
  naturalCompare,
  unwrap,
} from "@evmcrispr/sdk";
import {
  liveArray,
  OP_SELECTORS,
  opReadParam,
  opSelector,
  toWord,
} from "@evmcrispr/sdk/onchain";
import {
  abiKind,
  arrayValuesParam,
  canonicalArgSpec,
  collectionReadParam,
  compileCollectionCallback,
  formatParamType,
  mapWordsParam,
  packedArrayOperand,
  typedArrayArg,
} from "@evmcrispr/sdk/onchain/compiler";
import type { Hex } from "viem";
import type Lang from "..";
import { wordsArg } from "../utils/onchain";

type Comparator = (a: Data, b: Data) => Promise<Data | number>;

async function asyncMergeSort(arr: Data[], cmp: Comparator): Promise<Data[]> {
  if (arr.length <= 1) return arr;
  const mid = Math.floor(arr.length / 2);
  // One after the other: `cmp` may be a definition, which has a scope.
  const left = await asyncMergeSort(arr.slice(0, mid), cmp);
  const right = await asyncMergeSort(arr.slice(mid), cmp);
  return asyncMerge(left, right, cmp);
}

async function asyncMerge(
  left: Data[],
  right: Data[],
  cmp: Comparator,
): Promise<Data[]> {
  const result: Data[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const c = await cmp(left[i], right[j]);
    const n = asNum(c);
    if (!n) throw new ErrorException("@sort comparator must return a number");
    if (n.num <= 0n) {
      result.push(left[i++]);
    } else {
      result.push(right[j++]);
    }
  }
  while (i < left.length) result.push(left[i++]);
  while (j < right.length) result.push(right[j++]);
  return result;
}

/** Natural order, used when no comparator is given: numbers compare
 *  numerically, everything else by its string form.
 *
 *  Goes through `naturalCompare` rather than testing `instanceof Num`, which
 *  would miss the raw `bigint` a `uint256[]` read arrives as and sort those
 *  numbers as strings. */
async function naturalOrder(a: unknown, b: unknown): Promise<number> {
  return naturalCompare(a, b);
}

/** The sign bit. Flipping it maps signed order onto unsigned order
 *  exactly, and unlike adding 2^255 it cannot overflow a checked add. */
const SIGN_BIT = 1n << 255n;

function isDirection(v: unknown): v is "asc" | "desc" {
  return v === "asc" || v === "desc";
}

export default defineHelper({
  name: "sort",
  description:
    "Sort an array: ascending by default, `desc` for descending, or by a comparator helper.",
  compileDescription:
    "Supports natural word ordering or an ABI-typed comparator definition, including composed expressions; equal elements retain their order.",
  returnType: "array",
  args: [
    { name: "arr", type: "array", description: "Source array" },
    {
      name: "order",
      type: ["helper", "string"],
      optional: true,
      description:
        "`asc` (default) or `desc`, or a comparator helper returning a number",
    },
  ],
  async run(_: Lang, { arr, order: input }) {
    const order = unwrap(input);
    if (arr.length > 10_000) {
      throw new ErrorException("@sort: maximum array length is 10,000");
    }
    if (
      order !== undefined &&
      !isDirection(order) &&
      typeof order !== "function"
    ) {
      throw new ErrorException(
        `@sort order must be \`asc\`, \`desc\`, or a comparator helper — got ${String(order)}`,
      );
    }
    const cmp: Comparator =
      typeof order === "function"
        ? order
        : order === "desc"
          ? (a, b) => naturalOrder(b, a)
          : naturalOrder;
    return asyncMergeSort([...arr], cmp);
  },
  compile: async (ctx, node) => {
    if (node.args.length > 2) {
      throw new ErrorException(
        "@sort! expects (call order?), e.g. @sort!($safe::!{getOwners()(address[])} desc)",
      );
    }
    if (node.args[1]?.type === NodeType.HelperFunctionExpression) {
      const array = await typedArrayArg(ctx, node.args[0], "sort!");
      const { callbackSpec, output } = await compileCollectionCallback(
        ctx,
        node.args[1],
        [array.element, array.element],
      );
      if (output.type !== "int256")
        throw new ErrorException("@sort! comparator must return int256");
      return packedArrayOperand(
        ctx,
        collectionReadParam(ctx, "sortValues", [
          { kind: "value", value: formatParamType(array.element) },
          canonicalArgSpec(
            ctx,
            { type: "bytes[]" },
            arrayValuesParam(ctx, array),
          ),
          callbackSpec,
        ]),
        array.element,
        { validated: true },
      );
    }
    const { payload, elemType } = await wordsArg(ctx, node.args[0], "sort!");

    let order: "asc" | "desc" = "asc";
    if (node.args[1]) {
      const value = unwrap(await ctx.interpreters.interpretNode(node.args[1]));
      if (!isDirection(value))
        throw new ErrorException(
          "@sort! order must be asc, desc, or a comparator definition",
        );
      order = value;
    }

    // Signed elements sort by their raw word otherwise, which puts every
    // negative after every positive. Flipping the sign bit maps signed
    // order onto unsigned order exactly, so the fix is to flip on the way
    // in and back on the way out: two extra passes, one call per element
    // each, which is why it is only done when the elements are signed.
    const signed = abiKind(elemType) === "Int";
    const flip = (words: typeof payload) => {
      const template: Hex = `0x${opSelector("bitXor").slice(2)}${toWord(0n).slice(2)}${toWord(SIGN_BIT).slice(2)}`;
      return mapWordsParam(ctx, words, ctx.operators, template, [4n]);
    };

    let out = opReadParam(ctx, OP_SELECTORS.sortWords, [
      signed ? flip(payload) : payload,
    ]);
    if (signed) out = flip(out);
    if (order === "desc") {
      out = opReadParam(ctx, OP_SELECTORS.reverseWords, [out]);
    }
    return liveArray(out, { element: { type: elemType }, transport: "words" });
  },
});
