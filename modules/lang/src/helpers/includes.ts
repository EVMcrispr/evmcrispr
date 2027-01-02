import { defineHelper, ErrorException, valueEq } from "@evmcrispr/sdk";
import { compileMembership } from "@evmcrispr/sdk/onchain/compiler";
import type Lang from "..";
import { arrayArg } from "../utils/genericCollections";

export default defineHelper({
  name: "includes",
  description: "Check whether an array contains an element.",
  compileDescription:
    "The element may be constant or live. Generic arrays compare canonical ABI values, preserving dynamic tuple and array boundaries.",
  returnType: "bool",
  args: [
    {
      name: "value",
      type: "array",
      description: "Source array",
    },
    {
      name: "item",
      type: "any",
      description: "Element to search for",
    },
  ],
  async run(_: Lang, { value, item }) {
    return value.some((el: unknown) => valueEq(el, item));
  },
  compile: async (ctx, node) => {
    if (node.args.length !== 2) {
      throw new ErrorException(
        "@includes! expects (call item), e.g. @includes!($safe::!{getOwners()(address[])} @me)",
      );
    }
    const array = await arrayArg(ctx, node.args[0], "includes!");
    return compileMembership(ctx, array, node.args[1]);
  },
});
