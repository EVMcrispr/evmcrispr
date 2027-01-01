import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import { boundaries } from "../../abi-boundaries";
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
  if (!isRuntimeValue(operand)) throw new Error("expected a live operand");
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

test("@abi.decode! checks live integer words at generated boundaries", async () => {
  for (const { bits, high, signed } of boundaries()) {
    for (const [type, value] of [
      [`int${bits}`, signed],
      [`uint${bits}`, signed < 0n ? 0n : high],
    ] as const) {
      const encoded = word(BigInt.asUintN(256, value).toString(16));
      expect(
        await resolved(`@abi.decode!("${type}" ${DATA} [$])`, encoded),
      ).to.equal(`0x${encoded}`);
    }
    // Every 256-bit pattern is valid at full width. For narrower types
    // missing sign extension or a stray high bit must fail in the EVM.
    if (bits === 256) continue;
    const invalid = signed < 0n ? signed - 1n : signed + 1n;
    const encoded = word(BigInt.asUintN(256, invalid).toString(16));
    expect(
      await resolved(`@abi.decode!("int${bits}" ${DATA} [$])`, encoded),
    ).to.equal("reverted");
    if (signed < 0n)
      expect(
        await resolved(
          `@abi.decode!("uint${bits}" ${DATA} [$])`,
          word((high + 1n).toString(16)),
        ),
      ).to.equal("reverted");
  }
});
