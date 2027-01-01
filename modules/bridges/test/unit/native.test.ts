import { describe, expect, it } from "bun:test";
import { addNative } from "@evmcrispr/sdk";
import { readPhrase } from "@evmcrispr/sdk/host";
import {
  type Address,
  concatHex,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  getAddress,
  type Hex,
  keccak256,
  type Log,
  pad,
  parseAbi,
  toEventSelector,
  toHex,
  zeroAddress,
} from "viem";
import { arbitrum, base, gnosis, mainnet } from "viem/chains";
import { getL2TransactionHashes } from "viem/op-stack";
import native, {
  INBOX_MESSAGE_DELIVERED_TOPIC,
  TRANSACTION_DEPOSITED_TOPIC,
} from "../../src/adapters/native";
import {
  ARB_INBOX,
  ARB_L2_GATEWAY_ROUTER,
  OP_L2_STANDARD_BRIDGE,
  OP_ROUTES,
  OP_TOKEN_PAIRS,
} from "../../src/addresses";

import fixtures from "../fixtures/arb-deposits.json";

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
    const [pair, token] = Object.entries(OP_TOKEN_PAIRS[base.id])[0];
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

  it("does not mistake the L1 token for its L2 counterpart on withdrawal", async () => {
    const [mainnetToken] = Object.keys(OP_TOKEN_PAIRS[base.id]);
    await expect(build(base.id, mainnetToken as Address)).rejects.toThrow(
      "--remote-token",
    );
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
  {
    mint = AMOUNT,
    value = AMOUNT,
    data = "0x1234" as Hex,
    to = BOB as Address,
  } = {},
  address: Address = OP_ROUTES[base.id].portal,
) =>
  ({
    address,
    topics: [TRANSACTION_DEPOSITED_TOPIC, pad(ALICE), pad(to), pad("0x00")],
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
    receipt:
      | { status: string; logs?: unknown[]; transactionHash?: Hex }
      | null
      | Error,
    sent = {},
    sourceLogs = logs,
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
      { chainId: mainnet.id, hash: "0x12", logs: sourceLogs },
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

  it("rejects a receipt for another transaction", async () => {
    await expect(
      stage({ status: "0x1", transactionHash: pad("0x01") }),
    ).rejects.toThrow("could not read the deposit");
  });

  it("ignores a deposit event from another contract before the portal", async () => {
    expect(
      (
        await stage({ status: "0x1" }, {}, [
          deposited({ data: "0xfeed" }, BOB),
          ...logs,
        ])
      ).end,
    ).toBe("done");
  });

  it("checks the exact message and recognizes a successful replay", async () => {
    const messenger = "0x4200000000000000000000000000000000000007";
    const data = "0xd764ad0b1234";
    const deposits = [deposited({ data, to: messenger })];
    const [hash] = getL2TransactionHashes({ logs: deposits as any });
    const message = keccak256(data);
    const status = (id: Hex, delivered: boolean) =>
      native.status(
        {
          getChainId: async () => mainnet.id,
          getTransport: () =>
            custom(
              {
                async request({ method, params }: any) {
                  if (method === "eth_call") {
                    expect(params[0].to.toLowerCase()).toBe(messenger);
                    expect(params[0].data.slice(10)).toBe(message.slice(2));
                    return toHex(delivered ? 1 : 0, { size: 32 });
                  }
                  if (method !== "eth_getTransactionReceipt")
                    throw new Error(method);
                  return {
                    transactionHash: hash,
                    status: "0x1",
                    blockNumber: "0x1",
                    logs: [
                      {
                        address: messenger,
                        transactionHash: hash,
                        blockNumber: "0x1",
                        data: "0x",
                        logIndex: "0x0",
                        transactionIndex: "0x0",
                        topics: [
                          toEventSelector("FailedRelayedMessage(bytes32)"),
                          id,
                        ],
                      },
                    ],
                  };
                },
              },
              { retryCount: 0 },
            ),
        } as any,
        { chainId: mainnet.id, hash: "0x12", logs: deposits },
      );
    expect(await status(message, false)).toBe("failed");
    expect(await status(message, true)).toBe("done");
    expect(await status(pad("0xaa"), false)).toBe("unknown");
  });

  it("has failed when it, or the message it carried, did not run", async () => {
    const failed = {
      over: 0,
      end: "failed",
      detail: "Arrived but did not run. It can be replayed on Base",
    };
    expect(await stage({ status: "0x0" })).toEqual(failed as any);
    const relayed = {
      address: "0x4200000000000000000000000000000000000007",
      transactionHash: l2Hash,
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
    expect(
      (await stage({ status: "0x1", logs: [{ ...relayed, address: BOB }] }))
        .end,
    ).toBe("done");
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
  const relay = native.relay;
  const deliver = (log: Log, txLogs: Log[] = []) =>
    relay.deliver({} as any, log, { txLogs } as any) as Promise<any[]>;
  const eth = fixtures.ethDeposit.logs as unknown as Log[];
  const token = fixtures.tokenDeposit.logs as unknown as Log[];
  const inbox = eth.find((l) => l.topics[0] === INBOX_MESSAGE_DELIVERED_TOPIC)!;

  it("knows where each deposit goes by the contract that logged it", async () => {
    const chains = await Promise.all(
      Object.entries(OP_ROUTES).map(async ([id, { portal }]) => {
        const to = await relay.recognize(
          {} as any,
          deposited({}, portal),
          {} as any,
        );
        return [Number(id), to?.dstChainId];
      }),
    );
    for (const [id, to] of chains) expect(to).toBe(id);
    expect(
      await relay.recognize({} as any, deposited({}, BOB), {} as any),
    ).toBeUndefined();
    expect(
      (await relay.recognize({} as any, inbox, { txLogs: eth } as any))
        ?.dstChainId,
    ).toBe(arbitrum.id);
    expect(
      await relay.recognize(
        {} as any,
        { ...inbox, topics: [pad("0x01")] } as Log,
        {} as any,
      ),
    ).toBeUndefined();
    expect(relay.events(gnosis.id)).toEqual([]);
    expect(relay.events(mainnet.id).map((e) => e.address)).toEqual([
      ...Object.values(OP_ROUTES).map((r) => r.portal),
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
      addNative(ALICE, AMOUNT),
      call,
    ]);
    // A token deposit locks no ether.
    expect(await deliver(deposited({ mint: 0n, value: 0n }))).toEqual([
      { ...call, value: 0n },
    ]);
  });

  it("replays the actual Arbitrum gateway call including its alias and token data", async () => {
    const ticket = token.find(
      (l) => l.topics[0] === INBOX_MESSAGE_DELIVERED_TOPIC,
    )!;
    expect(
      (await relay.recognize({} as any, ticket, { txLogs: token } as any))
        ?.dstChainId,
    ).toBe(arbitrum.id);
    const [fund, call] = await deliver(ticket, token);
    expect(fund.account).toBe(call.from);
    expect(call).toMatchObject({
      from: getAddress("0x7253f1c8bbf02e6a6bd074e8d564c9a5420a1787"),
      to: getAddress("0x6d2457a4ad276000a615295f7a80f79e48ccd318"),
      value: 0n,
    });
    const { functionName, args } = decodeFunctionData({
      abi: bridgeAbi,
      data: call.data,
    });
    expect(functionName).toBe("finalizeInboundTransfer");
    expect(args.slice(0, 4)).toEqual([
      "0x58b6A8A3302369DAEc383334672404Ee733aB239",
      "0xFfa8d935Aa69273bBdE0628D428104b88Dd1331f",
      "0xFfa8d935Aa69273bBdE0628D428104b88Dd1331f",
      12718716804690000000000n,
    ]);
  });

  it("credits only the ETH deposit matching the inbox message number", async () => {
    expect(
      await relay.recognize({} as any, inbox, { txLogs: token } as any),
    ).toBeUndefined();
    expect(await deliver(inbox, [...token, ...eth])).toEqual([
      addNative(
        getAddress("0xce017f4dea974dcfe41701c22cc359276b13eb16"),
        0x34d1f36e8ac89f810n,
      ),
    ]);
  });
});
