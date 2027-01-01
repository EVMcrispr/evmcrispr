import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import "../../setup";
import { expect as check, test } from "bun:test";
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
  zeroAddress,
} from "viem";

// A contract that is only known when the assertion runs: the address a
// call returns. Each mock answers every call with the same data, so it
// stands for the contract as one read sees it; the registry names it.
const REGISTRY = getAddress("0x00000000000000000000000000000000000d0500");
const LIVE = `${REGISTRY}::!{target()(address)}`;
const ACCOUNT = getAddress("0xd8da6bf26964af9d7eed9e03e53415d37aa96045");

async function resolved(
  expression: string,
  type: string,
  contract: Address,
  returns: Hex,
) {
  const client = getPublicClient();
  await installAssertionsCore(client);
  if (contract !== zeroAddress)
    await installConstantMock(client, contract, returns);
  await installConstantMock(
    client,
    REGISTRY,
    encodeAbiParameters([{ type: "address" }], [contract]),
  );
  const { operand, ctx } = await compileExpression(expression, {
    module: "token",
    preamble: expression.includes("@math:") ? "load math" : "",
  });
  if (!isRuntimeValue(operand)) throw new Error("expected a live operand");
  const { data } = await client.call({
    to: ctx.core,
    data: encodeResolve(operand.param),
  });
  return decodeAbiParameters([{ type }], data as Hex)[0];
}

const uint = (value: bigint) =>
  encodeAbiParameters([{ type: "uint256" }], [value]);

const TOKEN = getAddress("0x00000000000000000000000000000000000d0501");

for (const [expression, type, expected] of [
  [`@token:decimals!(${LIVE})`, "uint256", 18n],
  [`@token:symbol!(${LIVE})`, "string", "XDAI"],
  [`@token:amount!(${LIVE} 2.5)`, "uint256", 25n * 10n ** 17n],
  [`@balance!(${LIVE} ${REGISTRY})`, "uint256", 123n],
  [`@balance!(${LIVE} ${TOKEN}::!{owner()(address)})`, "uint256", 123n],
] as const) {
  test(`a live zero token reads native currency for ${expression}`, async () => {
    const client = getPublicClient();
    await client.request({
      method: "anvil_setBalance" as never,
      params: [REGISTRY, "0x7b"] as never,
    });
    await installConstantMock(
      client,
      TOKEN,
      encodeAbiParameters([{ type: "address" }], [REGISTRY]),
    );
    expect(await resolved(expression, type, zeroAddress, "0x")).to.equal(
      expected,
    );
  });
}

test("a live non-native token keeps its entire symbol", async () => {
  const symbol = "An ERC-20 symbol longer than one word";
  expect(
    await resolved(
      `@token:symbol!(${LIVE})`,
      "string",
      TOKEN,
      encodeAbiParameters([{ type: "string" }], [symbol]),
    ),
  ).to.equal(symbol);
});

test("token reads resolve against the address a call returns", async () => {
  // Every read of the mock answers 6: its decimals, its supply, an allowance.
  for (const [expression, want] of [
    [`@token:decimals!(${LIVE})`, 6n],
    [`@token:totalSupply!(${LIVE})`, 6n],
    [`@token:allowance!(${LIVE} ${ACCOUNT} ${REGISTRY})`, 6n],
    // 2.5 tokens at 6 decimals.
    [`@token:amount!(${LIVE} 2.5)`, 2_500_000n],
    [`@token:amount!(${LIVE} @num(2 / 3))`, 666_666n],
    // A live amount: the mock's own answer (6) whole tokens, at 6 decimals.
    [`@token:amount!(${LIVE} ${TOKEN}::!{count()(uint256)})`, 6_000_000n],
    [`@balance!(${LIVE} ${ACCOUNT})`, 6n],
    // A fixed token, read for an account a call returns.
    [`@balance!(${TOKEN} ${REGISTRY}::!{target()(address)})`, 6n],
  ] as const) {
    expect(
      await resolved(expression, "uint256", TOKEN, uint(6n)),
      expression,
    ).to.equal(want);
  }
});

test("@decimals! refuses an address disguised as a symbol", async () => {
  await check(
    compileExpression(`@token:decimals!(@str(${ACCOUNT}))`, {
      module: "token",
    }),
  ).rejects.toThrow("address");
});

test("scaled live amounts divide once, including native currency", async () => {
  const source = getAddress("0x00000000000000000000000000000000000d0502");
  const amount = `@math:pow!(${source}::!{amount()(uint256)} 1 1e18)`;
  for (const n of [1_234567890123456789n, 10n ** 70n]) {
    await installConstantMock(getPublicClient(), source, uint(n));
    for (const [target, expected] of [
      [LIVE, n / 10n ** 12n],
      ["XDAI", n],
    ] as const) {
      expect(
        await resolved(
          `@token:amount!(${target} ${amount})`,
          "uint256",
          TOKEN,
          uint(6n),
        ),
      ).to.equal(expected);
    }
  }
});
test("amount uses only the first decimals word and rejects impossible scales", async () => {
  const expr = `@token:amount!(${LIVE} 2)`;
  expect(
    await resolved(expr, "uint256", TOKEN, `${uint(6n)}${uint(99n).slice(2)}`),
  ).to.equal(2_000_000n);
  await check(resolved(expr, "uint256", TOKEN, uint(78n))).rejects.toThrow();
});
