import { defineHelper, ErrorException } from "@evmcrispr/sdk";
import type Lang from "..";
import { concatOperands } from "../utils/onchain";

export default defineHelper<Lang>({
  name: "str.concat",
  inTitles: true,
  description: "Concatenate strings together.",
  compileDescription:
    "Live parts remain unresolved until execution; each input is resolved once when the calldata is assembled.",
  returnType: "string",
  args: [
    {
      name: "first",
      type: "string",
      description: "First string segment",
    },
    {
      name: "rest",
      type: "string",
      description: "Strings to append",
      rest: true,
    },
  ],
  async run(_, { first, rest }) {
    return [first, ...rest].join("");
  },
  compile: async (ctx, node) => {
    if (node.args.length < 2) {
      throw new ErrorException(
        '@str.concat! expects at least two parts, e.g. @str.concat!("v" $reg::version())',
      );
    }
    return concatOperands(ctx, "str.concat!", node.args);
  },
});
