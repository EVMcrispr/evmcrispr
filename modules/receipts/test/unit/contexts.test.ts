import { expect, test } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import { type Module, Num } from "@evmcrispr/sdk";
import { custom, TransactionReceiptNotFoundError } from "viem";
import Receipts from "../../src";
import { resolveBlock } from "../../src/utils/blockContext";
import { resolveTxContext } from "../../src/utils/txContext";

const hash = `0x${"11".repeat(32)}` as const;
const blockHash = `0x${"22".repeat(32)}` as const;
const tx = { hash, blockHash, blockNumber: 1n };
const receipt = {
  transactionHash: hash,
  blockHash,
  blockNumber: 1n,
  logs: [],
  status: "success",
};
function fixture(client: object) {
  return { getChainId: async () => 1, getClient: async () => client } as Module;
}

test("a block number must be whole even beyond the display precision", async () => {
  const module = fixture({ getBlock: async () => ({ number: 1n }) });
  await expect(
    resolveBlock(module, Num("1.00000000000000000001")),
  ).rejects.toThrow(/block number/);
  await expect(resolveBlock(module, "")).rejects.toThrow(/block number/);
});

async function sealedFee(oldestBlock: string, fee: string, excess = "0x0") {
  const { registry } = createEvml().use(Receipts);
  const printed: string[] = [];
  const interpreter = new Interpreter(registry, {
    account: "0x1111111111111111111111111111111111111111",
    chainId: 100,
    onOutput: (text) => printed.push(text),
    transports: {
      100: custom({
        request: async ({ method, params }) => {
          if (method === "eth_getBlockByNumber")
            return {
              number: "0x1",
              timestamp: "0x6a700000",
              hash: blockHash,
              excessBlobGas: excess,
            };
          if (method === "eth_feeHistory") {
            expect(params).toEqual(["0x1", "0x1", []]);
            return { oldestBlock, baseFeePerBlobGas: [fee, "0x55"] };
          }
          throw new Error(method);
        },
      }),
    },
  });
  await interpreter.interpret(
    "load receipts\nprint @receipts:block.blobBaseFee(1)",
  );
  return printed;
}

test("even with zero excess, the floor belongs to the chain", async () => {
  expect(await sealedFee("0x1", "0x3b9aca00")).toEqual(["1000000000"]);
  expect(await sealedFee("0x1", "0xa", "0x1")).toEqual(["10"]);
});

test("an absent or mismatched fee history cannot price a block", async () => {
  await expect(sealedFee("0x2", "0x1")).rejects.toThrow(/blob fee/);
  await expect(sealedFee("0x1", "0x0")).rejects.toThrow(/blob fee/);
});

test("tx.status never treats an unavailable execution status as a revert", async () => {
  const { registry } = createEvml().use(Receipts);
  const interpreter = new Interpreter(registry, {
    account: "0x1111111111111111111111111111111111111111",
    chainId: 1,
    transports: {
      1: custom({
        request: async ({ method }) => {
          if (method === "eth_getTransactionByHash")
            return { ...tx, blockNumber: "0x1" };
          if (method === "eth_getTransactionReceipt")
            return { ...receipt, blockNumber: "0x1", status: null };
          throw new Error(method);
        },
      }),
    },
  });
  await expect(
    interpreter.interpret(`load receipts\nprint @receipts:tx.status(${hash})`),
  ).rejects.toThrow("no execution status");
});

test("a transport failure cannot say a transaction or block is absent or pending", async () => {
  const fail = async () => {
    throw new Error("RPC offline");
  };
  const missing = fixture({ getTransaction: fail, getBlock: fail });
  await expect(resolveTxContext(missing, hash)).rejects.toThrow("RPC offline");
  await expect(resolveBlock(missing)).rejects.toThrow("RPC offline");
  const mined = fixture({
    getTransaction: async () => tx,
    getTransactionReceipt: fail,
  });
  await expect(resolveTxContext(mined, hash)).rejects.toThrow("RPC offline");
});

test("a pending transaction can be mined later without caching its pending state", async () => {
  let mined = false;
  const module = fixture({
    getTransaction: async () =>
      mined ? tx : { hash, blockHash: null, blockNumber: null },
    getTransactionReceipt: async () => {
      if (!mined) throw new TransactionReceiptNotFoundError({ hash });
      return receipt;
    },
  });
  const pending = await resolveTxContext(module, hash);
  expect(pending.receipt).toBeNull();
  await expect(pending.getBlock()).rejects.toThrow("pending");
  mined = true;
  expect((await resolveTxContext(module, hash)).receipt?.blockHash).toBe(
    blockHash,
  );
});

test("a missing receipt for a mined transaction is not pending", async () => {
  const module = fixture({
    getTransaction: async () => tx,
    getTransactionReceipt: async () => {
      throw new TransactionReceiptNotFoundError({ hash });
    },
  });
  await expect(resolveTxContext(module, hash)).rejects.toBeInstanceOf(
    TransactionReceiptNotFoundError,
  );
});

test("a failed block read can be retried while successful lookups are shared", async () => {
  let reads = 0;
  const module = fixture({
    getTransaction: async () => tx,
    getTransactionReceipt: async () => receipt,
    getBlock: async () => {
      if (++reads === 1) throw new Error("RPC offline");
      return { timestamp: 123n, hash: blockHash, number: 1n };
    },
  });
  const context = await resolveTxContext(module, hash);
  await expect(context.getBlock()).rejects.toThrow("RPC offline");
  const retry = await resolveTxContext(module, hash);
  expect((await retry.getBlock()).timestamp).toBe(123n);
  expect((await context.getBlock()).timestamp).toBe(123n);
  expect(reads).toBe(2);
});

for (const [label, transaction, response] of [
  ["wrong transaction", { ...tx, hash: blockHash }, receipt],
  ["wrong receipt", tx, { ...receipt, transactionHash: blockHash }],
  ["different block hash", tx, { ...receipt, blockHash: hash }],
  ["different block number", tx, { ...receipt, blockNumber: 2n }],
  ["removed log", tx, { ...receipt, logs: [{ removed: true }] }],
  [
    "another transaction's log",
    tx,
    { ...receipt, logs: [{ transactionHash: blockHash }] },
  ],
] as const) {
  test(`rejects ${label} without caching the inconsistent answer`, async () => {
    let bad = true;
    const module = fixture({
      getTransaction: async () => (bad ? transaction : tx),
      getTransactionReceipt: async () => (bad ? response : receipt),
    });
    await expect(resolveTxContext(module, hash)).rejects.toThrow(
      /transaction|block|receipt/i,
    );
    bad = false;
    expect((await resolveTxContext(module, hash)).receipt).toMatchObject(
      receipt,
    );
  });
}

test("never uses a different block for a timestamp or a numbered lookup", async () => {
  const module = fixture({
    getTransaction: async () => tx,
    getTransactionReceipt: async () => receipt,
    getBlock: async () => ({ hash, number: 2n, timestamp: 123n }),
  });
  const context = await resolveTxContext(module, hash);
  await expect(context.getBlock()).rejects.toThrow(/block/);
  await expect(resolveBlock(module, 1n)).rejects.toThrow(/block/);
});
