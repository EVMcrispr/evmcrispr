import "../setup";
import { expect, test } from "bun:test";
import { encodeResolve } from "@evmcrispr/sdk/onchain";
import { getPublicClient } from "@evmcrispr/test-utils";
import { createInterpreter } from "@evmcrispr/test-utils/evml";
import {
  compileExpression,
  installAssertionsCore,
  installConstantMock,
} from "@evmcrispr/test-utils/onchain";
import { encodeAbiParameters, getAddress } from "viem";

// One word, all ones, read as two types: int256 -1 and the largest uint256.
const WORD = getAddress("0x00000000000000000000000000000000000d0601");
const FIVE = getAddress("0x00000000000000000000000000000000000d0602");
const MINUS_ONE = `${WORD}::!{v()(int256)}`;
const LARGEST = `${WORD}::!{v()(uint256)}`;
const UINT_FIVE = `${FIVE}::!{v()(uint256)}`;

type Answer = "true" | "false" | "refused";

const setup = async () => {
  const client = getPublicClient();
  await installAssertionsCore(client);
  const uint = (value: bigint) =>
    encodeAbiParameters([{ type: "uint256" }], [value]);
  await installConstantMock(client, WORD, uint(2n ** 256n - 1n));
  await installConstantMock(client, FIVE, uint(5n));
  return client;
};

test("a word is never compared as the number of another sign", async () => {
  const client = await setup();

  const nested = async (comparison: string): Promise<Answer> => {
    try {
      const { operand, ctx } = await compileExpression(`@bool!(${comparison})`);
      if (operand.kind !== "call") throw new Error("expected a live operand");
      const { data } = await client.call({
        to: ctx.core,
        data: encodeResolve(operand.param),
      });
      return BigInt(data!) === 1n ? "true" : "false";
    } catch {
      return "refused";
    }
  };
  const holds = async (comparison: string): Promise<boolean> => {
    try {
      const [action] = (await createInterpreter(
        `assert ${comparison}`,
        client,
      ).interpret()) as unknown as { to: `0x${string}`; data: `0x${string}` }[];
      await client.call({ to: action.to, data: action.data });
      return true;
    } catch {
      return false;
    }
  };

  for (const [comparison, want] of [
    [`${MINUS_ONE} < 5`, "true"],
    [`${MINUS_ONE} == -1`, "true"],
    [`${MINUS_ONE} < ${UINT_FIVE}`, "true"],
    [`${MINUS_ONE} == ${UINT_FIVE}`, "false"],
    [`${LARGEST} > 5`, "true"],
    // Numbers no int256 holds, and a negative no uint256 does.
    [`${MINUS_ONE} == ${2n ** 256n - 1n}`, "refused"],
    [`${MINUS_ONE} > ${2n ** 255n}`, "refused"],
    [`${LARGEST} == -1`, "refused"],
    // The unsigned side is only known to be too large when it is read.
    [`${LARGEST} == ${MINUS_ONE}`, "refused"],
    [`${MINUS_ONE} > ${LARGEST}`, "refused"],
    [`${MINUS_ONE} < ${LARGEST}`, "refused"],
  ] as const) {
    expect(await nested(comparison), comparison).toBe(want);
    expect(await holds(comparison), `assert ${comparison}`).toBe(
      want === "true",
    );
  }
  expect(await holds(`${MINUS_ONE} ~= ${2n ** 256n - 1n} --delta 0`)).toBe(
    false,
  );
});
