import { asCondition, defineHelper, ErrorException } from "@evmcrispr/sdk";
import type Lang from "..";
import { compileFilter } from "../utils/predicates";

export default defineHelper<Lang>({
  name: "filter",
  description: "Keep elements of an array for which a helper returns true.",
  compileDescription:
    "Uses a named boolean predicate. Callbacks may compose helpers and ABI calls over typed word or multiword values.",
  returnType: "array",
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
  async run(_, { arr, fn }) {
    const results = [];
    for (const item of arr) {
      const passes = asCondition(
        await fn(item),
        "@filter: what the predicate returns",
      );
      if (passes) {
        results.push(item);
      }
    }
    return results;
  },
  compile: async (ctx, node) => {
    if (node.args.length !== 2) {
      throw new ErrorException(
        "@filter! expects (call predicate), e.g. @filter!($vault::!{caps()(uint256[])} @ge100!) with def @ge100! [x!: number] bool @bool!($x! >= 100)",
      );
    }
    return compileFilter(ctx, node, "filter");
  },
});
