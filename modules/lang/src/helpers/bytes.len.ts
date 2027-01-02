import { defineHelper, Num, wholeBytes } from "@evmcrispr/sdk";
import type Lang from "..";
import { byteOperation } from "../utils/onchain";

export default defineHelper({
  name: "bytes.len",
  description:
    "Byte length of a bytes value (a UTF-8 character may span several bytes).",
  returnType: "number",
  args: [
    {
      name: "value",
      compileType: ["string", "bytes"],
      type: "bytes",
      description: "Source bytes or string value",
    },
  ],
  async run(_: Lang, { value: { value } }) {
    return Num(BigInt((wholeBytes(value).length - 2) / 2));
  },
  compile: byteOperation("length"),
});
