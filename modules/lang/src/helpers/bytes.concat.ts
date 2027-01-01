import { bytes, defineHelper, ErrorException } from "@evmcrispr/sdk";
import type Lang from "..";
import { concatOperands } from "../utils/onchain";

export default defineHelper({
  name: "bytes.concat",
  description: "Concatenate bytes values together.",
  compileDescription:
    "Live parts remain unresolved until execution; each input is resolved once when the calldata is assembled.",
  returnType: "bytes",
  args: [
    {
      name: "first",
      type: "bytes",
      description: "First bytes value",
    },
    {
      name: "rest",
      type: "bytes",
      description: "Bytes values to append",
      rest: true,
    },
  ],
  async run(_: Lang, { first: { value: first }, rest }) {
    const items: string[] = [first, ...rest.map(String)];
    return bytes(`0x${items.map((v) => v.slice(2)).join("")}`);
  },
  compile: async (ctx, node) => {
    if (node.args.length < 2) {
      throw new ErrorException(
        "@bytes.concat! expects at least two parts, e.g. @bytes.concat!(0x1234 $oracle::!{blob()(bytes)})",
      );
    }
    return concatOperands(ctx, "bytes.concat!", node.args);
  },
});
