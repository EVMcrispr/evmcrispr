import { defineHelper, ErrorException, text } from "@evmcrispr/sdk";
import { OP_SELECTORS, opReadParam } from "@evmcrispr/sdk/onchain";
import type Lang from "..";
import { byteSource } from "../utils/onchain";

export default defineHelper({
  name: "str.lower",
  inTitles: true,
  description:
    "Convert ASCII letters in a string to lowercase; preserve other characters.",
  compileDescription:
    "Maps ASCII letters only; every other byte passes through unchanged.",
  returnType: "string",
  args: [
    {
      name: "s",
      type: "string",
      description: "Source string",
    },
  ],
  async run(_: Lang, { s: { value: s } }) {
    return text(String(s).replace(/[A-Z]/g, (letter) => letter.toLowerCase()));
  },
  compile: async (ctx, node) => {
    if (node.args.length !== 1) {
      throw new ErrorException(
        "@str.lower! expects a single call argument, e.g. @str.lower!($pool::!{symbol()(string)})",
      );
    }
    const source = await byteSource(ctx, "str.lower!", node.args[0]);
    return {
      kind: "call",
      param: opReadParam(ctx, OP_SELECTORS.toLower, [source]),
      cat: "String",
    };
  },
});
