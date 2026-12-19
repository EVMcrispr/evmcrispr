import { defineHelper } from "@evmcrispr/sdk";
import { arithCombine } from "@evmcrispr/sdk/onchain";
import { variadicOperands } from "@evmcrispr/sdk/onchain/compiler";
import type MathModule from "..";
import { numericValues } from "../utils";

export default defineHelper<MathModule>({
  name: "max",
  description: "Maximum of two or more values.",
  compileDescription:
    "Operands are written out at the call site, or given as one literal array; an array a call returns has no on-chain form here.",
  returnType: "number",
  args: [
    {
      name: "values",
      type: "any",
      rest: true,
      optional: true,
      description: "Two or more numeric operands (or one array of them)",
    },
  ],
  async run(_module, { values }) {
    const nums = numericValues(values, "max");
    return nums.reduce((acc, v) => (v.gt(acc) ? v : acc));
  },
  compile: async (ctx, node) => {
    const operands = await variadicOperands(ctx, node, "max!");
    return operands.reduce((acc, o) => arithCombine(ctx, "Max", acc, o));
  },
});
