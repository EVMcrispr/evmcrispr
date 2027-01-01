import { defineHelper, Num } from "@evmcrispr/sdk";
import type Lang from "..";
import { byteOperation } from "../utils/onchain";

export default defineHelper({
  name: "str.len",
  inTitles: true,
  description: "Length of a string in UTF-8 bytes.",
  compileDescription:
    "Counts bytes, so a multi-byte UTF-8 character counts more than once.",
  returnType: "number",
  args: [
    {
      name: "value",
      compileType: ["string", "bytes"],
      type: "string",
      description: "Source string",
    },
  ],
  async run(_: Lang, { value: { value } }) {
    return Num(BigInt(new TextEncoder().encode(value).length));
  },
  compile: byteOperation("length"),
});
