import { defineHelper, ErrorException, Num } from "@evmcrispr/sdk";
import { byteLenParamOf } from "@evmcrispr/sdk/onchain";
import type Lang from "..";
import { byteSource } from "../utils/onchain";

export default defineHelper({
  name: "str.len",
  inTitles: true,
  description: "Length of a string in UTF-8 bytes.",
  compileDescription:
    "Counts bytes, so a multi-byte UTF-8 character counts more than once.",
  returnType: "number",
  args: [
    {
      name: "value",
      type: "string",
      description: "Source string",
    },
  ],
  async run(_: Lang, { value: { value } }) {
    return Num(BigInt(new TextEncoder().encode(String(value)).length));
  },
  // Same splice as @bytes.len!: the measured quantity on-chain is the
  // payload byte length.
  compile: async (ctx, node) => {
    if (node.args.length !== 1) {
      throw new ErrorException("@str.len! expects a single call argument");
    }
    const source = await byteSource(ctx, "str.len!", node.args[0]);
    return {
      kind: "call",
      param: byteLenParamOf(ctx, source),
      cat: "Uint",
    };
  },
});
