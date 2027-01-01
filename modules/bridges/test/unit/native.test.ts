import { describe, expect, it } from "bun:test";
import { readPhrase } from "@evmcrispr/sdk/host";
import {
  type Address,
  concatHex,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  type Hex,
  type Log,
  pad,
  parseAbi,
  toHex,
  zeroAddress,
} from "viem";
import { arbitrum, base, gnosis, mainnet } from "viem/chains";
import { getL2TransactionHashes } from "viem/op-stack";
import native, {
  DEPOSIT_INITIATED_TOPIC,
  INBOX_MESSAGE_DELIVERED_TOPIC,
  TRANSACTION_DEPOSITED_TOPIC,
} from "../../src/adapters/native";
import {
  ARB_INBOX,
  ARB_L1_ERC20_GATEWAY,
  ARB_L2_ERC20_GATEWAY,
  ARB_L2_GATEWAY_ROUTER,
  arbAliasL1Address,
  OP_L2_STANDARD_BRIDGE,
  OP_ROUTES,
  OP_TOKEN_PAIRS,
} from "../../src/addresses";

const ALICE = "0x00000000000000000000000000000000000a11ce";
const BOB = "0x0000000000000000000000000000000000000b0b";
const TOKEN = "0x0000000000000000000000000000000000007044";
const AMOUNT = 25n * 10n ** 17n;
const bridgeAbi = parseAbi([
  "function bridgeETHTo(address to, uint32 minGasLimit, bytes extraData) payable",
  "function bridgeERC20To(address localToken, address remoteToken, address to, uint256 amount, uint32 minGasLimit, bytes extraData)",
  "function withdrawEth(address destination) payable",
  "function outboundTransfer(address token, address to, uint256 amount, uint256 maxGas, uint256 gasPriceBid, bytes data) payable",
  "function finalizeInboundTransfer(address token, address from, address to, uint256 amount, bytes data)",
]);

const build = async (
  srcChainId: number,
  token: Address,
  opts: Record<string, unknown> = {},
) => {
  const { actions, approvalTarget } = await native.buildSmartBridge!(
    {} as any,
    {
      srcChainId,
      dstChainId: mainnet.id,
      token,
      amount: AMOUNT,
      recipient: BOB,
      from: ALICE,
    } as any,
    { opts } as any,
  );
  expect(actions).toHaveLength(1);
  const { to, value, data } = actions[0] as any;
  const call = decodeFunctionData({ abi: bridgeAbi, data });
  return { to, value, approvalTarget, ...call, args: [...(call.args ?? [])] };
};

describe("Bridges > canonical withdrawals to mainnet", () => {
  it("takes ether out of an OP Stack chain through its bridge", async () => {
    expect(await build(base.id, zeroAddress)).toMatchObject({
      to: OP_L2_STANDARD_BRIDGE,
      value: AMOUNT,
      approvalTarget: undefined,
      functionName: "bridgeETHTo",
      args: [expect.stringMatching(/0b0b$/i), 200_000, "0x"],
    });
  });

  it("takes a token out to the one it is paired with, which the bridge pulls", async () => {
    const [token, pair] = Object.entries(OP_TOKEN_PAIRS[base.id])[0];
    const call = await build(base.id, token as Address);
    expect(call).toMatchObject({
      to: OP_L2_STANDARD_BRIDGE,
      approvalTarget: OP_L2_STANDARD_BRIDGE,
      functionName: "bridgeERC20To",
    });
    expect(call.value ?? 0n).toBe(0n);
    expect(call.args).toEqual([
      token,
      pair,
      expect.stringMatching(/0b0b$/i),
      AMOUNT,
      200_000,
      "0x",
    ]);
  });

  it("asks for the counterpart of a token it does not know", async () => {
    await expect(build(base.id, TOKEN)).rejects.toThrow("--remote-token");
    const { args } = await build(base.id, TOKEN, { "remote-token": BOB });
    expect(String(args[1]).toLowerCase()).toBe(BOB);
  });

  it("takes ether and tokens out of Arbitrum, with nothing to approve", async () => {
    expect(await build(arbitrum.id, zeroAddress)).toMatchObject({
      to: "0x0000000000000000000000000000000000000064",
      value: AMOUNT,
      functionName: "withdrawEth",
      args: [expect.stringMatching(/0b0b$/i)],
    });
    const call = await build(arbitrum.id, TOKEN);
    expect(call).toMatchObject({
      to: ARB_L2_GATEWAY_ROUTER,
      approvalTarget: undefined,
      functionName: "outboundTransfer",
    });
    expect(call.args.slice(2)).toEqual([AMOUNT, 0n, 0n, "0x"]);
  });

  it("serves only its own lanes, and says which of them are claimed", async () => {
    const { supports, requiresClaim, stepsAfterSend } = native;
    expect(supports(base.id, arbitrum.id, TOKEN)).toBe(false);
    expect(supports(gnosis.id, mainnet.id, TOKEN)).toBe(false);
    await expect(build(gnosis.id, TOKEN)).rejects.toThrow("doesn't serve");
    for (const [src, dst, claimed, steps] of [
      [mainnet.id, base.id, false, 1],
      [mainnet.id, arbitrum.id, false, 1],
      [base.id, mainnet.id, true, 3],
      [arbitrum.id, mainnet.id, true, 2],
    ] as const) {
      expect(supports(src, dst, TOKEN)).toBe(true);
      expect(requiresClaim!(src, dst)).toBe(claimed);
      expect(stepsAfterSend!(src, dst)).toBe(steps);
    }
  });

  it("has nothing to claim for what is delivered, or is not a withdrawal", async () => {
    const claim = (chainId: number, to: number) =>
      native.buildClaim!({} as any, { chainId, hash: "0x12", logs: [] }, to);
    await expect(claim(mainnet.id, base.id)).rejects.toThrow(
      "delivered automatically",
    );
    await expect(claim(gnosis.id, mainnet.id)).rejects.toThrow(
      "no canonical withdrawal found in transaction 0x12",
    );
  });
});

/** Ethereum's log of a deposit to Base: `mint` and `value` wei, and a call. */
const deposited = (
  { mint = AMOUNT, value = AMOUNT, data = "0x1234" as Hex } = {},
  address: Address = OP_ROUTES[base.id].portal,
) =>
  ({
    address,
    topics: [TRANSACTION_DEPOSITED_TOPIC, pad(ALICE), pad(BOB), pad("0x00")],
    data: encodeAbiParameters(
      [{ type: "bytes" }],
      [
        concatHex([
          toHex(mint, { size: 32 }),
          toHex(value, { size: 32 }),
          toHex(200_000n, { size: 8 }),
          "0x00",
          data,
        ]),
      ],
    ),
    blockHash: `0x${"bb".repeat(32)}`,
    blockNumber: 1n,
    logIndex: 4,
    transactionHash: `0x${"cc".repeat(32)}`,
    transactionIndex: 0,
    removed: false,
  }) as unknown as Log;

describe("Bridges > a deposit to an OP Stack chain, as its box follows it", () => {
  const logs = [deposited()];
  const [l2Hash] = getL2TransactionHashes({ logs: logs as any });
  const stage = async (
    receipt: { status: string; logs?: unknown[] } | null | Error,
    sent = {},
  ) => {
    const { detail, ...rest } = await native.stage!(
      {
        getChainId: async () => mainnet.id,
        getTransport: () =>
          custom({
            async request({ method, params }: any) {
              expect([method, params[0]]).toEqual([
                "eth_getTransactionReceipt",
                l2Hash,
              ]);
              if (receipt instanceof Error) throw receipt;
              return (
                receipt && {
                  logs: [],
                  blockNumber: "0x1",
                  transactionHash: l2Hash,
                  ...receipt,
                }
              );
            },
          }),
      } as any,
      { chainId: mainnet.id, hash: "0x12", logs },
      { dstChainId: base.id, ...sent },
    );
    return { ...rest, detail: await readPhrase(detail as any, {} as any) };
  };

  it("is on its way until its transaction is there", async () => {
    expect(await stage(null)).toEqual({
      over: 0,
      detail: "On its way to Base",
    });
  });

  it("is over once it ran, and says what arrived", async () => {
    expect(await stage({ status: "0x1" }, { amount: "2.5 ETH" })).toEqual({
      over: 1,
      end: "done",
      detail: "Received 2.5 ETH",
    });
    expect((await stage({ status: "0x1" })).detail).toBe("Received on Base");
  });

  it("has failed when it, or the message it carried, did not run", async () => {
    const failed = {
      over: 0,
      end: "failed",
      detail: "Arrived but did not run. It can be replayed on Base",
    };
    expect(await stage({ status: "0x0" })).toEqual(failed as any);
    const relayed = {
      address: BOB,
      topics: [
        // FailedRelayedMessage(bytes32)
        "0x99d0e048484baa1b1540b1367cb128acd7ab2946d1ed91ec10e3c85e4bf51b8f",
        pad("0x01"),
      ],
      data: "0x",
      logIndex: "0x0",
      blockNumber: "0x1",
      transactionIndex: "0x0",
    };
    expect(await stage({ status: "0x1", logs: [relayed] })).toEqual(
      failed as any,
    );
  });

  it("cannot be told from a transaction that deposited nothing", async () => {
    await expect(
      native.stage!(
        { getChainId: async () => mainnet.id } as any,
        { chainId: mainnet.id, hash: "0x12", logs: [] },
        { dstChainId: base.id },
      ),
    ).rejects.toThrow("could not read the deposit on Base");
  });
});

describe("Bridges > canonical deposits delivered on a simulated chain", () => {
  const relay = native.relayHandler!;
  const notes: string[] = [];
  const deliver = (log: Log) =>
    relay.buildDelivery({} as any, log, {
      report: { note: (n: string) => notes.push(n) },
    } as any) as Promise<any[]>;
  const inbox = {
    address: ARB_INBOX,
    topics: [INBOX_MESSAGE_DELIVERED_TOPIC, pad("0x01")],
    data: "0x",
  } as unknown as Log;

  it("knows where each deposit goes by the contract that logged it", async () => {
    const chains = await Promise.all(
      Object.entries(OP_ROUTES).map(async ([id, { portal }]) => {
        const to = await relay.parse(deposited({}, portal), {} as any);
        return [Number(id), to?.dstChainId];
      }),
    );
    for (const [id, to] of chains) expect(to).toBe(id);
    expect(await relay.parse(deposited({}, BOB), {} as any)).toBeNull();
    expect((await relay.parse(inbox, {} as any))?.dstChainId).toBe(arbitrum.id);
    expect(
      await relay.parse({ ...inbox, topics: [pad("0x01")] } as Log, {} as any),
    ).toBeNull();
    expect(relay.sourceEvents(gnosis.id)).toEqual([]);
    expect(relay.sourceEvents(mainnet.id).map((e) => e.address)).toEqual([
      ...Object.values(OP_ROUTES).map((r) => r.portal),
      ARB_L1_ERC20_GATEWAY,
      ARB_INBOX,
    ]);
  });

  it("runs an OP Stack deposit as its sender, minting what was locked", async () => {
    const call = {
      from: ALICE,
      to: BOB,
      value: AMOUNT,
      data: "0x1234",
      gas: 200_000n,
    };
    expect(await deliver(deposited())).toEqual([
      {
        type: "rpc",
        method: "sim_addNativeBalance",
        params: [ALICE, toHex(AMOUNT)],
      },
      call,
    ]);
    // A token deposit locks no ether.
    expect(await deliver(deposited({ mint: 0n, value: 0n }))).toEqual([
      { ...call, value: 0n },
    ]);
  });

  it("finalizes an Arbitrum token deposit as the gateway's alias", async () => {
    const [fund, call] = await deliver({
      address: ARB_L1_ERC20_GATEWAY,
      topics: [DEPOSIT_INITIATED_TOPIC, pad(ALICE), pad(BOB), pad("0x07")],
      data: encodeAbiParameters(
        [{ type: "address" }, { type: "uint256" }],
        [TOKEN, AMOUNT],
      ),
    } as unknown as Log);
    const alias = arbAliasL1Address(ARB_L1_ERC20_GATEWAY);
    expect(fund.params[0]).toBe(alias);
    expect(call).toMatchObject({ from: alias, to: ARB_L2_ERC20_GATEWAY });
    const { functionName, args } = decodeFunctionData({
      abi: bridgeAbi,
      data: call.data,
    });
    expect(functionName).toBe("finalizeInboundTransfer");
    expect(
      (args as unknown as any[])
        .slice(0, 4)
        .map((x) => String(x).toLowerCase()),
    ).toEqual([TOKEN, ALICE, BOB, String(AMOUNT)]);
  });

  it("says that an Arbitrum ether deposit is credited, and runs nothing", async () => {
    expect(await deliver(inbox)).toEqual([]);
    expect(notes).toEqual([expect.stringContaining("credited to the sender")]);
  });
});
