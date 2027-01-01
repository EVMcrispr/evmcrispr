import "../../setup";
import { test } from "bun:test";
import { encodeResolve } from "@evmcrispr/sdk/onchain";
import { expect, getPublicClient } from "@evmcrispr/test-utils";
import {
  compileExpression,
  installAssertionsCore,
  installConstantMock,
} from "@evmcrispr/test-utils/onchain";
import { encodeAbiParameters, getAddress, type Hex } from "viem";

// A contract that returns, as bytes, data that is not always of the types
// it is read with.
const SOURCE = getAddress("0x00000000000000000000000000000000000d0700");
const DATA = `${SOURCE}::!{data()(bytes)}`;

const word = (hex: string) => hex.padStart(64, "0");
const dirty = "01".repeat(32);

async function resolved(expression: string, data: string) {
  const client = getPublicClient();
  await installAssertionsCore(client);
  await installConstantMock(
    client,
    SOURCE,
    encodeAbiParameters([{ type: "bytes" }], [`0x${data}` as Hex]),
  );
  const { operand, ctx } = await compileExpression(expression);
  if (operand.kind !== "call") throw new Error("expected a live operand");
  const call = { to: ctx.core, data: encodeResolve(operand.param) };
  return client.call(call).then(
    (result) => result.data,
    (error: Error) => {
      // A revert, and not a node that does not answer.
      if (!/revert/i.test(error.message)) throw error;
      return "reverted";
    },
  );
}

test("@abi.decode! reverts for a selected value that is not of its type", async () => {
  for (const [types, data, lens] of [
    ["address", dirty, "[$]"],
    ["address,uint256", dirty + word("7"), "[$ _]"],
    ["uint8", word("12c"), "[$]"],
    ["int8", word("80"), "[$]"],
    ["bool", word("2"), "[$]"],
    ["address[]", word("20") + word("1") + dirty, "[[$]]"],
    ["(uint8,address)", word("1") + dirty, "[[_ $]]"],
    ["uint256", "01", "[$]"],
    ["string", word("20") + word("64"), "[$]"],
  ])
    expect(
      await resolved(`@abi.decode!("${types}" ${DATA} ${lens})`, data),
      types,
    ).to.equal("reverted");
});

test("@abi.decode! reads what is of its type", async () => {
  for (const [types, data, lens, value] of [
    ["address", word("dead"), "[$]", word("dead")],
    ["int8", "f".repeat(64), "[$]", "f".repeat(64)],
    // Only the value it selects is checked.
    ["uint256,address", word("7") + dirty, "[$ _]", word("7")],
  ])
    expect(
      await resolved(`@abi.decode!("${types}" ${DATA} ${lens})`, data),
      types,
    ).to.equal(`0x${value}`);
});

test("@abi.decodeCall! checks the argument it selects", async () => {
  const data = `a9059cbb${dirty}${word("7")}`;
  const read = (lens: string) =>
    resolved(
      `@abi.decodeCall!(${DATA} transfer(address,uint256) ${lens})`,
      data,
    );
  expect(await read("[$ _]")).to.equal("reverted");
  expect(await read("[_ $]")).to.equal(`0x${word("7")}`);
});
