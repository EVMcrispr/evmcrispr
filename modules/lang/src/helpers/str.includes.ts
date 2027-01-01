import { defineHelper, ErrorException } from "@evmcrispr/sdk";
import { liveRead } from "@evmcrispr/sdk/onchain";
import { includesParam } from "@evmcrispr/sdk/onchain/compiler";
import type Lang from "..";
import { byteSource, stringArg } from "../utils/onchain";

export default defineHelper({
  name: "str.includes",
  inTitles: true,
  description:
    "Check whether a string contains a substring (exact byte sequence, case-sensitive).",
  compileDescription:
    "The substring may be a live call. Every string contains the empty string.",
  returnType: "bool",
  args: [
    {
      name: "value",
      compileType: ["string", "bytes"],
      type: "string",
      description: "Source string",
    },
    {
      name: "item",
      type: "string",
      description: "Substring to search for",
    },
  ],
  async run(_: Lang, { value: { value }, item: { value: item } }) {
    return String(value).includes(String(item));
  },
  compile: async (ctx, node) => {
    if (node.args.length !== 2) {
      throw new ErrorException(
        '@str.includes! expects (call part), e.g. @str.includes!($pool::name() "LP")',
      );
    }
    const source = await byteSource(ctx, "str.includes!", node.args[0]);
    const { part } = await stringArg(
      ctx,
      node.args[1],
      "str.includes!",
      "part",
    );
    return liveRead(includesParam(ctx, source, part), "bool");
  },
});
