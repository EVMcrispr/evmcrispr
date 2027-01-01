import "../setup";
import { afterEach, describe, expect, it } from "bun:test";
import { HttpResponse, http } from "@evmcrispr/test-utils/msw/server";
import type { PublicClient } from "viem";
import { encodeAbiParameters, encodeEventTopics, padHex, zeroHash } from "viem";
import type Cow from "../../src";
import {
  COMPOSABLE_COW,
  cowAbi,
  cowTwap,
  orderHash,
  paramsAbi,
} from "../../src/twap/cow";
import {
  findReference,
  rememberReference,
  resolveReference,
} from "../../src/twap/reference";
import { server } from "../setup";

afterEach(() => server.resetHandlers());

const receiver = "0x1111111111111111111111111111111111111111";
const params = cowTwap.buildParams(
  {
    sellToken: "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d",
    buyToken: "0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb",
    receiver,
    partSellAmount: 4n * 10n ** 18n,
    minPartLimit: 1n,
    t0: 0n,
    n: 3n,
    t: 3600n,
    span: 0n,
    appData: zeroHash,
  },
  padHex("0x1234", { size: 32 }),
);
const hash = orderHash(params);

const encodeCreated = (owner: `0x${string}`) => ({
  topics: encodeEventTopics({
    abi: cowAbi,
    eventName: "ConditionalOrderCreated",
    args: { owner },
  }),
  data: encodeAbiParameters(paramsAbi, [params]),
});

/** A chain with no registrations: every lookup must come back empty. */
function emptyChain(calls: string[] = []) {
  return {
    getBlock: async () => ({ number: 100_000n }),
    getLogs: async ({ fromBlock }: { fromBlock: bigint }) => {
      calls.push(`logs:${fromBlock}`);
      return [];
    },
    getTransactionReceipt: async () => {
      calls.push("receipt");
      return { status: "success", logs: [] };
    },
  } as unknown as PublicClient;
}

const indexed = (items: unknown[]) =>
  server.use(
    http.post("https://programmatic-orders.cow.fi/graphql", () =>
      HttpResponse.json({ data: { programmaticOrders: { items } } }),
    ),
  );

describe("TWAP > order hash resolution", () => {
  it("keeps the owner's order when two Safes register the same parameters in one script", async () => {
    let sender = receiver;
    const module = {
      getChainId: async () => 100,
      getSender: async () => sender,
      twapOrders: new Map(),
    } as unknown as Cow;
    const other = "0x2222222222222222222222222222222222222222";
    for (const owner of [receiver, other] as const)
      rememberReference(module, {
        provider: "CoWSwap",
        version: 1,
        chainId: 100,
        params,
        owner,
        orderHash: hash,
      });
    expect((await resolveReference(module, hash)).owner).toBe(receiver);
    sender = other;
    expect((await resolveReference(module, hash)).owner).toBe(other);
    sender = "0x3333333333333333333333333333333333333333";
    await expect(resolveReference(module, hash)).rejects.toThrow(
      "several Safes",
    );
  });

  it("reads a full page and then block zero on a young chain", async () => {
    const calls: string[] = [];
    const client = {
      ...emptyChain(calls),
      getBlock: async () => ({ number: 5000n }),
    } as PublicClient;
    await expect(
      findReference(client, 42161, hash, { external: false }),
    ).rejects.toThrow("not registered");
    expect(calls).toEqual(["logs:1", "logs:0"]);
  });

  it("checks older pages for the sender's registration of the same order", async () => {
    const other = "0x2222222222222222222222222222222222222222";
    const chain = {
      ...emptyChain(),
      getLogs: async ({
        fromBlock,
        toBlock,
      }: {
        fromBlock: bigint;
        toBlock: bigint;
      }) => {
        if (toBlock - fromBlock >= 5000n) throw new Error("range too wide");
        return [
          { block: 99000n, owner: other },
          { block: 94000n, owner: receiver },
        ]
          .filter(({ block }) => fromBlock <= block && block <= toBlock)
          .map(({ owner }) => ({
            address: COMPOSABLE_COW,
            args: { owner, params },
          }));
      },
    } as unknown as PublicClient;
    const ref = await findReference(chain, 8453, hash, {
      external: false,
      owner: receiver,
    });
    expect(ref.owner).toBe(receiver);
    await expect(
      findReference(chain, 8453, hash, { external: false }),
    ).rejects.toThrow("several Safes");
  });

  it("prefers the sender when the indexer only knows another Safe's copy", async () => {
    const other = "0x2222222222222222222222222222222222222222";
    const txHash = `0x${"ab".repeat(32)}`;
    indexed([{ owner: other, ...params, hash, txHash }]);
    const chain = {
      ...emptyChain(),
      getTransactionReceipt: async () => ({
        status: "success",
        transactionHash: txHash,
        logs: [{ address: COMPOSABLE_COW, ...encodeCreated(other) }],
      }),
      getLogs: async () => [
        { address: COMPOSABLE_COW, args: { owner: receiver, params } },
      ],
    } as unknown as PublicClient;
    expect(
      (await findReference(chain, 100, hash, { owner: receiver })).owner,
    ).toBe(receiver);
    expect(
      (await findReference(chain, 100, hash, { owner: other })).owner,
    ).toBe(other);
  });

  it("keeps every block in range when a node limits the page size", async () => {
    let next = 100000n;
    const chain = {
      ...emptyChain(),
      getLogs: async ({
        fromBlock,
        toBlock,
      }: {
        fromBlock: bigint;
        toBlock: bigint;
      }) => {
        if (toBlock - fromBlock + 1n > 1250n) throw new Error("range too wide");
        if (toBlock !== next) throw new Error("skipped or repeated block");
        next = fromBlock - 1n;
        return [];
      },
    } as unknown as PublicClient;
    await expect(
      findReference(chain, 8453, hash, { external: false }),
    ).rejects.toThrow("was not found");
    expect(next).toBe(89199n);
  });

  it("takes only an order hash", async () => {
    for (const order of [JSON.stringify({ orderHash: hash }), "0x1234", 42])
      await expect(findReference(emptyChain(), 100, order)).rejects.toThrow(
        "pass the order hash bound by cow:twap",
      );
    await expect(findReference(emptyChain(), 10, hash)).rejects.toThrow(
      "not available",
    );
  });

  it("ignores an indexer row its receipt does not confirm, then scans recent blocks", async () => {
    indexed([
      {
        owner: receiver,
        ...params,
        hash,
        txHash: `0x${"ab".repeat(32)}`,
      },
    ]);
    const calls: string[] = [];
    await expect(findReference(emptyChain(calls), 42161, hash)).rejects.toThrow(
      "CoW's order indexer does not list it and it was not registered in about the last six hours of blocks",
    );
    // Newest page first, down to the six-hour floor and no further.
    expect(calls[0]).toBe("receipt");
    expect(calls[1]).toBe("logs:95001");
    expect(calls.at(-1)).toBe("logs:13600");
    expect(calls).toHaveLength(19);
  });

  it("resolves a verified order whichever app registered it", async () => {
    const txHash = `0x${"ab".repeat(32)}` as const;
    indexed([{ owner: receiver, ...params, hash, txHash }]);
    const chain = {
      ...emptyChain(),
      getTransactionReceipt: async () => ({
        status: "success",
        transactionHash: txHash,
        logs: [
          {
            address: COMPOSABLE_COW,
            ...encodeCreated(receiver),
          },
        ],
      }),
    } as unknown as PublicClient;
    const ref = await findReference(chain, 100, hash);
    expect(ref.owner).toBe(receiver);
    expect(ref.orderHash).toBe(hash);
  });

  it("rejects a matching registration event from another transaction", async () => {
    const txHash = `0x${"ab".repeat(32)}` as const;
    indexed([{ owner: receiver, ...params, hash, txHash }]);
    const chain = {
      ...emptyChain(),
      getTransactionReceipt: async () => ({
        status: "success",
        transactionHash: zeroHash,
        logs: [{ address: COMPOSABLE_COW, ...encodeCreated(receiver) }],
      }),
    } as unknown as PublicClient;
    await expect(findReference(chain, 100, hash)).rejects.toThrow("not found");
  });

  it("ignores an indexed registration when the event contradicts its receipt", async () => {
    const txHash = `0x${"ab".repeat(32)}` as const;
    indexed([{ owner: receiver, ...params, hash, txHash }]);
    for (const mismatch of [
      { transactionHash: zeroHash },
      { blockHash: zeroHash },
      { blockNumber: 20n },
      { transactionIndex: 1 },
    ]) {
      const chain = {
        ...emptyChain(),
        getTransactionReceipt: async () => ({
          status: "success",
          transactionHash: txHash,
          blockHash: txHash,
          blockNumber: 19n,
          transactionIndex: 0,
          logs: [
            {
              address: COMPOSABLE_COW,
              ...encodeCreated(receiver),
              ...mismatch,
            },
          ],
        }),
      } as unknown as PublicClient;
      await expect(findReference(chain, 100, hash)).rejects.toThrow(
        "not found",
      );
    }
  });

  it("ignores registrations outside the block range the RPC was asked for", async () => {
    const chain = {
      ...emptyChain(),
      getLogs: async () =>
        [1n, 100001n].map((blockNumber) => ({
          address: COMPOSABLE_COW,
          blockNumber,
          args: { owner: receiver, params },
        })),
    } as unknown as PublicClient;
    await expect(
      findReference(chain, 100, hash, { external: false }),
    ).rejects.toThrow("not found");
  });

  it("stops a cancelled RPC scan before requesting another page", async () => {
    const controller = new AbortController();
    let pages = 0;
    const chain = {
      ...emptyChain(),
      getLogs: async () => {
        pages++;
        controller.abort(new Error("stop scanning"));
        return [];
      },
    } as unknown as PublicClient;
    await expect(
      findReference(chain, 100, hash, {
        external: false,
        signal: controller.signal,
      }),
    ).rejects.toThrow("stop scanning");
    expect(pages).toBe(1);
  });

  it("skips indexer rows whose params do not hash to the order", async () => {
    indexed([
      {
        owner: receiver,
        ...params,
        salt: zeroHash,
        hash,
        txHash: `0x${"ab".repeat(32)}`,
      },
    ]);
    const calls: string[] = [];
    await expect(findReference(emptyChain(calls), 100, hash)).rejects.toThrow(
      "does not list it",
    );
    expect(calls).not.toContain("receipt");
  });

  it("falls back to recent blocks while the indexer is down", async () => {
    server.use(
      http.post(
        "https://programmatic-orders.cow.fi/graphql",
        () => new HttpResponse(null, { status: 503 }),
      ),
    );
    await expect(findReference(emptyChain(), 100, hash)).rejects.toThrow(
      "CoW's order indexer was unavailable",
    );
  });

  it("never calls the indexer when external reads are off", async () => {
    let called = false;
    server.use(
      http.post("https://programmatic-orders.cow.fi/graphql", () => {
        called = true;
        return HttpResponse.json({});
      }),
    );
    await expect(
      findReference(emptyChain(), 100, hash, { external: false }),
    ).rejects.toThrow("CoW's order indexer was skipped");
    expect(called).toBe(false);
  });
});
