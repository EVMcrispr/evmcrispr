import { defineHelper, text } from "@evmcrispr/sdk";
import type Lang from "..";
import { byteOperation } from "../utils/onchain";

export default defineHelper({
  name: "str.lower",
  inTitles: true,
  description:
    "Convert ASCII letters in a string to lowercase; preserve other characters.",
  compileDescription:
    "Maps ASCII letters only; every other byte passes through unchanged.",
  returnType: "string",
  args: [
    {
      name: "s",
      compileType: ["string", "bytes"],
      type: "string",
      description: "Source string",
    },
  ],
  async run(_: Lang, { s: { value: s } }) {
    return text(s.replace(/[A-Z]/g, (letter) => letter.toLowerCase()));
  },
  compile: byteOperation("toLower"),
});
