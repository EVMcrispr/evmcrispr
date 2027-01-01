import "../../setup";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import {
  CANONICAL_DEPLOYMENT,
  encodeSafeDeployment,
  predictSafeAddress,
  safeFactoryAbi,
  safeInitializer,
} from "@evmcrispr/module-safe/transactions";
import {
  BindingsSpace,
  isTransactionAction,
  type TransactionAction,
} from "@evmcrispr/sdk";
import type { Entry } from "@evmcrispr/sdk/host";
import {
  getPublicClient,
  getTransports,
  getWalletClients,
} from "@evmcrispr/test-utils";
import { boxListener, evml, Interpreter } from "@evmcrispr/test-utils/evml";
import { HttpResponse, http } from "@evmcrispr/test-utils/msw/server";
import type { Address, Hex } from "viem";
import { concatHex, encodeFunctionData, erc20Abi, parseAbi, toHex } from "viem";
import { gnosis } from "viem/chains";
import { COW_SETTLEMENT } from "../../../src/order/api";
import { COMPOSABLE_COW, cowTwap } from "../../../src/twap/cow";
import {
  findRegistration,
  type ObservationBlock,
  settlementAbi,
} from "../../../src/twap/evidence";
import { partOrder, partUid } from "../../../src/twap/parts";
import { findReference } from "../../../src/twap/reference";
import { twapSnapshot } from "../../../src/twap/status";
import type { TwapReference } from "../../../src/twap/types";
import { twapWatchTiming } from "../../../src/twap/watch";
import { GNO, WXDAI } from "../../fixtures";
import { server } from "../../setup";

const tradeableAbi = parseAbi([
  "struct Params { address handler; bytes32 salt; bytes staticInput; }",
  "struct Order { address sellToken; address buyToken; address receiver; uint256 sellAmount; uint256 buyAmount; uint32 validTo; bytes32 appData; uint256 feeAmount; bytes32 kind; bool partiallyFillable; bytes32 sellTokenBalance; bytes32 buyTokenBalance; }",
  "function getTradeableOrderWithSignature(address owner, Params params, bytes offchainInput, bytes32[] proof) view returns (Order order, bytes signature)",
]);
const settleAbi = parseAbi([
  "struct Trade { uint256 sellTokenIndex; uint256 buyTokenIndex; address receiver; uint256 sellAmount; uint256 buyAmount; uint32 validTo; bytes32 appData; uint256 feeAmount; uint256 flags; uint256 executedAmount; bytes signature; }",
  "struct Interaction { address target; uint256 value; bytes callData; }",
  "function settle(address[] tokens, uint256[] clearingPrices, Trade[] trades, Interaction[][3] interactions)",
  "function authenticator() view returns (address)",
  "function freeFilledAmountStorage(bytes[] orderUids)",
]);
const authAbi = parseAbi([
  "function manager() view returns (address)",
  "function addSolver(address solver)",
]);

describe("TWAP > actual CoW settlement on a Gnosis fork", () => {
  const client = getPublicClient();
  const wallet = getWalletClients()[9];
  const owner = wallet.account!.address;
  // The Safe the orders are placed from; the wallet is its only owner.
  let safe: Address;
  let snapshot: Hex;
  let ref: TwapReference;
  let start: bigint;
  let firstTrade: Awaited<ReturnType<typeof trade>>;
  let firstFillTx: Hex;
  const total = 12n * 10n ** 18n;
  const refArg = () => ref.orderHash;
  const twapLine = `cow:twap ${total} ${WXDAI} to ${GNO} --parts 3 --every 60 --min 6 --offline true => [$order]`;
  /** The body run from the Safe. */
  const fromSafe = (body: string) =>
    `load safe\nsafe:execute ${safe} --allow-fallback-handler-to 0x2f55e8b20D0B9FEFA187AA7d00B6Cbe563605bF5 (\n${body}\n)`;
  /** Moves `amount` WXDAI from the wallet to the Safe. */
  const fund = (amount: bigint) =>
    send({
      to: WXDAI,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "transfer",
        args: [safe, amount],
      }),
    });

  async function send(action: TransactionAction, success = true) {
    const hash = await wallet.sendTransaction({
      account: wallet.account!,
      chain: gnosis,
      to: action.to,
      data: action.data,
      value: action.value,
      gas: 5_000_000n,
    });
    const receipt = await client.waitForTransactionReceipt({ hash });
    expect(receipt.status).toBe(success ? "success" : "reverted");
    return receipt;
  }
  async function run(
    body: string,
    interpreter = new Interpreter(evml.registry, {
      account: owner,
      transports: getTransports(),
      follow: false,
    }),
  ) {
    interpreter.switchChainId(100);
    await interpreter.interpret(
      `load swaps\nload cow\n${body}`,
      async (action) => {
        if (!isTransactionAction(action))
          throw new Error("Unexpected non-transaction action");
        return send(action);
      },
    );
    return interpreter;
  }
  async function trade(target = ref) {
    const [order, signature] = await client.readContract({
      address: COMPOSABLE_COW,
      abi: tradeableAbi,
      functionName: "getTradeableOrderWithSignature",
      args: [target.owner, target.params, "0x", []],
    });
    return {
      sellTokenIndex: 0n,
      buyTokenIndex: 1n,
      receiver: order.receiver,
      sellAmount: order.sellAmount,
      buyAmount: order.buyAmount,
      validTo: order.validTo,
      appData: order.appData,
      feeAmount: order.feeAmount,
      flags: 64n,
      executedAmount: 0n,
      signature: concatHex([target.owner, signature]),
    };
  }
  const settle = (
    value: Awaited<ReturnType<typeof trade>>,
    buyPrice = 10n ** 18n,
  ): TransactionAction => ({
    to: COW_SETTLEMENT,
    data: encodeFunctionData({
      abi: settleAbi,
      functionName: "settle",
      args: [[WXDAI, GNO], [1n, buyPrice], [value], [[], [], []]],
    }),
  });
  async function advance(time: bigint) {
    await client.request({
      method: "evm_setNextBlockTimestamp" as any,
      params: [Number(time)] as any,
    });
    await client.request({ method: "evm_mine" as any });
  }

  beforeAll(async () => {
    twapWatchTiming.every = 200;
    snapshot = (await client.request({ method: "evm_snapshot" as any })) as Hex;
    const auth = await client.readContract({
      address: COW_SETTLEMENT,
      abi: settleAbi,
      functionName: "authenticator",
    });
    const manager = await client.readContract({
      address: auth,
      abi: authAbi,
      functionName: "manager",
    });
    // Only the fork's allowlist is modified; all signature and settlement logic
    // runs in the real deployed contracts, without mocked Trade events.
    await client.request({
      method: "anvil_impersonateAccount" as any,
      params: [manager] as any,
    });
    await client.request({
      method: "anvil_setBalance" as any,
      params: [manager, toHex(10n ** 18n)] as any,
    });
    try {
      const hash = (await client.request({
        method: "eth_sendTransaction" as any,
        params: [
          {
            from: manager,
            to: auth,
            data: encodeFunctionData({
              abi: authAbi,
              functionName: "addSolver",
              args: [owner],
            }),
            gas: "0x1e8480",
          },
        ],
      })) as Hex;
      expect((await client.waitForTransactionReceipt({ hash })).status).toBe(
        "success",
      );
    } finally {
      await client.request({
        method: "anvil_stopImpersonatingAccount" as any,
        params: [manager] as any,
      });
    }
    await run(
      `swaps:wrap 50e18\nswaps:swap 1e18 ${WXDAI} to ${GNO} --min 1 --only [honeyswap] --to ${COW_SETTLEMENT}`,
    );
    const deployment = CANONICAL_DEPLOYMENT;
    const initializer = safeInitializer(
      [owner],
      1n,
      deployment.fallbackHandler,
    );
    const bytecode = await client.readContract({
      address: deployment.proxyFactory,
      abi: safeFactoryAbi,
      functionName: "proxyCreationCode",
    });
    const salt = BigInt(Date.now());
    safe = predictSafeAddress(deployment, bytecode, initializer, salt);
    await send(encodeSafeDeployment(deployment, initializer, salt));
    // Exactly one order's worth: what is left after its fills is what was
    // donated.
    await fund(total);
  }, 120000);
  afterAll(async () => {
    if (snapshot)
      await client.request({
        method: "evm_revert" as any,
        params: [snapshot] as any,
      });
  });
  afterEach(() => server.resetHandlers());

  it("ends a short-window schedule when the last part stops trading", async () => {
    const saved = await client.request({ method: "evm_snapshot" as any });
    try {
      const interpreter = await run(
        fromSafe(`${twapLine.replace(" =>", " --window 15 =>")}`),
      );
      const order = await findReference(
        client,
        100,
        interpreter.getBinding("$order", BindingsSpace.USER),
      );
      const began = BigInt((await cowTwap.status(client, order)).start!);
      await advance(began + 15n);
      expect((await cowTwap.status(client, order)).schedule).toBe(
        "between-windows",
      );
      await advance(began + 134n);
      const last = await trade(order);
      expect(BigInt(last.validTo)).toBe(began + 134n);
      expect((await cowTwap.status(client, order)).schedule).toBe("active");
      await advance(began + 135n);
      await expect(trade(order)).rejects.toThrow();
      const { status, items } = await twapSnapshot(client, order);
      expect(items[0].window).toBe("expired");
      expect(status.schedule).toBe("expired");
      expect(status.expired).toBe(true);
      expect(status.end).toBe((began + 135n).toString());
    } finally {
      await client.request({
        method: "evm_revert" as any,
        params: [saved] as any,
      });
    }
  }, 120000);

  it("registers a schedule and distinguishes no fills from a missing history", async () => {
    const interpreter = await run(fromSafe(twapLine));
    ref = await findReference(
      client,
      100,
      interpreter.getBinding("$order", BindingsSpace.USER),
    );
    expect(ref.owner).toBe(safe);
    const state = await cowTwap.status(client, ref);
    start = BigInt(state.start!);
    expect(state.filled).toBe("none");
    expect(state.evidence.complete).toBe(true);
    const unavailable = await cowTwap.status(
      { ...client, getLogs: async () => [] } as any,
      ref,
    );
    expect(unavailable.filled).toBe("unknown");
    expect(unavailable.evidence.complete).toBe(false);
  }, 120000);

  it("rejects a below-limit settlement, fills a part, then rejects a replay", async () => {
    firstTrade = await trade();
    await send(settle(firstTrade, 3n * 10n ** 18n), false);
    const receipt = await send(settle(firstTrade));
    firstFillTx = receipt.transactionHash;
    await send(settle(firstTrade), false);
    const uid = partUid(ref, start, 0n);
    expect(
      await client.readContract({
        address: COW_SETTLEMENT,
        abi: settlementAbi,
        functionName: "filledAmount",
        args: [uid],
      }),
    ).toBe(total / 3n);
    const state = await cowTwap.status(client, ref);
    expect(state.filled).toBe("partial");
    expect(state.filledParts).toBe(1);
    expect(state.executedSellAmount).toBe((total / 3n).toString());
    expect(state.executedBuyAmount).toBe("4");
    const saved = await client.request({ method: "evm_snapshot" as any });
    try {
      await advance(start + 181n);
      const expired = await cowTwap.status(client, ref);
      expect(expired.schedule).toBe("expired");
      expect(expired.filled).toBe("partial");
      expect(expired.filledParts).toBe(1);
    } finally {
      await client.request({
        method: "evm_revert" as any,
        params: [saved] as any,
      });
    }
  }, 120000);

  it("does not trust API completion, duplicates, or an empty balance", async () => {
    server.use(
      http.get("https://api.cow.fi/xdai/api/v2/trades", () =>
        HttpResponse.json(
          Array(3).fill({
            orderUid: partUid(ref, start, 0n),
            txHash: firstFillTx,
          }),
        ),
      ),
    );
    const state = await cowTwap.status(client, ref, { external: true });
    expect(state.filled).toBe("partial");
    expect(state.filledParts).toBe(1);
    expect(state.submission.state).toBe("not-observed");
    const incomplete = await cowTwap.status(
      {
        ...client,
        getLogs: async (args: any) => {
          if (args.address === COW_SETTLEMENT)
            throw new Error("archive range unavailable");
          return client.getLogs(args);
        },
      } as any,
      ref,
      { external: true },
    );
    expect(incomplete.filled).toBe("unknown");
    expect(incomplete.filledParts).toBe(1);
    expect(incomplete.evidence.complete).toBe(false);
    const fakeBalance = {
      ...client,
      readContract: async (args: any) =>
        args.functionName === "balanceOf" ? 0n : client.readContract(args),
    };
    expect((await cowTwap.status(fakeBalance as any, ref)).filled).toBe(
      "partial",
    );
  }, 120000);

  it("reports submission separately and returns bounded part pages", async () => {
    const registration = await findRegistration(
      client,
      ref,
      (await client.getBlock()) as ObservationBlock,
    );
    server.use(
      http.post("https://programmatic-orders.cow.fi/graphql", () =>
        HttpResponse.json({
          data: {
            programmaticOrders: {
              items: [
                {
                  chainId: 100,
                  owner: ref.owner,
                  hash: ref.orderHash,
                  txHash: registration.transactionHash,
                  status: "Completed",
                },
              ],
              totalCount: 1,
            },
          },
        }),
      ),
    );
    const discovered = await cowTwap.status(client, ref, { external: true });
    expect(discovered.discovery).toBe("observed");
    expect(discovered.submission.state).toBe("not-observed");
    expect(discovered.filled).toBe("partial");
    server.resetHandlers();
    server.use(
      http.post("https://api.cow.fi/xdai/api/v1/orders/by_uids", () =>
        HttpResponse.json([
          {
            order: {
              ...partOrder(ref, start, 0n),
              sellAmount: (total / 3n).toString(),
              buyAmount: "2",
              feeAmount: "0",
              uid: partUid(ref, start, 0n),
              owner: ref.owner,
              signingScheme: "eip1271",
              status: "fulfilled",
            },
          },
        ]),
      ),
    );
    const submitted = await cowTwap.status(client, ref, { external: true });
    expect(submitted.discovery).toBe("not-observed");
    expect(submitted.submission.state).toBe("observed");
    expect(submitted.filled).toBe("partial");
    for (const [offset, limit] of [
      [0, 0xffffffff],
      [0.5, 1],
      [-1, 1],
      [0, 1.5],
      [0, 0],
      [2 ** 32, 1],
    ]) {
      await expect(
        twapSnapshot(client, ref, {}, { offset, limit }),
      ).rejects.toThrow("128");
    }
    const snapshot = await twapSnapshot(
      client,
      ref,
      {},
      { offset: 0, limit: 2 },
    );
    expect(snapshot.items).toHaveLength(2);
    expect(snapshot.nextOffset).toBe(2);
    expect(snapshot.items[0].uid).toBe(partUid(ref, start, 0n));
    expect(snapshot.items[0].settlement?.transactionHash).toBe(firstFillTx);
    // Both links land on CoW Explorer: the part's order and its settlement.
    expect(snapshot.items[0].explorer).toBe(
      `https://explorer.cow.fi/gc/orders/${partUid(ref, start, 0n)}`,
    );
    expect(snapshot.items[0].settlement?.explorer).toBe(
      `https://explorer.cow.fi/gc/tx/${firstFillTx}?tab=orders`,
    );
    const interpreter = await run(`set $page @cow:twapParts(${refArg()} 1 1)`);
    const page = JSON.parse(
      interpreter.getBinding("$page", BindingsSpace.USER) as string,
    );
    expect(page.items[0].index).toBe(1);
    expect(page.nextOffset).toBe(2);
    for (const [offset, limit] of [
      [0, 0],
      [0, 129],
      [2 ** 32, 1],
    ])
      await expect(
        run(`set $page @cow:twapParts(${refArg()} ${offset} ${limit})`),
      ).rejects.toThrow("limit must be between 1 and 128");
  }, 120000);

  it("proves all fills before expiry even with donated sell tokens remaining", async () => {
    await send({
      to: WXDAI,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "transfer",
        args: [ref.owner, 1n],
      }),
    });
    for (let part = 1n; part < 3n; part++) {
      await advance(start + part * 60n);
      await send(settle(await trade()));
    }
    const state = await cowTwap.status(client, ref);
    expect(state.schedule).toBe("active");
    expect(state.filled).toBe("complete");
    expect(state.filledParts).toBe(3);
    expect(state.remainingSellBalance).toBe("1");
    expect(state.executedSellAmount).toBe(total.toString());
    // Removing a filled order keeps its history; the donation stays.
    await run(fromSafe(`cow:twap-cancel ${refArg()}`));
    const removed = await cowTwap.status(client, ref);
    expect(removed.registered).toBe(false);
    expect(removed.filled).toBe("complete");
    expect(removed.start).toBe(start.toString());
    expect(removed.remainingSellBalance).toBe("1");
    expect(removed.allowance).toBe("0");
  }, 120000);

  it("preserves fill history after expired fill-counter storage is freed", async () => {
    await advance(start + 181n);
    const uids = [0n, 1n, 2n].map((part) => partUid(ref, start, part));
    await send({
      to: COW_SETTLEMENT,
      data: encodeFunctionData({
        abi: settleAbi,
        functionName: "settle",
        args: [
          [],
          [],
          [],
          [
            [],
            [],
            [
              {
                target: COW_SETTLEMENT,
                value: 0n,
                callData: encodeFunctionData({
                  abi: settleAbi,
                  functionName: "freeFilledAmountStorage",
                  args: [uids],
                }),
              },
            ],
          ],
        ],
      }),
    });
    expect(
      await client.readContract({
        address: COW_SETTLEMENT,
        abi: settlementAbi,
        functionName: "filledAmount",
        args: [uids[0]],
      }),
    ).toBe(0n);
    expect((await cowTwap.status(client, ref)).filled).toBe("complete");
  }, 120000);

  it("invalidates a generated signature on cancellation and keeps the Safe's earlier order isolated", async () => {
    const previous = ref;
    await fund(total);
    const interpreter = await run(fromSafe(twapLine));
    ref = await findReference(
      client,
      100,
      interpreter.getBinding("$order", BindingsSpace.USER),
    );
    expect(ref.owner).toBe(previous.owner);
    const pending = await trade();
    // Both CoW services are down: the order hash resolves from recent
    // blocks and nothing else is asked of the API.
    let orderbookCalls = 0;
    let indexerCalls = 0;
    server.use(
      http.all("https://api.cow.fi/*", () => {
        orderbookCalls++;
        return new HttpResponse(null, { status: 503 });
      }),
      http.all("https://programmatic-orders.cow.fi/*", () => {
        indexerCalls++;
        return new HttpResponse(null, { status: 503 });
      }),
    );
    await run(fromSafe(`cow:twap-cancel ${refArg()}`));
    await send(settle(pending), false);
    expect((await cowTwap.status(client, ref)).filled).toBe("none");
    expect((await cowTwap.status(client, previous)).filled).toBe("complete");
    expect(orderbookCalls).toBe(0);
    expect(indexerCalls).toBe(1);
  }, 120000);

  it("discards evidence if the observation block is reorganized", async () => {
    const block = (await client.getBlock()) as ObservationBlock;
    const reorganized = {
      ...client,
      getBlock: async (args: any) =>
        args?.blockNumber === block.number
          ? { ...block, hash: `0x${"22".repeat(32)}` }
          : client.getBlock(args),
    };
    const state = await cowTwap.status(reorganized as any, ref, { block });
    expect(state.filled).toBe("unknown");
    expect(state.evidence.complete).toBe(false);
    expect(state.finality).toBe("unknown");
  }, 120000);
  it("follows the order in a status box until every part is settled", async () => {
    const saved = await client.request({ method: "evm_snapshot" as any });
    // Both CoW services are down: the box reads fills from the chain.
    server.use(
      http.all("https://api.cow.fi/*", () =>
        HttpResponse.json(null, { status: 503 }),
      ),
      http.all("https://programmatic-orders.cow.fi/*", () =>
        HttpResponse.json(null, { status: 503 }),
      ),
    );
    try {
      const boxes = new Map<string, Entry>();
      let changed = () => {};
      const interpreter = new Interpreter(evml.registry, {
        account: owner,
        transports: getTransports(),
        follow: true,
        onEntry: boxListener((box) => {
          boxes.set(box.id, box);
          changed();
        }),
      });
      const twapBox = () =>
        [...boxes.values()].find((box) => box.title.startsWith("TWAP "));
      const until = (predicate: () => boolean) =>
        new Promise<void>((resolve) => {
          changed = () => predicate() && resolve();
          changed();
        });
      await fund(total);
      const running = run(fromSafe(twapLine), interpreter);
      const waiting =
        "Executed 0/3\n\nOffline: the quote and the service were not checked";
      await until(() => twapBox()?.detail === waiting);
      // Shown only after its registration confirmed: after every
      // transaction box, never before.
      const firstSeen = [...boxes.keys()];
      expect(firstSeen.at(-1)).toBe(twapBox()!.id);
      expect(firstSeen.length).toBeGreaterThan(1);
      const order = await findReference(
        client,
        100,
        interpreter.getBinding("$order", BindingsSpace.USER),
      );
      const began = BigInt(
        (await cowTwap.status(client, order)).start as string,
      );
      await send(settle(await trade(order)));
      for (let part = 1n; part < 3n; part++) {
        await advance(began + part * 60n);
        await send(settle(await trade(order)));
      }
      await running;
      const box = twapBox()!;
      expect(box.state).toBe("done");
      expect(box.title).toBe("TWAP 12 WXDAI → GNO");
      expect(box.detail).toMatch(
        /^Executed 3\/3 \(avg [\d,.]+ (WXDAI\/GNO|GNO\/WXDAI)\)$/,
      );
      expect(box.history).toContain(waiting);
      expect(box.parent).toBeDefined();
      // No visible links: each settled segment of the bar links to its
      // settled order on CoW Explorer.
      expect(box.links ?? {}).toEqual({});
      expect(box.steps?.map((step) => step.state)).toEqual([
        "done",
        "done",
        "done",
      ]);
      for (const step of box.steps ?? [])
        expect(step.href).toStartWith("https://explorer.cow.fi/gc/orders/");
    } finally {
      await client.request({
        method: "evm_revert" as any,
        params: [saved] as any,
      });
    }
  }, 120000);
});
