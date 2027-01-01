import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import "../../setup";
import { test } from "bun:test";
import { encodeResolve } from "@evmcrispr/sdk/onchain";
import { expect, getPublicClient } from "@evmcrispr/test-utils";
import {
  compileExpression,
  installAssertionsCore,
  installConstantMock,
} from "@evmcrispr/test-utils/onchain";
import {
  type Address,
  decodeAbiParameters,
  encodeAbiParameters,
  getAddress,
  type Hex,
} from "viem";

// A contract that is only known when the assertion runs: the address a
// call returns. Each mock answers every call with the same data, so it
// stands for the contract as one read sees it; the registry names it.
const REGISTRY = getAddress("0x00000000000000000000000000000000000d0a00");
const LIVE = `${REGISTRY}::!{target()(address)}`;

async function resolved(
  expression: string,
  type: string,
  contract: Address,
  returns: Hex,
) {
  const client = getPublicClient();
  await installAssertionsCore(client);
  await installConstantMock(client, contract, returns);
  await installConstantMock(
    client,
    REGISTRY,
    encodeAbiParameters([{ type: "address" }], [contract]),
  );
  const { operand, ctx } = await compileExpression(expression, {
    module: "proxies",
  });
  if (!isRuntimeValue(operand)) throw new Error("expected a live operand");
  const { data } = await client.call({
    to: ctx.core,
    data: encodeResolve(operand.param),
  });
  return decodeAbiParameters([{ type }], data as Hex)[0];
}

const address = (value: string) =>
  encodeAbiParameters([{ type: "address" }], [getAddress(value)]);

const PROXY = getAddress("0x00000000000000000000000000000000000d0a01");

test("the implementation is read from the proxy a call returns", async () => {
  const logic = "0x00000000000000000000000000000000000d0a02";
  expect(
    await resolved(
      `@proxies:implementation!(${LIVE})`,
      "address",
      PROXY,
      address(logic),
    ),
  ).to.equal(getAddress(logic));
});

test("a beacon proxy is read through its beacon", async () => {
  const client = getPublicClient();
  const beacon = getAddress("0x00000000000000000000000000000000000d0a04");
  const logic = getAddress("0x00000000000000000000000000000000000d0a05");
  await installConstantMock(client, beacon, address(logic));
  // Answers the beacon to beacon(), and refuses implementation() and the rest:
  // if (calldata[0:4] == 0x59659e90) return beacon; revert
  const code: Hex = `0x5f3560e01c6359659e9014601157${"5f5ffd5b"}73${beacon.slice(2)}5f5260205ff3`;
  for (const proxy of [PROXY, LIVE]) {
    await installAssertionsCore(client);
    await installConstantMock(client, REGISTRY, address(PROXY));
    await client.request({
      method: "anvil_setCode",
      params: [PROXY, code],
    } as never);
    const { operand, ctx } = await compileExpression(
      `@proxies:implementation!(${proxy})`,
      { module: "proxies" },
    );
    if (!isRuntimeValue(operand)) throw new Error("expected a live operand");
    const { data } = await client.call({
      to: ctx.core,
      data: encodeResolve(operand.param),
    });
    expect(data, proxy).to.equal(address(logic));
  }
});

test("admin and beacon are read from the proxy a call returns", async () => {
  const answer = "0x00000000000000000000000000000000000d0a03";
  for (const expression of [
    `@proxies:admin!(${LIVE})`,
    `@proxies:beacon!(${LIVE})`,
  ]) {
    expect(
      await resolved(expression, "address", PROXY, address(answer)),
      expression,
    ).to.equal(getAddress(answer));
  }
});
