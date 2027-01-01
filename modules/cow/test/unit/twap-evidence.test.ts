import "../setup";
import { describe, expect, it } from "bun:test";
import { HttpResponse, http } from "@evmcrispr/test-utils/msw/server";
import type { Hex, PublicClient, TransactionReceipt } from "viem";
import {
  encodeAbiParameters,
  encodeEventTopics,
  parseAbiParameters,
  zeroHash,
} from "viem";
import { COW_SETTLEMENT } from "../../src/order/api";
import {
  COMPOSABLE_COW,
  cowAbi,
  cowTwap,
  orderHash,
  paramsAbi,
} from "../../src/twap/cow";
import {
  canonicalReceipt,
  collectEvidence,
  findRegistration,
  type ObservationBlock,
  type Registration,
  receiptFills,
  settlementAbi,
} from "../../src/twap/evidence";
import { pagedLogs } from "../../src/twap/logs";
import { partOrder, partUid, uidPart } from "../../src/twap/parts";
import { twapSnapshot } from "../../src/twap/status";
import type { TwapReference } from "../../src/twap/types";
import { GNO, SOME_ADDRESS, WXDAI } from "../fixtures";
import upstreamFixtures from "../fixtures/twap-upstream.json";
import { server } from "../setup";

const params = cowTwap.buildParams(
  {
    sellToken: WXDAI,
    buyToken: GNO,
    receiver: SOME_ADDRESS,
    partSellAmount: 4n,
    minPartLimit: 2n,
    t0: 1700000000n,
    n: 3n,
    t: 3600n,
    span: 60n,
    appData: zeroHash,
  },
  zeroHash,
);
const ref: TwapReference = {
  version: 1,
  provider: "CoWSwap",
  chainId: 100,
  owner: SOME_ADDRESS,
  params,
  orderHash: orderHash(params),
};
const start = 1700000000n;
const hash = `0x${"11".repeat(32)}` as Hex;
const registration: Registration = {
  start,
  blockNumber: 10n,
  logIndex: 1,
  transactionHash: hash,
};
function receipt(index = 0n, sell = 4n, buy = 3n): TransactionReceipt {
  return {
    status: "success",
    transactionIndex: 1,
    transactionHash: hash,
    blockNumber: 11n,
    blockHash: hash,
    logs: [
      {
        address: COW_SETTLEMENT,
        blockNumber: 11n,
        blockHash: hash,
        transactionHash: hash,
        logIndex: 2,
        transactionIndex: 1,
        topics: encodeEventTopics({
          abi: settlementAbi,
          eventName: "Trade",
          args: { owner: ref.owner },
        }),
        data: encodeAbiParameters(
          parseAbiParameters("address,address,uint256,uint256,uint256,bytes"),
          [WXDAI, GNO, sell, buy, 0n, partUid(ref, start, index)],
        ),
      },
    ],
  } as unknown as TransactionReceipt;
}

describe("TWAP > settlement evidence", () => {
  it.each(upstreamFixtures)(
    "matches production registration and child UID on chain $reference.chainId",
    (fixture) => {
      // Captured independently from canonical registration receipts and published
      // CoW orderbook children. The fixture owners are external upstream Safes;
      // only the protocol encoding is compared.
      const reference = fixture.reference as unknown as TwapReference;
      const start = BigInt(fixture.start);
      const index = BigInt(fixture.part);
      expect(partUid(reference, start, index)).toBe(fixture.uid as Hex);
      const order = partOrder(reference, start, index);
      for (const [key, value] of Object.entries(fixture.order))
        expect(String(order[key as keyof typeof order]).toLowerCase()).toBe(
          String(value).toLowerCase(),
        );
    },
  );
  it("derives the exact inclusive validTo and reverses only authenticated UIDs", () => {
    expect(partOrder(ref, start, 0n).validTo).toBe(1700000059);
    expect(partOrder(ref, start, 2n).validTo).toBe(1700007259);
    expect(uidPart(ref, start, partUid(ref, start, 2n))).toBe(2n);
    expect(
      uidPart({ ...ref, chainId: 1 }, start, partUid(ref, start, 2n)),
    ).toBeNull();
    expect(
      uidPart({ ...ref, owner: GNO }, start, partUid(ref, start, 2n)),
    ).toBeNull();
    expect(uidPart(ref, start + 1n, partUid(ref, start, 2n))).toBeNull();
    expect(uidPart(ref, start, zeroHash)).toBeNull();
    expect(() => partOrder(ref, start, 3n)).toThrow();
  });

  it("counts only the expected settlement event during this registration's authorization", () => {
    expect(receiptFills(receipt(), ref, registration)).toHaveLength(1);
    const wrongContract = receipt();
    wrongContract.logs[0].address = GNO;
    expect(receiptFills(wrongContract, ref, registration)).toHaveLength(0);
    expect(
      receiptFills(receipt(), ref, {
        ...registration,
        removed: { blockNumber: 11n, logIndex: 1 },
      }),
    ).toHaveLength(0);
    expect(
      receiptFills(receipt(), ref, { ...registration, blockNumber: 12n }),
    ).toHaveLength(0);
    expect(() => receiptFills(receipt(0n, 3n), ref, registration)).toThrow(
      "conflicts",
    );
    expect(() => receiptFills(receipt(0n, 4n, 1n), ref, registration)).toThrow(
      "conflicts",
    );
  });

  it("does not count removed or inconsistent settlement logs", () => {
    for (const change of [
      { removed: true },
      { transactionHash: zeroHash },
      { blockNumber: 12n },
      { transactionIndex: 2 },
    ]) {
      const wrong = receipt();
      Object.assign(wrong.logs[0], change);
      expect(receiptFills(wrong, ref, registration)).toHaveLength(0);
    }
  });

  it("rejects receipts after the anchor block, reverted transactions and reorgs", async () => {
    const value = receipt();
    const client = {
      getTransactionReceipt: async () => value,
      getBlock: async () => ({ hash }),
    } as unknown as PublicClient;
    const block = { number: 12n, hash } as ObservationBlock;
    expect(await canonicalReceipt(client, hash, block)).toBe(value);
    await expect(canonicalReceipt(client, zeroHash, block)).rejects.toThrow(
      "transaction",
    );
    await expect(
      canonicalReceipt(client, hash, { ...block, number: 10n }),
    ).rejects.toThrow("observation");
    value.status = "reverted";
    await expect(canonicalReceipt(client, hash, block)).rejects.toThrow();
    value.status = "success";
    await expect(
      canonicalReceipt(
        { ...client, getBlock: async () => ({ hash: zeroHash }) } as any,
        hash,
        block,
      ),
    ).rejects.toThrow("reorganized");
  });

  const block = { number: 100n, hash } as ObservationBlock;
  const created = {
    ...registration,
    transactionIndex: 1,
    blockHash: hash,
    address: COMPOSABLE_COW,
    args: { owner: ref.owner, params },
    topics: encodeEventTopics({
      abi: cowAbi,
      eventName: "ConditionalOrderCreated",
      args: { owner: ref.owner },
    }),
    data: encodeAbiParameters(paramsAbi, [params]),
  };
  const chain = {
    getBlock: async () => block,
    getLogs: async () => [created],
    getTransactionReceipt: async () => ({
      ...receipt(),
      blockNumber: created.blockNumber,
      logs: [created],
    }),
    readContract: async () => true,
  };

  it("selects the newest registration even when the node returns newest first", async () => {
    const client = {
      ...chain,
      getLogs: async ({
        fromBlock,
        toBlock,
      }: {
        fromBlock: bigint;
        toBlock: bigint;
      }) =>
        [created, { ...created, blockNumber: 4n }].filter(
          (log) => log.blockNumber >= fromBlock && log.blockNumber <= toBlock,
        ),
    } as unknown as PublicClient;
    expect(await findRegistration(client, ref, block)).toEqual(registration);
  });

  it("rejects fractional part offsets before querying the chain", async () => {
    await expect(
      twapSnapshot({} as PublicClient, ref, {}, { offset: 0.5, limit: 1 }),
    ).rejects.toThrow("TWAP offset");
  });

  it("requires a single owner address in a discovery row", async () => {
    let owner: unknown = ref.owner;
    server.use(
      http.post("https://programmatic-orders.cow.fi/graphql", () =>
        HttpResponse.json({
          data: {
            programmaticOrders: {
              items: [
                { owner, chainId: 100, hash: ref.orderHash, txHash: hash },
              ],
            },
          },
        }),
      ),
      http.get("https://api.cow.fi/xdai/api/v2/trades", () =>
        HttpResponse.json([]),
      ),
    );
    const read = async () =>
      (await collectEvidence(withTrades([]), ref, block, true)).discovery;
    try {
      expect(await read()).toBe("observed");
      owner = [ref.owner];
      expect(await read()).toBe("not-observed");
    } finally {
      server.resetHandlers();
    }
  });

  it("does not accept an orderbook row for a different owner or with nested fields", async () => {
    const order = {
      ...partOrder(ref, start, 0n),
      sellAmount: "4",
      buyAmount: "2",
      feeAmount: "0",
      uid: partUid(ref, start, 0n),
      owner: ref.owner,
      signingScheme: "eip1271",
      status: "open",
    };
    let override: Record<string, unknown> = {};
    server.use(
      http.post("https://programmatic-orders.cow.fi/graphql", () =>
        HttpResponse.json({ data: { programmaticOrders: { items: [] } } }),
      ),
      http.get("https://api.cow.fi/xdai/api/v2/trades", () =>
        HttpResponse.json([]),
      ),
      http.post("https://api.cow.fi/xdai/api/v1/orders/by_uids", () =>
        HttpResponse.json([{ order: { ...order, ...override } }]),
      ),
    );
    const read = async () => {
      const client = withTrades([]);
      const { status } = await twapSnapshot(client, ref, {
        block: { ...block, timestamp: start },
        external: true,
      });
      return status.submission.state;
    };
    try {
      expect(await read()).toBe("observed");
      for (override of [
        { owner: WXDAI },
        { owner: [ref.owner] },
        { status: ["open"] },
        { uid: [order.uid] },
        { sellAmount: ["4"] },
      ])
        expect(await read()).toBe("not-observed");
    } finally {
      server.resetHandlers();
    }
  });

  it("requires the registration log to be in its receipt", async () => {
    const client = {
      ...chain,
      getTransactionReceipt: async () => ({
        ...(await chain.getTransactionReceipt()),
        logs: [],
      }),
    } as unknown as PublicClient;
    await expect(findRegistration(client, ref, block)).rejects.toThrow(
      "receipt",
    );
  });

  it("checks the transaction index of both registration logs against the receipt", async () => {
    const misplaced = { ...created, transactionIndex: 2 };
    for (const [filtered, mined] of [
      [misplaced, created],
      [created, misplaced],
    ]) {
      const client = {
        ...chain,
        getLogs: async () => [filtered],
        getTransactionReceipt: async () => ({
          ...(await chain.getTransactionReceipt()),
          logs: [mined],
        }),
      } as unknown as PublicClient;
      await expect(findRegistration(client, ref, block)).rejects.toThrow(
        "receipt",
      );
    }
  });

  const settlement = (txHash: Hex, index: bigint) => {
    const tx = receipt(index);
    tx.transactionHash = txHash;
    tx.logs[0].transactionHash = txHash;
    return tx;
  };
  function withTrades(trades: TransactionReceipt[], missing = false) {
    return {
      ...chain,
      getLogs: async ({ address }: { address: Hex }) =>
        address === COMPOSABLE_COW
          ? [created]
          : trades.map((tx, i) => ({
              ...tx.logs[0],
              args: {
                owner: ref.owner,
                orderUid: partUid(ref, start, BigInt(i % 3)),
              },
            })),
      getTransactionReceipt: async ({ hash: id }: { hash: Hex }) => {
        const tx = trades.find((t) => t.transactionHash === id);
        if (!tx) return chain.getTransactionReceipt();
        return missing ? { ...tx, logs: [] } : tx;
      },
    } as unknown as PublicClient;
  }

  it("requests strict decoding before counting settlement logs", async () => {
    const client = withTrades([settlement(zeroHash, 0n)]);
    const getLogs = client.getLogs;
    let strict: boolean | undefined;
    client.getLogs = ((query: Parameters<typeof getLogs>[0]) => {
      if (query?.address === COW_SETTLEMENT) strict = query.strict;
      return getLogs(query);
    }) as typeof getLogs;
    const evidence = await collectEvidence(client, ref, block);
    expect(evidence.fills.size).toBe(1);
    expect(strict).toBe(true);
  });

  it("keeps a fill unknown when its RPC log is absent from the receipt", async () => {
    const client = withTrades([settlement(zeroHash, 0n)], true);
    const result = await collectEvidence(client, ref, block);
    expect(result.complete).toBe(false);
    expect(result.fills.size).toBe(0);
    expect(result.reasons[0]).toContain("receipt");
  });

  it("withholds the disputed part when two settlements claim it", async () => {
    const trades = ["aa", "bb", "cc", "dd"].map((byte, i) =>
      settlement(`0x${byte.repeat(32)}`, BigInt(i % 3)),
    );
    const result = await collectEvidence(withTrades(trades), ref, block);
    expect(result.complete).toBe(false);
    expect(result.fills.has(0)).toBe(false);
    expect(result.fills.size).toBe(2);
    expect(result.reasons[0]).toContain("Conflicting");
  });

  it("stops looking for the removal block when cancelled", async () => {
    const controller = new AbortController();
    let reads = 0;
    const client = {
      ...chain,
      readContract: async ({ blockNumber }: { blockNumber: bigint }) => {
        if (++reads === 3) controller.abort(new Error("cancel bisection"));
        return blockNumber < 50n;
      },
    } as unknown as PublicClient;
    await expect(
      findRegistration(client, ref, block, controller.signal),
    ).rejects.toThrow("cancel bisection");
    expect(reads).toBe(3);
  });

  it("paginates RPC ranges and never calls a budget-truncated scan complete", async () => {
    const seen: [bigint, bigint][] = [];
    const result = await pagedLogs(
      async (from, to) => {
        seen.push([from, to]);
        return [from];
      },
      5n,
      10005n,
    );
    expect(result.complete).toBe(true);
    expect(seen).toEqual([
      [5n, 5004n],
      [5005n, 10004n],
      [10005n, 10005n],
    ]);
    const truncated = await pagedLogs(async () => [], 0n, 1000000n);
    expect(truncated.complete).toBe(false);
    expect(truncated.reason).toContain("budget");
    const unavailable = await pagedLogs(
      async () => {
        throw new Error("archive missing");
      },
      0n,
      10n,
    );
    expect(unavailable.complete).toBe(false);
  });
});
