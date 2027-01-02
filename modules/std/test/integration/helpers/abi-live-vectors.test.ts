import "../../setup";
import { expect, test } from "bun:test";
import { unwrap } from "@evmcrispr/sdk";
import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import { getPublicClient } from "@evmcrispr/test-utils";
import {
  compileExpression,
  installAssertionsCore,
  installConstantMock,
  resolveValue,
  runExpression,
} from "@evmcrispr/test-utils/onchain";
import {
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  type Hex,
  parseAbiItem,
  toHex,
} from "viem";

// Each read is live. Vary the position of the final byte of a fixed word
// independently of the size of the dynamic tail.
test("mixed live arguments agree with viem for calldata and packed bytes", async () => {
  const client = getPublicClient();
  await installAssertionsCore(client);
  let seed = 0xabad1dea;
  const blob = (length: number) =>
    toHex(
      Uint8Array.from({ length }, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed >>> 24;
      }),
    );
  const lengths = [0, 1, 19, 20, 31, 32, 33, 63, 64, 65];
  const rounds = Number(process.env.EVML_ABI_ROUNDS ?? lengths.length);
  for (let i = 0; i < rounds; ++i) {
    const n = ((i * 13) % 32) + 1;
    const types = [
      `bytes${n}`,
      "int24",
      "bytes",
      "bool",
      "uint256",
      "string",
    ] as const;
    const values = [
      blob(n),
      i % 2 ? -8388608 : 8388607,
      blob(lengths[i % lengths.length]),
      i % 3 === 0,
      BigInt(blob(32)),
      i % 2 ? "0x4142" : "café ☕",
    ] as const;
    const calls: string[] = [];
    for (const [j, type] of types.entries()) {
      const address = toHex(0x7b10 + j, { size: 20 });
      await installConstantMock(
        client,
        address,
        encodeAbiParameters([{ type }], [values[j]]),
      );
      calls.push(`${address}::{value()(${type})}`);
    }
    const signature = `record(${types.join(",")})`;
    const fn = parseAbiItem(`function ${signature}`);
    const vectors: [string, string, Hex][] = [
      [
        "encodePacked",
        types.join(","),
        encodePacked(types as never, values as never),
      ],
      [
        "encodeCall",
        signature,
        encodeFunctionData({ abi: [fn], args: values }),
      ],
    ];
    for (const [helper, descriptor, expected] of vectors) {
      const args = `("${descriptor}" ${calls.join(" ")})`;
      expect(await runExpression(`@abi.${helper}${args}`)).toEqual(expected);
      const { ctx, operand } = await compileExpression(
        `@abi.${helper}!${args}`,
      );
      expect(isRuntimeValue(operand)).toBe(true);
      expect(
        unwrap(await resolveValue(client, operand, { core: ctx.core })),
      ).toEqual(expected);
    }
  }
}, 120000);
