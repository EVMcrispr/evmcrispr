import { defineHelper, ErrorException, Num } from "@evmcrispr/sdk";
import { arithCombine } from "@evmcrispr/sdk/onchain";
import { variadicOperands } from "@evmcrispr/sdk/onchain/compiler";
import type MathModule from "..";

export default defineHelper({
  name: "absDiff",
  description: "Absolute difference |a - b|.",
  compileDescription:
    "Never underflows, so `@absDiff!(a b) <= d` is the composable approximate-equality.",
  returnType: "number",
  args: [
    {
      name: "a",
      type: "number",
      fractional: true,
      description: "First numeric operand",
    },
    {
      name: "b",
      type: "number",
      fractional: true,
      description: "Second numeric operand",
    },
  ],
  async run(_module: MathModule, args) {
    const a = Num(args.a);
    const b = Num(args.b);
    return a.gte(b) ? a.sub(b) : b.sub(a);
  },
  compile: async (ctx, node) => {
    const operands = await variadicOperands(ctx, node, "absDiff!");
    if (operands.length !== 2) {
      throw new ErrorException("@absDiff! takes exactly two operands");
    }
    return arithCombine(ctx, "AbsDiff", operands[0], operands[1]);
  },
});
