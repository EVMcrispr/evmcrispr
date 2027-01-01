import { defineHelper } from "@evmcrispr/sdk";
import type Std from "..";
import { evaluateArithmeticExpr } from "./_expr";

export default defineHelper<Std>({
  name: "num",
  inTitles: true,
  description:
    "Evaluate arithmetic exactly, as a rational number: nothing is rounded.",
  returnType: "number",
  args: [
    {
      name: "tokens",
      type: "any",
      rest: true,
      description: "Arithmetic expression (e.g. `$a / $b * 2`)",
    },
  ],
  run: async (_, { tokens }, { node }) =>
    evaluateArithmeticExpr(tokens ?? [], node.args),
});
