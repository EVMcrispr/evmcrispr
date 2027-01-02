import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import "../../setup";
import { expect, test } from "bun:test";
import { encodeResolve } from "@evmcrispr/sdk/onchain";
import { getPublicClient } from "@evmcrispr/test-utils";
import {
  compileExpression,
  installAssertionsCore,
  installConstantMock,
} from "@evmcrispr/test-utils/onchain";
import { encodeAbiParameters, getAddress } from "viem";

const WORD = getAddress("0x00000000000000000000000000000000000d0603");
const FIVE = getAddress("0x00000000000000000000000000000000000d0604");
const MINUS_ONE = `${WORD}::!{v()(int256)}`;
const LARGEST = `${WORD}::!{v()(uint256)}`;
const UINT_FIVE = `${FIVE}::!{v()(uint256)}`;

test("an unsigned value beside a signed one is not read as a negative", async () => {
  const client = getPublicClient();
  await installAssertionsCore(client);
  for (const [address, value] of [
    [WORD, 2n ** 256n - 1n],
    [FIVE, 5n],
  ] as const)
    await installConstantMock(
      client,
      address,
      encodeAbiParameters([{ type: "uint256" }], [value]),
    );

  const resolve = async (expression: string) => {
    const { operand, ctx } = await compileExpression(expression, {
      module: "math",
    });
    if (!isRuntimeValue(operand)) throw new Error("expected a live operand");
    const { data } = await client.call({
      to: ctx.core,
      data: encodeResolve(operand.param),
    });
    return BigInt.asIntN(256, BigInt(data!));
  };

  expect(await resolve(`@math:max!(${MINUS_ONE} ${UINT_FIVE})`)).toBe(5n);
  expect(await resolve(`@math:min!(${MINUS_ONE} ${UINT_FIVE})`)).toBe(-1n);
  expect(await resolve(`@math:absDiff!(${MINUS_ONE} ${UINT_FIVE})`)).toBe(6n);
  for (const helper of ["max", "min", "absDiff"])
    await expect(
      resolve(`@math:${helper}!(${MINUS_ONE} ${LARGEST})`),
    ).rejects.toThrow();
});
