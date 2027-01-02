import {
  defineHelper,
  ErrorException,
  bytes as evmlBytes,
  wholeBytes,
} from "@evmcrispr/sdk";
import type Lang from "..";
import { byteIndex, byteRange } from "../utils/byteIndex";

export default defineHelper({
  name: "bytes.at",
  description: "Access a single byte by index in a bytes value.",
  returnType: "bytes",
  args: [
    {
      name: "value",
      type: "bytes",
      description: "Source bytes value",
    },
    {
      name: "index",
      type: "number",
      description: "Zero-based byte index (negative counts from the end)",
    },
  ],
  async run(_: Lang, { value: { value }, index }) {
    const hex = wholeBytes(value);
    const byteLen = (hex.length - 2) / 2;
    const i = byteIndex(index);
    const resolved = i < 0 ? byteLen + i : i;

    if (resolved < 0 || resolved >= byteLen) {
      throw new ErrorException(
        `@bytes.at: index ${i} out of bounds for ${byteLen} bytes`,
      );
    }

    return evmlBytes(`0x${hex.slice(2 + resolved * 2, 2 + resolved * 2 + 2)}`);
  },
  compile: async (ctx, node) => {
    if (node.args.length !== 2) {
      throw new ErrorException(
        "@bytes.at! expects (call index), e.g. @bytes.at!($oracle::!{blob()(bytes)} 0)",
      );
    }
    return byteRange(ctx, node, "bytes.at!");
  },
});
