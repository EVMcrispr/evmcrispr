import { asCondition, defineHelper, ErrorException, Num } from "@evmcrispr/sdk";
import type Lang from "..";
import { compileFilter } from "../utils/predicates";

export default defineHelper({
  name: "count",
  description: "Count the elements of an array that satisfy the predicate.",
  returnType: "number",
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
  async run(_: Lang, { arr, fn }) {
    let count = 0n;
    for (const item of arr) {
      const passes = asCondition(
        await fn(item),
        "@count: what the predicate returns",
      );
      if (passes) count++;
    }
    return Num(count);
  },
  compile: async (ctx, node) => {
    if (node.args.length !== 2) {
      throw new ErrorException(
        "@count! expects (call predicate), e.g. @count!($vault::!{caps()(uint256[])} @ge100!) with def @ge100! [x!: number] bool @bool!($x! >= 100)",
      );
    }
    return compileFilter(ctx, node, "count");
  },
});
