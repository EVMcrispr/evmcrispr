import "../../setup";
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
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
import { encodeAbiParameters } from "viem";
import { boundaries, vectors } from "../../abi-boundaries";

const fixture = resolve(
  import.meta.dir,
  "../../../../../../evml-reference/checks/tests/abi-boundaries.tsv",
);
test.skipIf(
  !existsSync(resolve(import.meta.dir, "../../../../../../evml-reference")),
)("Rust and Alloy exercise the same viem vectors", () => {
  expect(readFileSync(fixture, "utf8")).toEqual(vectors());
});

test("nested ABI integer and padding boundaries agree with viem on both faces", async () => {
  const source = "0x0000000000000000000000000000000000007a16";
  const client = getPublicClient();
  await installAssertionsCore(client);
  for (const { types, blob, signed, high, expected } of boundaries()) {
    await installConstantMock(
      client,
      source,
      encodeAbiParameters([{ type: "bytes" }], [blob]),
    );
    const args = `"${types}" [${signed} [0 ${high}]] ${source}::{value()(bytes)}`;
    expect(await runExpression(`@abi.encode(${args})`)).toEqual(expected);
    const { ctx, operand } = await compileExpression(`@abi.encode!(${args})`);
    expect(isRuntimeValue(operand)).toBe(true);
    expect(
      unwrap(await resolveValue(client, operand, { core: ctx.core })),
    ).toEqual(expected);
  }
});

test("each integer width rejects the first out-of-range value", async () => {
  for (const { bits, high, signed } of boundaries()) {
    const invalid = signed < 0n ? signed - 1n : signed + 1n;
    for (const [type, value] of [
      [`int${bits}`, invalid],
      [`uint${bits}`, signed < 0n ? -1n : high + 1n],
    ] as const) {
      const args = `"${type}" ${value}`;
      await expect(runExpression(`@abi.encode(${args})`)).rejects.toThrow();
      await expect(
        compileExpression(`@abi.encode!(${args})`),
      ).rejects.toThrow();
    }
  }
});
