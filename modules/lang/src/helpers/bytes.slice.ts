import {
  defineHelper,
  ErrorException,
  bytes as evmlBytes,
  wholeBytes,
} from "@evmcrispr/sdk";
import type Lang from "..";
import { byteIndex, byteRange } from "../utils/byteIndex";

export default defineHelper({
  name: "bytes.slice",
  description: "Extract a byte range from a bytes value.",
  returnType: "bytes",
  args: [
    {
      name: "value",
      type: "bytes",
      description: "Source bytes or string value",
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
    const bytes = wholeBytes(value).slice(2).match(/.{2}/g) ?? [];
    return evmlBytes(`0x${bytes.slice(s, e).join("")}`);
  },
  compile: async (ctx, node) => {
    if (node.args.length < 2 || node.args.length > 3) {
      throw new ErrorException(
        "@bytes.slice! expects (call start end?), e.g. @bytes.slice!($oracle::!{blob()(bytes)} 0 4)",
      );
    }
    return byteRange(ctx, node, "bytes.slice!");
  },
});
