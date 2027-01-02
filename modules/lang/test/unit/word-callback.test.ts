import { expect, test } from "bun:test";
import {
  CORE_ADDRESS,
  type CompileCtx,
  liveRead,
  staticCallParam,
} from "@evmcrispr/sdk/onchain";
import {
  ACCUMULATOR_MARKER,
  ELEMENT_MARKER,
} from "@evmcrispr/sdk/onchain/compiler";
import { concatHex } from "viem";
import { wordCallbackTemplate } from "../../src/utils/wordCallback";

test("a word fold keeps the accumulator and both element locations", () => {
  const target = "0x1111111111111111111111111111111111111111";
  const data = concatHex([
    "0x12345678",
    ELEMENT_MARKER,
    ACCUMULATOR_MARKER,
    ELEMENT_MARKER,
  ]);
  const operand = liveRead(staticCallParam(target, data), "uint256");
  const word = { type: "uint256" };
  const ctx = {
    core: CORE_ADDRESS,
    operators: CORE_ADDRESS,
  } as unknown as CompileCtx;
  expect(wordCallbackTemplate(ctx, operand, [word, word], word)).toEqual({
    target,
    elemOffsets: [4n, 68n],
    accOffset: 36n,
    template: `0x12345678${"00".repeat(96)}`,
  });
});
