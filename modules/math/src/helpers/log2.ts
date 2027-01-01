import { defineHelper, log2, Num } from "@evmcrispr/sdk";
import type { Scalar } from "@evmcrispr/sdk/onchain";
import {
  constBigInt,
  isRuntimeValue,
  liveRead,
  materializeWord,
  OP_SELECTORS,
  opReadParam,
} from "@evmcrispr/sdk/onchain";
import type MathModule from "..";
import { unsignedOperand } from "../utils";

export default defineHelper({
  name: "log2",
  description:
    "The base-2 logarithm of a whole number, rounded down — the position of its highest set bit, so it also gives a bit length. Undefined at zero.",
  returnType: "number",
  args: [
    {
      name: "value",
      type: "number",
      description: "Whole number above zero",
    },
  ],
  async run(_module: MathModule, { value }) {
    return Num.fromBigInt(log2(Num(value).toBigInt()));
  },
  compile: async (ctx, node): Promise<Scalar> => {
    const o = await unsignedOperand(
      ctx,
      node.args[0],
      "@log2! needs an unsigned operand",
    );
    if (!isRuntimeValue(o)) {
      return Num.fromBigInt(log2(constBigInt(o)));
    }
    return liveRead(
      opReadParam(ctx, OP_SELECTORS.log2, [materializeWord(ctx, o)]),
      "uint256",
    );
  },
});
