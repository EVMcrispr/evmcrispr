import { defineHelper, ErrorException, isString } from "@evmcrispr/sdk";
import { liveRead } from "@evmcrispr/sdk/onchain";
import { charsetParam } from "@evmcrispr/sdk/onchain/compiler";
import type Lang from "..";
import { byteSource } from "../utils/onchain";

/**
 * Compile a character-class spec into the bitSet bitmap: bit i set ⇔ byte
 * value i allowed. `x-y` spans an inclusive byte range; a dash that is not
 * between two other bytes (leading or trailing) is the literal `-`. The
 * spec is processed as UTF-8 bytes, matching the byte-level fold the
 * Operations contract performs.
 */
export function charsetMask(spec: string): bigint {
  const bytes = new TextEncoder().encode(spec);
  let mask = 0n;
  for (let i = 0; i < bytes.length; i++) {
    if (i + 2 < bytes.length && bytes[i + 1] === 0x2d /* - */) {
      const lo = bytes[i];
      const hi = bytes[i + 2];
      if (lo > hi) {
        throw new ErrorException(
          `invalid @str.charset range "${spec.slice(i, i + 3)}" — the range is reversed`,
        );
      }
      for (let b = lo; b <= hi; b++) mask |= 1n << BigInt(b);
      i += 2;
    } else {
      mask |= 1n << BigInt(bytes[i]);
    }
  }
  return mask;
}

function requireSpec(spec: unknown): string {
  if (!isString(spec) || String(spec).length === 0) {
    throw new ErrorException(
      '@str.charset class must be a non-empty string of allowed characters and ranges, e.g. "a-z0-9-"',
    );
  }
  return String(spec);
}

export default defineHelper({
  name: "str.charset",
  inTitles: true,
  description:
    "Check whether every byte of a string is in a character class (ranges like `a-z0-9-`; a leading or trailing dash is the literal `-`).",
  returnType: "bool",
  args: [
    {
      name: "value",
      compileType: ["string", "bytes"],
      type: "string",
      description: "String to check",
    },
    {
      name: "class",
      type: "string",
      description:
        "Allowed characters and ranges, e.g. `a-z0-9-` (a leading or trailing dash is the literal `-`)",
    },
  ],
  async run(_: Lang, args) {
    const mask = charsetMask(requireSpec(String(args.class)));
    // The same byte-class check the Operations contract folds over: every
    // UTF-8 byte of the value must have its bit set in the mask.
    const bytes = new TextEncoder().encode(String(args.value));
    for (const b of bytes) {
      if ((mask & (1n << BigInt(b))) === 0n) return false;
    }
    return true;
  },
  compile: async (ctx, node) => {
    if (node.args.length !== 2) {
      throw new ErrorException(
        '@str.charset! expects (call class), e.g. @str.charset!($token::symbol() "a-z0-9-")',
      );
    }
    const source = await byteSource(ctx, "str.charset!", node.args[0]);
    const spec = requireSpec(
      await ctx.interpreters.interpretNode(node.args[1]),
    );
    return liveRead(charsetParam(ctx, source, charsetMask(spec)), "bool");
  },
});
