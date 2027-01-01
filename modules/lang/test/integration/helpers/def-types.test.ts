import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import "../../setup";
import { beforeAll, expect, test } from "bun:test";
import { encodeResolve } from "@evmcrispr/sdk/onchain";
import { OPERATIONS_ADDRESS } from "@evmcrispr/sdk/onchain/compiler";
import { getPublicClient } from "@evmcrispr/test-utils";
import {
  compileExpression,
  installAssertionsCore,
  installConstantMock,
} from "@evmcrispr/test-utils/onchain";
import { encodeAbiParameters, hexToBigInt } from "viem";

/** S27a: the EVM types of an on-chain definition, checked where it runs. */
const VALUE = "0x00000000000000000000000000000000000d0500";
const LIST = "0x00000000000000000000000000000000000d0501";
const client = getPublicClient();

beforeAll(() => installAssertionsCore(client));

const gives = (value: bigint) =>
  installConstantMock(
    client,
    VALUE,
    encodeAbiParameters([{ type: "int256" }], [value]),
  );

async function read(expression: string, preamble: string): Promise<bigint> {
  const { operand, ctx } = await compileExpression(expression, {
    module: "lang",
    preamble,
  });
  if (!isRuntimeValue(operand)) throw new Error("expected live operand");
  const { data } = await client.call({
    to: ctx.core,
    data: encodeResolve(operand.param),
  });
  return hexToBigInt(data!);
}

test("a parameter", async () => {
  const def = `def @f! "$x!: uint8 -> number" @calc!($x! + 1)`;
  const call = `@f!(${VALUE}::!{n()(uint256)})`;
  await gives(255n);
  expect(await read(call, def)).toBe(256n);
  await gives(256n);
  await expect(read(call, def)).rejects.toThrow();
});

test("a signed value given as an unsigned one", async () => {
  const def = `def @f! "$x!: uint256 -> uint256" $x!`;
  const call = `@f!(${VALUE}::!{n()(int256)})`;
  await gives(7n);
  expect(await read(call, def)).toBe(7n);
  await gives(-7n);
  await expect(read(call, def)).rejects.toThrow();
});

test("the result", async () => {
  const def = `def @f! "$x!: uint256 -> uint8" @calc!($x! + 1)`;
  const call = `@f!(${VALUE}::!{n()(uint256)})`;
  await gives(254n);
  expect(await read(call, def)).toBe(255n);
  await gives(255n);
  await expect(read(call, def)).rejects.toThrow();
});

test("each item, when it is given to another helper", async () => {
  const def = `def @f! "$x!: uint8 -> uint256" @calc!($x! + 1)`;
  const call = `@sum!(@map!(${LIST}::!{list()(uint256[])} @f!))`;
  const lists = (values: bigint[]) =>
    installConstantMock(
      client,
      LIST,
      encodeAbiParameters([{ type: "uint256[]" }], [values]),
    );
  await lists([1n, 255n]);
  expect(await read(call, def)).toBe(258n);
  await lists([1n, 256n]);
  await expect(read(call, def)).rejects.toThrow();
});

test("a converted value is an argument of a call", async () => {
  const add = (type: string) =>
    `def @f! "$x!: ${type} $y: uint256 -> uint256" ${OPERATIONS_ADDRESS}::!{add(uint256,uint256)(uint256) $x! $y}`;
  const call = `@f!(${VALUE}::!{n()(uint256)} @num(5 / 2))`;
  await gives(255n);
  for (const type of ["uint256", "uint8", "int256"])
    expect(await read(call, add(type))).toBe(257n);
  await gives(256n);
  expect(await read(call, add("uint256"))).toBe(258n);
  await expect(read(call, add("uint8"))).rejects.toThrow();
});

test("the types that are not integers, and lists", async () => {
  const call = (sig: string) => `@f!(${LIST}::!{n()(${sig})})`;
  const takes = (type: string) => `def @f! "$x!: ${type} -> number" 1`;
  const refused = (def: string, given: string, wanted: string) =>
    expect(read(call(given), def)).rejects.toThrow(
      `is not a value for ${wanted}: it is ${given}`,
    );
  await refused(takes("address"), "uint256", "address");
  await refused(takes("bytes4"), "bytes32", "bytes4");
  await refused(takes("bool"), "uint8", "bool");
  await refused(takes("uint8[]"), "uint256[]", "uint8[]");
  await refused(takes("address[]"), "uint256[]", "address[]");
  await refused(takes("uint256[]"), "uint256", "uint256[]");
  await refused(
    takes("(uint8,address)"),
    "(uint256,address)",
    "(uint8,address)",
  );
  await refused(`def @f! "$x!: uint256 -> address" $x!`, "uint256", "address");
  for (const [type, given] of [
    ["uint256[]", "uint8[]"],
    ["(uint256,address)[]", "(uint8,address)[]"],
    ["address", "address"],
  ])
    await compileExpression(call(given), {
      module: "lang",
      preamble: takes(type),
    });
});
