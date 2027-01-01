import { defineHelper, ErrorException, Num } from "@evmcrispr/sdk";
import { byteLenParamOf } from "@evmcrispr/sdk/onchain";
import type Lang from "..";
import { byteSource } from "../utils/onchain";

export default defineHelper({
  name: "bytes.len",
  description:
    "Byte length of a bytes value (a UTF-8 character may span several bytes).",
  returnType: "number",
  args: [
    {
      name: "value",
      type: "bytes",
      description: "Source bytes or string value",
    },
  ],
  async run(_: Lang, { value: { value } }) {
    return Num(BigInt((String(value).length - 2) / 2));
  },
  compile: async (ctx, node) => {
    if (node.args.length !== 1) {
      throw new ErrorException("@bytes.len! expects a single call argument");
    }
    const source = await byteSource(ctx, "bytes.len!", node.args[0]);
    return {
      kind: "call",
      param: byteLenParamOf(ctx, source),
      cat: "Uint",
    };
  },
});
