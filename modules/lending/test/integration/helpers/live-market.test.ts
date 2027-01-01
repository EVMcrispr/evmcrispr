import "../../setup";
import { expect, test } from "bun:test";
import { encodeResolve, isRuntimeValue } from "@evmcrispr/sdk/onchain";
import { getPublicClient } from "@evmcrispr/test-utils";
import {
  compileExpression,
  installAssertionsCore,
  installConstantMock,
  installSelectorMock,
} from "@evmcrispr/test-utils/onchain";
import { type Address, padHex, toFunctionSelector, toHex } from "viem";
import { COMPOUND_V3 } from "../../../src/addresses";
import { GNO, SOME_ADDRESS, WXDAI } from "../../fixtures";

const registry = "0x00000000000000000000000000000000000d1544";
const token = `${registry}::{token()(address)}`;
async function prepare(expression: string, chainId: number) {
  const client = getPublicClient();
  await installAssertionsCore(client);
  const { operand, ctx } = await compileExpression(expression, {
    module: "lending",
    chainId,
  });
  if (!isRuntimeValue(operand)) throw new Error("expected a live read");
  const data = encodeResolve(operand.param);
  return async (asset: Address) => {
    await installConstantMock(client, registry, padHex(asset));
    return (await client.call({ to: ctx.core, data })).data;
  };
}

test("unlisted Aave tokens cannot appear to have zero interest", async () => {
  const resolve = await prepare(`@lending:apy!(${token} supply)`, 100);
  await expect(resolve(SOME_ADDRESS)).rejects.toThrow();
  expect(BigInt((await resolve(WXDAI))!)).toBeGreaterThan(0n);
});

test("one compiled Compound read follows the current base token and refuses unknown markets", async () => {
  for (const [i, { comet }] of COMPOUND_V3[1].entries()) {
    await installSelectorMock(getPublicClient(), comet, [
      {
        selector: toFunctionSelector("baseToken()"),
        data: padHex([WXDAI, GNO, registry][i] as Address),
      },
      {
        selector: toFunctionSelector("borrowBalanceOf(address)"),
        data: toHex(11n + BigInt(i), { size: 32 }),
      },
      {
        selector: toFunctionSelector("getUtilization()"),
        data: toHex(1n, { size: 32 }),
      },
      {
        selector: toFunctionSelector("getSupplyRate(uint256)"),
        data: toHex(BigInt(i), { size: 32 }),
      },
    ]);
  }
  const debt = await prepare(
    `@lending:debt!(${SOME_ADDRESS} ${token} CompoundV3)`,
    1,
  );
  expect(await debt(WXDAI)).toEqual(toHex(11n, { size: 32 }));
  expect(await debt(GNO)).toEqual(toHex(12n, { size: 32 }));
  await expect(debt(SOME_ADDRESS)).rejects.toThrow();
  const apy = await prepare(`@lending:apy!(${token} supply CompoundV3)`, 1);
  expect(await apy(WXDAI)).toEqual(toHex(0n, { size: 32 }));
  expect(BigInt((await apy(GNO))!)).toBeGreaterThan(0n);
});
