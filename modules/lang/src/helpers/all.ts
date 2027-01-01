import { defineHelper, ErrorException } from "@evmcrispr/sdk";
import type Lang from "..";
import { compileQuantifier, quantify } from "../utils/predicates";

export default defineHelper<Lang>({
  name: "all",
  description: "Whether every element satisfies the predicate.",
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
  run: (_, { arr, fn }) => quantify("all", arr, fn),
  compile: async (ctx, node) => {
    if (node.args.length !== 2) {
      throw new ErrorException(
        "@all! expects (call predicate), e.g. @all!($vault::!{caps()(uint256[])} @ge100!) with def @ge100! [x!: number] bool @bool!($x! >= 100)",
      );
    }
    return compileQuantifier(ctx, node, "all");
  },
});
