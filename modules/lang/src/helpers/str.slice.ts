import { defineHelper, ErrorException, text } from "@evmcrispr/sdk";
import type Lang from "..";
import { byteIndex, byteRange, decodeStringSlice } from "../utils/byteIndex";

export default defineHelper({
  name: "str.slice",
  inTitles: true,
  description:
    "Extract a UTF-8 byte range, with clamped indexes and complete characters.",
  compileDescription:
    "Slices UTF-8 bytes; ranges cutting through a character are rejected.",
  returnType: "string",
  args: [
    {
      name: "value",
      type: "string",
      description: "Source string or bytes value",
    },
    {
      name: "start",
      type: "number",
      description: "Start index (inclusive; negative counts from the end)",
    },
    {
      name: "end",
      type: "number",
      description:
        "End index (exclusive; negative counts from the end; omitted = to the end)",
      optional: true,
    },
  ],
  async run(_: Lang, { value: { value }, start, end }) {
    const s = byteIndex(start);
    const e = end !== undefined ? byteIndex(end) : undefined;
    return text(
      decodeStringSlice(new TextEncoder().encode(String(value)).slice(s, e)),
    );
  },
  compile: async (ctx, node) => {
    if (node.args.length < 2 || node.args.length > 3) {
      throw new ErrorException(
        "@str.slice! expects (call start end?), e.g. @str.slice!($pool::!{name()(string)} 0 5)",
      );
    }
    return byteRange(ctx, node, "str.slice!");
  },
});
