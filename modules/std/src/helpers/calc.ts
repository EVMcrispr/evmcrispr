import { defineHelper, evaluateCheckedExpression } from "@evmcrispr/sdk";
import { compileCheckedExpr } from "@evmcrispr/sdk/onchain/compiler";
import type Std from "..";

export default defineHelper<Std>({
  name: "calc",
  description:
    "Evaluate whole-number arithmetic as Solidity does: 256 bits, checked for overflow, with // for truncating division.",
  compileDescription: "The same checked arithmetic evaluated on-chain.",
  returnType: "number",
  args: [
    {
      name: "tokens",
      type: "any",
      rest: true,
      description: "Integer arithmetic expression",
    },
  ],
  run: async (_, { tokens }, { node }) =>
    evaluateCheckedExpression(tokens, "trunc", node.args),
  compile: (ctx, node) => compileCheckedExpr(ctx, node.args, "trunc"),
});
