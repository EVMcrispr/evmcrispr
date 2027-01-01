import type { Node } from "@evmcrispr/sdk";
import { defineHelper, unwrap } from "@evmcrispr/sdk";
import {
  compileExpr,
  compileOperand,
  isLiveArg,
  isRuntimeValue,
  operandNode,
} from "@evmcrispr/sdk/onchain";
import type Std from "..";
import { evaluateBoolExpr, validateNoEmbeddedOps } from "./_expr";

/** Only explicit conversion can consume the text "true" or "false". */
function convert(tokens: unknown[], nodes: Node[]) {
  if (tokens.length === 1) {
    validateNoEmbeddedOps(tokens[0], "boolean");
    const word = unwrap(tokens[0]);
    if (word === "true" || word === "false") return word === "true";
  }
  return evaluateBoolExpr(tokens, nodes);
}

export default defineHelper({
  name: "bool",
  inTitles: true,
  description:
    "Evaluate a boolean expression, or convert the text `true` or `false` to a boolean.",
  compileDescription:
    "Composes live comparisons with on-chain logic: `and`, `or`, `xor` and `not`.",
  returnType: "bool",
  args: [
    {
      // Stays "any": bool expressions legitimately embed number-, string-
      // and bytes32-returning helpers as comparison operands, so any
      // narrower type would either hide valid helpers or (with "string")
      // disable filtering.
      name: "tokens",
      type: "any",
      rest: true,
      description: "Boolean expression (e.g. `$a > 0 and $b < 100`)",
    },
  ],
  async run(_: Std, { tokens }, { node }) {
    return convert(tokens, node.args);
  },
  async compile(ctx, node) {
    const [only] = node.args;
    if (node.args.length === 1 && !isLiveArg(ctx, only))
      return convert([await ctx.interpreters.interpretNode(only)], node.args);
    if (node.args.length === 1) {
      const value = await compileOperand(ctx, only);
      if (!isRuntimeValue(value)) return convert([value], node.args);
      return compileExpr(ctx, [operandNode(value)], "bool");
    }
    return compileExpr(ctx, node.args, "bool");
  },
});
