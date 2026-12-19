import { defineHelper, ErrorException } from "@evmcrispr/sdk";
import {
  lensedDataOperand,
  OP_SELECTORS,
  opReadParam,
} from "@evmcrispr/sdk/onchain";
import {
  chainArgWithLens,
  requireBytesLike,
} from "@evmcrispr/sdk/onchain/compiler";
import type Lang from "..";

export default defineHelper<Lang>({
  name: "str.lower",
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
  async run(_, { s }) {
    return String(s).replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  },
  compile: async (ctx, node) => {
    if (node.args.length !== 1) {
      throw new ErrorException(
        "@str.lower! expects a single call argument, e.g. @str.lower!($pool::!{symbol()(string)})",
      );
    }
    const arg = await chainArgWithLens(ctx, "str.lower!", node.args[0]);
    requireBytesLike(arg, "str.lower!");
    return {
      kind: "call",
      param: opReadParam(ctx, OP_SELECTORS.toLower, [
        lensedDataOperand(ctx, arg),
      ]),
      cat: "String",
    };
  },
});
