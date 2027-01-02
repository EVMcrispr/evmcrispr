import { defineHelper, ErrorException } from "@evmcrispr/sdk";
import { compileNear, withinDelta } from "@evmcrispr/sdk/onchain/compiler";
import type Std from "..";

export default defineHelper({
  name: "near",
  description:
    "Whether two numbers differ by at most a given amount: |a - b| <= delta.",
  compileDescription:
    "Reads the numbers on-chain; the delta may be read there too.",
  returnType: "bool",
  args: [
    {
      name: "a",
      type: "number",
      fractional: true,
      description: "First number",
    },
    {
      name: "b",
      type: "number",
      fractional: true,
      description: "Second number",
    },
    {
      name: "delta",
      type: "number",
      fractional: true,
      description: "The most they may differ by, not negative",
    },
  ],
  async run(_: Std, { a, b, delta }) {
    return withinDelta(a, b, delta);
  },
  async compile(ctx, node) {
    if (node.args.length !== 3)
      throw new ErrorException("@near! takes two numbers and a delta");
    return compileNear(ctx, node.args);
  },
});
