import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import "../../setup";
import { beforeAll, expect, test } from "bun:test";
import { expWad, lnWad } from "@evmcrispr/sdk";
import { encodeResolve } from "@evmcrispr/sdk/onchain";
import { getPublicClient } from "@evmcrispr/test-utils";
import {
  compileExpression,
  installAssertionsCore,
  installConstantMock,
} from "@evmcrispr/test-utils/onchain";
import {
  type AbiParameter,
  decodeAbiParameters,
  encodeAbiParameters,
  type Hex,
} from "viem";

const SOURCE = "0x0000000000000000000000000000000000ba9877";
const client = getPublicClient();
beforeAll(() => installAssertionsCore(client));
async function resolve(name: string, value: bigint, type = "int256") {
  await installConstantMock(
    client,
    SOURCE,
    encodeAbiParameters([{ type } as AbiParameter], [value]),
  );
  const { operand, ctx } = await compileExpression(
    `@${name}!(${SOURCE}::{value()(${type})})`,
    { module: "math" },
  );
  if (!isRuntimeValue(operand)) throw new Error("expected a live operand");
  if (name === "exp" || name === "ln") expect(operand.scale).toBe(18);
  const { data } = await client.call({
    to: ctx.core,
    data: encodeResolve(operand.param),
  });
  return decodeAbiParameters([{ type: "int256" }], data as Hex)[0];
}
test("live exp and ln match the SDK integer algorithms", async () => {
  for (const value of [
    -(1n << 255n),
    -42139678854452767551n,
    -42139678854452767550n,
    -(10n ** 18n),
    0n,
    10n ** 18n,
  ]) {
    expect(await resolve("exp", value)).toBe(expWad(value));
  }
  for (const value of [1n, 10n ** 18n, 2n * 10n ** 18n]) {
    expect(await resolve("ln", value)).toBe(lnWad(value));
  }
});
test("folded square roots match the live word at small inputs and around large squares", async () => {
  const root = (1n << 128n) - 1n;
  for (const x of [
    0n,
    1n,
    2n,
    3n,
    4n,
    5n,
    root * root - 1n,
    root * root,
    root * root + 1n,
    (1n << 256n) - 1n,
  ]) {
    const live = await resolve("sqrt", x, "uint256");
    const { operand } = await compileExpression(`@sqrt!(${x})`, {
      module: "math",
    });
    expect(String(operand)).toBe(String(live));
    expect(live * live <= x && (live + 1n) * (live + 1n) > x).toBe(true);
  }
});
test("live logarithm rejects zero and unsigned values outside int256", async () => {
  await expect(resolve("ln", 0n)).rejects.toThrow();
  await expect(resolve("ln", 1n << 255n, "uint256")).rejects.toThrow();
  await expect(resolve("exp", 1n << 255n, "uint256")).rejects.toThrow();
});
