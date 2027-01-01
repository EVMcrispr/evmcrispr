import { expect, it } from "bun:test";
import { RevertError } from "@evmcrispr/sdk";
import {
  createPublicClient,
  createWalletClient,
  custom,
  type Hex,
  numberToHex,
} from "viem";
import { type ForkManager, ownHistory } from "../../src/lib/forks";
import { nodeRevert, sendToNode } from "../../src/lib/node-transaction";

const FROM = "0x64C007ba4Ab6184753Dc1e8E7263E8D06831C5f6";
const TO = "0x2222222222222222222222222222222222222222";
const HASH = `0x${"ab".repeat(32)}` as Hex;
const DATA = `0x${"cd".repeat(4)}` as Hex;

/** A node that runs `send` for a transaction. */
function nodeWhere(send: (mine: () => Hex) => unknown) {
  let head = 10n;
  let dated = 0;
  const calls: string[] = [];
  const transport = custom(
    {
      async request({ method }) {
        calls.push(method);
        const mined = head > 10n;
        switch (method) {
          case "eth_sendTransaction":
            return send(() => {
              head++;
              return HASH;
            });
          case "eth_getTransactionCount":
            return mined ? "0x5" : "0x4";
          case "eth_getBalance":
            return "0x64";
          case "eth_blockNumber":
            return numberToHex(head);
          case "eth_estimateGas":
            throw Object.assign(new Error("execution reverted"), {
              code: 3,
              data: DATA,
            });
          case "eth_getBlockByNumber":
            return {
              number: numberToHex(head),
              timestamp: "0x1",
              gasLimit: "0x1c9c380",
              baseFeePerGas: "0x0",
              transactions: mined
                ? [{ hash: HASH, from: FROM.toLowerCase(), nonce: "0x4" }]
                : [],
            };
          case "eth_getTransactionReceipt":
            return {
              transactionHash: HASH,
              blockNumber: numberToHex(head),
              status: "0x0",
              gasUsed: "0x5208",
              logs: [],
            };
          default:
            return null;
        }
      },
    },
    { retryCount: 0 },
  );
  const manager = {
    mode: "hardhat",
    baseFee: 0n,
    active: {
      chainId: 100,
      publicClient: createPublicClient({ transport, pollingInterval: 1 }),
      walletClient: createWalletClient({ transport }),
    },
    dateNextBlock: async () => () => void dated++,
  } as unknown as ForkManager;
  return { manager, calls, dated: () => dated };
}

it("takes a failed transaction from the block a node threw about, once", async () => {
  const { manager, calls, dated } = nodeWhere((mine) => {
    mine();
    throw new Error("Transaction reverted without a reason");
  });
  const mined = await sendToNode(
    manager,
    { from: FROM, to: TO },
    FROM,
    () => undefined,
  );
  expect(mined.receipt).toMatchObject({
    status: "reverted",
    transactionHash: HASH,
    blockNumber: 11n,
  });
  expect(mined.revertData).toBe(DATA);
  const error = nodeRevert(mined, "Transaction failed.");
  expect(error).toBeInstanceOf(RevertError);
  expect(error.blockNumber).toBe(11n);
  expect(dated()).toBe(1);
  expect(calls.filter((m) => m === "eth_sendTransaction")).toHaveLength(1);
});

it("has nothing of a transaction the node refused", async () => {
  const { manager, dated } = nodeWhere(() => {
    throw new Error("the pool is full");
  });
  await expect(
    sendToNode(manager, { from: FROM, to: TO }, FROM, () => undefined),
  ).rejects.toThrow("the pool is full");
  expect(dated()).toBe(0);
});

it("hides what a node finds of the real chain after the fork", async () => {
  const block = { number: "0xb", hash: `0x${"01".repeat(32)}` };
  const theirs = { blockNumber: "0xb", blockHash: `0x${"02".repeat(32)}` };
  let found: object | null = theirs;
  const { request } = ownHistory(
    custom({
      request: async ({ method }) =>
        method === "eth_getBlockByNumber" ? block : found,
    }),
  )({});
  for (const method of [
    "eth_getTransactionByHash",
    "eth_getTransactionReceipt",
  ]) {
    found = theirs;
    expect(await request({ method, params: [HASH] })).toBeNull();
    found = { ...theirs, blockHash: block.hash };
    expect(await request({ method, params: [HASH] })).toEqual(found);
  }
  found = { number: "0xb", hash: theirs.blockHash };
  expect(
    await request({ method: "eth_getBlockByHash", params: [HASH, false] }),
  ).toBeNull();
});
