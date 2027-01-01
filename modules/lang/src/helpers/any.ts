import { defineHelper, ErrorException } from "@evmcrispr/sdk";
import type Lang from "..";
import { compileQuantifier, quantify } from "../utils/predicates";

export default defineHelper<Lang>({
  name: "any",
  description: "Whether at least one element satisfies the predicate.",
  compileDescription:
    "Predicates return bool and stop at the first decisive result. Supports typed dynamic arrays and word-specialized predicates.",
  returnType: "bool",
  args: [
    {
      name: "arr",
      type: "array",
      description: "Source array",
    },
    {
      name: "fn",
      type: "helper",
      description: "Predicate helper returning bool",
    },
  ],
  run: (_, { arr, fn }) => quantify("any", arr, fn),
  compile: async (ctx, node) => {
    if (node.args.length !== 2) {
      throw new ErrorException(
        "@any! expects (call predicate), e.g. @any!($vault::!{caps()(uint256[])} @isZero!) with def @isZero! [x!: number] bool @bool!($x! == 0)",
      );
    }
    return compileQuantifier(ctx, node, "any");
  },
});
