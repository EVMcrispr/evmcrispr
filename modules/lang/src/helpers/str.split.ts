import { defineHelper, ErrorException, text } from "@evmcrispr/sdk";
import { rawParam, toWord } from "@evmcrispr/sdk/onchain";
import {
  buildCall,
  callParam,
  canonicalArgSpec,
} from "@evmcrispr/sdk/onchain/compiler";
import { type AbiFunction, parseAbiItem } from "viem";
import type Lang from "..";
import { indexedNav, indexParam } from "../utils/genericCollections";
import { byteSource, stringArg } from "../utils/onchain";

export default defineHelper({
  name: "str.split",
  inTitles: true,
  description:
    "Split a string by a delimiter into an array of strings, or select one segment when an index is given.",
  compileDescription:
    "Returns the complete array when no index is supplied; indexed selection supports negative indexes.",
  returnType: ["array", "string"],
  args: [
    {
      name: "s",
      type: "string",
      description: "Source string",
    },
    {
      name: "delim",
      type: "string",
      description: "Exact, non-empty delimiter byte sequence",
    },
    {
      name: "index",
      type: "number",
      optional: true,
      description:
        "Segment to select instead of the whole array: zero-based from the start, or negative from the end (-1 = last, -2 = second-last, and so on)",
    },
  ],
  async run(_: Lang, { s: { value: s }, delim: { value: delim }, index }) {
    if (String(delim).length === 0)
      throw new ErrorException("@str.split delimiter must be non-empty");
    const parts = String(s).split(String(delim));
    if (index === undefined) return parts.map(text);
    const i = Number(index);
    const at = i < 0 ? parts.length + i : i;
    if (!Number.isInteger(i) || at < 0 || at >= parts.length) {
      throw new ErrorException(
        `@str.split index ${index} is out of range for ${parts.length} segments`,
      );
    }
    return text(parts[at]);
  },
  compile: async (ctx, node) => {
    if (node.args.length < 2 || node.args.length > 3) {
      throw new ErrorException(
        "@str.split! expects (call delimiter index), e.g. @str.split!($pool::!{name()(string)} ` ` 1) — segment indexes count from the start (0, 1, …) or from the end (-1, -2, …)",
      );
    }
    const source = await byteSource(ctx, "str.split!", node.args[0]);
    const { part: delimiter, text: delimiterText } = await stringArg(
      ctx,
      node.args[1],
      "str.split!",
      "delimiter",
    );
    if (delimiterText !== undefined && delimiterText.length === 0) {
      throw new ErrorException(
        "@str.split! delimiter must be a non-empty string",
      );
    }
    {
      const fn = parseAbiItem(
        "function split(bytes,bytes) pure returns (bytes[])",
      ) as AbiFunction;
      const delim =
        typeof delimiter === "string"
          ? { kind: "value" as const, value: delimiter }
          : canonicalArgSpec(
              ctx,
              { type: "bytes" },
              "param" in delimiter ? delimiter.param : delimiter,
            );
      const call = buildCall(ctx, fn, [
        canonicalArgSpec(ctx, { type: "bytes" }, source),
        delim,
      ]);
      const param = callParam(
        ctx,
        rawParam(toWord(BigInt(ctx.operators))),
        call,
      );
      if (node.args[2])
        return {
          kind: "call",
          cat: "String",
          param: indexedNav(
            ctx,
            param,
            "(string[])",
            [0n],
            await indexParam(ctx, node.args[2]),
          ),
        };
      return {
        kind: "call",
        cat: "Bytes",
        param,
        collection: { element: { type: "string" }, transport: "abi" },
      };
    }
  },
});
