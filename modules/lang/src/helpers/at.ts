import {
  type CallExpressionNode,
  defineHelper,
  ErrorException,
  NodeType,
} from "@evmcrispr/sdk";
import {
  canonicalBytesParam,
  constBigInt,
  isBangHelperNode,
  isRuntimeValue,
  lensedDataOperand,
  liveRead,
  rawParam,
  toWord,
  unwrapBytesParam,
} from "@evmcrispr/sdk/onchain";
import {
  arrayValuesParam,
  canonicalArgSpec,
  collectionReadParam,
  compileCallSelection,
  compileCheckedExpr,
  compileOnchainHelper,
  encodeValuesParam,
  formatParamType,
  formatReturnTuple,
  typedArrayFromOperand,
  typedArrayFromValue,
} from "@evmcrispr/sdk/onchain/compiler";
import type Lang from "..";
import {
  arrayArg,
  indexedNav,
  indexParam,
  indexValue,
  typedValueOperand,
} from "../utils/genericCollections";

export default defineHelper({
  name: "at",
  description: "Access an element by index in an array.",
  compileDescription:
    "Accepts a constant or live signed index; negative indices count from the end and out-of-range indices revert.",
  returnType: "any",
  args: [
    {
      name: "value",
      type: "array",
      description: "Source array",
    },
    {
      name: "index",
      type: "number",
      description: "Zero-based index (negative counts from the end)",
    },
  ],
  async run(_: Lang, { value, index }) {
    const i = Number(indexValue(index));
    const resolved = i < 0 ? value.length + i : i;

    if (resolved < 0 || resolved >= value.length) {
      throw new ErrorException(
        `@at: index ${i} out of bounds for length ${value.length}`,
      );
    }

    return value[resolved];
  },
  compile: async (ctx, node) => {
    if (node.args.length !== 2) {
      throw new ErrorException(
        "@at! expects (call index), e.g. @at!($safe::!{getOwners()(address[])} 0)",
      );
    }
    let array: Awaited<ReturnType<typeof arrayArg>>;
    if (isBangHelperNode(node.args[0])) {
      const operand = await compileOnchainHelper(ctx, node.args[0]);
      if (
        isRuntimeValue(operand) &&
        !operand.collection &&
        operand.abiType.type === "tuple" &&
        "components" in operand.abiType
      ) {
        const components = operand.abiType.components;
        if (components.length !== 2)
          throw new ErrorException(
            "@at! tuple projection currently requires a pair",
          );
        const index = await compileCheckedExpr(ctx, [node.args[1]]);
        if (isRuntimeValue(index))
          throw new ErrorException(
            "@at! a heterogeneous tuple requires a constant index to determine its result type",
          );
        const n = constBigInt(index);
        const lane = n < 0n ? n + 2n : n;
        if (lane < 0n || lane > 1n)
          throw new ErrorException("@at! tuple index out of bounds");
        const values = collectionReadParam(ctx, "unzipValues", [
          { kind: "value", value: formatParamType(components[0]) },
          { kind: "value", value: formatParamType(components[1]) },
          canonicalArgSpec(
            ctx,
            { type: "bytes[]" },
            encodeValuesParam(ctx, [canonicalBytesParam(ctx, operand.param)]),
          ),
          { kind: "word", param: rawParam(toWord(lane)) },
        ]);
        return typedValueOperand(
          unwrapBytesParam(
            ctx,
            indexedNav(ctx, values, "(bytes[])", [0n], rawParam(toWord(0n))),
          ),
          components[Number(lane)],
        );
      }
      array = typedArrayFromOperand(ctx, operand, "at!");
    } else if (node.args[0].type === NodeType.CallExpression) {
      const arg = await compileCallSelection(
        ctx,
        node.args[0] as CallExpressionNode,
      );
      if (!arg.path && arg.outputs.length > 1)
        throw new ErrorException(
          "@at! needs a single array return value; select one with a lens",
        );
      const type = arg.terminal ?? arg.outputs[0];
      if (!type || !/\[\d*\]$/.test(type.type))
        throw new ErrorException("@at! needs an array value");
      const element = { ...type, type: type.type.replace(/\[\d*\]$/, "") };
      if (!element.type.startsWith("tuple") && !element.type.includes("[")) {
        const index = await indexParam(ctx, node.args[1]);
        return liveRead(
          indexedNav(
            ctx,
            arg.param,
            formatReturnTuple(arg.outputs),
            (arg.path ?? [0]).map(BigInt),
            index,
          ),
          element,
        );
      }
      array = typedArrayFromValue(
        ctx,
        lensedDataOperand(ctx, arg),
        type,
        "at!",
      );
    } else {
      array = await arrayArg(ctx, node.args[0], "at!");
    }
    const index = await indexParam(ctx, node.args[1]);
    const element = array.element;
    const scalar =
      !element.type.startsWith("tuple") && !element.type.includes("[");
    const param = scalar
      ? indexedNav(
          ctx,
          array.param,
          `(${formatParamType(element)}[])`,
          [0n],
          index,
        )
      : unwrapBytesParam(
          ctx,
          indexedNav(
            ctx,
            arrayValuesParam(ctx, array),
            "(bytes[])",
            [0n],
            index,
          ),
        );
    return typedValueOperand(param, element);
  },
});
