import { defineHelper, ErrorException, text } from "@evmcrispr/sdk";
import { liveRead } from "@evmcrispr/sdk/onchain";
import { replaceParam } from "@evmcrispr/sdk/onchain/compiler";
import type Lang from "..";
import { byteSource, stringArg } from "../utils/onchain";

export default defineHelper({
  name: "str.replace",
  inTitles: true,
  description:
    "Replace all occurrences of a substring (every non-overlapping left-to-right match).",
  compileDescription:
    "The needle and replacement may be live calls; a constant needle must be non-empty, and an empty live one reverts.",
  returnType: "string",
  args: [
    {
      name: "s",
      compileType: ["string", "bytes"],
      type: "string",
      description: "Source string",
    },
    {
      name: "old",
      type: "string",
      description: "Substring to match",
    },
    { name: "replacement", type: "string", description: "Replacement text" },
  ],
  async run(
    _: Lang,
    {
      s: { value: s },
      old: { value: old },
      replacement: { value: replacement },
    },
  ) {
    if (String(old).length === 0) {
      throw new ErrorException(
        "@str.replace needle must be a non-empty string",
      );
    }
    return text(String(s).replaceAll(String(old), () => String(replacement)));
  },
  compile: async (ctx, node) => {
    if (node.args.length !== 3) {
      throw new ErrorException(
        '@str.replace! expects (call old new), e.g. @str.replace!($pool::name() "LP" "Pool")',
      );
    }
    const source = await byteSource(ctx, "str.replace!", node.args[0]);
    const { part: old, text: oldText } = await stringArg(
      ctx,
      node.args[1],
      "str.replace!",
      "needle",
    );
    if (oldText !== undefined && oldText.length === 0) {
      throw new ErrorException(
        "@str.replace! needle must be a non-empty string (the on-chain replace rejects an empty needle)",
      );
    }
    const { part: replacement } = await stringArg(
      ctx,
      node.args[2],
      "str.replace!",
      "replacement",
    );
    return liveRead(replaceParam(ctx, source, old, replacement), "string");
  },
});
