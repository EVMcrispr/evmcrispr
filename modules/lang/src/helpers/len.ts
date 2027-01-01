import {
  type CallExpressionNode,
  defineHelper,
  ErrorException,
  isTagged,
  NodeType,
  Num,
  wholeBytes,
} from "@evmcrispr/sdk";
import {
  isBangHelperNode,
  isRuntimeValue,
  liveRead,
} from "@evmcrispr/sdk/onchain";
import {
  arrayLengthParam,
  compileCallValue,
  compileOnchainHelper,
  lenParam,
  typedArrayArg,
  typedArrayFromOperand,
  typedArrayFromValue,
  wordCountParam,
} from "@evmcrispr/sdk/onchain/compiler";
import type Lang from "..";

export default defineHelper({
  name: "len",
  description:
    "Length of a value: element count for an array, byte length for a string or bytes.",
  returnType: "number",
  args: [
    {
      name: "value",
      type: ["array", "string", "bytes"],
      description: "Source array, string or bytes value",
    },
  ],
  async run(_: Lang, { value }) {
    if (Array.isArray(value)) return Num(BigInt(value.length));
    if (isTagged(value)) {
      if (value.kind === "Text")
        return Num(BigInt(new TextEncoder().encode(value.value).length));
      if (value.kind === "Bytes")
        return Num(BigInt((wholeBytes(value.value).length - 2) / 2));
    }
    throw new ErrorException("@len needs an array, string or bytes value");
  },
  compile: async (ctx, node) => {
    if (node.args.length !== 1) {
      throw new ErrorException("@len! expects a single array or call argument");
    }
    const input = node.args[0];
    if (input.type !== NodeType.CallExpression && !isBangHelperNode(input)) {
      const array = await typedArrayArg(ctx, input, "len!");
      return liveRead(arrayLengthParam(ctx, array), "uint256");
    }
    if (node.args[0] && isBangHelperNode(node.args[0])) {
      const operand = await compileOnchainHelper(ctx, node.args[0]);
      if (
        isRuntimeValue(operand) &&
        operand.collection?.transport === "words" &&
        !operand.collection.lanes
      )
        return liveRead(wordCountParam(ctx, operand.param), "uint256");
      const array = typedArrayFromOperand(ctx, operand, "len!");
      return liveRead(arrayLengthParam(ctx, array), "uint256");
    }
    const { param, terminal } = await compileCallValue(
      ctx,
      input as CallExpressionNode,
    );
    if (/\[\d*\]$/.test(terminal.type)) {
      const array = typedArrayFromValue(ctx, param, terminal, "len!");
      return liveRead(arrayLengthParam(ctx, array), "uint256");
    }
    if (terminal.type !== "string" && terminal.type !== "bytes") {
      throw new ErrorException(
        `@len! needs an array, string or bytes value, got ${terminal.type}`,
      );
    }
    return liveRead(lenParam(ctx, param, [terminal], [0]), "uint256");
  },
});
