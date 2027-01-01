import { defineHelper, ErrorException, NodeType, unwrap } from "@evmcrispr/sdk";
import { compileExpr } from "@evmcrispr/sdk/onchain";
import type Std from "..";
import { evaluateBoolExpr, validateNoEmbeddedOps } from "./_expr";

/** The boolean a text says, when it is asked for with `@bool("true")`. */
const fromText = (value: unknown): boolean | undefined =>
  value === "true" ? true : value === "false" ? false : undefined;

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
    if (!tokens || tokens.length === 0) {
      throw new ErrorException("@bool requires at least one argument");
    }
    if (tokens.length === 1) {
      validateNoEmbeddedOps(tokens[0], "boolean");
      return fromText(unwrap(tokens[0])) ?? evaluateBoolExpr(tokens, node.args);
    }
    return evaluateBoolExpr(tokens, node.args);
  },
  // On-chain face: syntax entry point into the expression engine, which
  // stays central — the shunting-yard over raw nodes is shared with
  // @calc! and the assert command.
  compile: async (ctx, node) => {
    const [only, ...rest] = node.args;
    if (only?.type === NodeType.StringLiteral && rest.length === 0) {
      const value = fromText(await ctx.interpreters.interpretNode(only));
      if (value !== undefined) return { kind: "const", cat: "Bool", value };
    }
    return compileExpr(ctx, node.args, "bool");
  },
});
