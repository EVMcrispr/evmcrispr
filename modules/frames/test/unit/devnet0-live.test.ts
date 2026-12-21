import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jointDevnet0, type ProofFrameRpc } from "@evmcrispr/viem-frames";
import { type Hex, numberToHex, padHex, zeroHash } from "viem";
import * as host from "../examples/devnet0-live/batch";

const recipient = "0x1111111111111111111111111111111111111111";
const publicKey = padHex("0x0123", { size: 36 });
const network: ProofFrameRpc = async (q) =>
  q.method === "eth_chainId"
    ? "0x2a0f1895"
    : q.params[0] === "0x0"
      ? { number: "0x0", hash: jointDevnet0.genesisHash }
      : { timestamp: numberToHex(jointDevnet0.fork.timestamp) };
test("fixed EVML review returns precisely 19 wei to the funder with a bounded fee", async () => {
  const review = await host.reviewBatch(publicKey, recipient);
  expect(review.request.nonce).toBe(2n);
  expect(review.request.fees.maxFeeWei).toBe(3000000000000000n);
  expect(
    review.request.frames
      .slice(2)
      .map((f) => [f.mode, f.flags, f.target, f.valueWei]),
  ).toEqual([
    [2, 4, recipient, 7n],
    [2, 0, recipient, 12n],
  ]);
  expect(host.maximumSpend()).toBeLessThanOrEqual(250000000000000000n);
});
test("refuse a stale chain, wrong genesis or inactive fork before setup", async () => {
  await host.checkNetwork(network);
  for (const step of [0, 1, 2]) {
    let i = 0;
    await expect(
      host.checkNetwork(async (q) => (i++ === step ? "0x1" : network(q))),
    ).rejects.toThrow();
  }
});
test("record the local ID before dispatch, never repeat on ambiguous acceptance", async () => {
  const dir = mkdtempSync(join(tmpdir(), "d0-once-"));
  try {
    const hash = padHex("0x01");
    let attempts = 0;
    const dispatch = async (): Promise<Hex> => {
      attempts++;
      expect(readFileSync(join(dir, "frames.hash"), "utf8")).toBe(hash);
      throw Error("secret transport body");
    };
    await expect(host.sendOnce(dir, "frames", hash, dispatch)).rejects.toThrow(
      /uncertain/,
    );
    await expect(
      host.sendOnce(dir, "frames", hash, dispatch),
    ).rejects.toThrow();
    expect(attempts).toBe(1);
    await expect(
      host.sendOnce(dir, "factory", hash, async () => zeroHash),
    ).rejects.toThrow(/mismatch/);
    await host.sendOnce(dir, "validator", hash, async () => hash);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import { createPublicClient, custom } from "viem";
import receipt from "../../../../packages/viem-frames/test/fixtures/devnet0/receipt.json";
import rpcTx from "../../../../packages/viem-frames/test/fixtures/devnet0/transaction.json";
import * as live from "../examples/devnet0-live/live";

test("status only reads and binds the network, transaction, block and receipt", async () => {
  let pending = true;
  const rpc = createPublicClient({
    cacheTime: 0,
    transport: custom(
      {
        request: async (q) => {
          if (q.method === "eth_getTransactionByHash") return rpcTx;
          if (q.method === "eth_getTransactionReceipt")
            return pending ? null : receipt;
          if (
            q.method === "eth_getBlockByNumber" &&
            q.params[0] === rpcTx.blockNumber
          )
            return {
              hash: rpcTx.blockHash,
              number: rpcTx.blockNumber,
              transactions: Array(Number(rpcTx.transactionIndex))
                .fill(zeroHash)
                .concat(rpcTx.hash),
            };
          if (!["eth_getBlockByNumber", "eth_chainId"].includes(q.method))
            throw Error("unexpected method");
          return network(q);
        },
      },
      { retryCount: 0 },
    ),
  });
  const hash = rpcTx.hash as Hex;
  expect(await live.readIncluded(rpc, hash)).toBeNull();
  pending = false;
  expect((await live.readIncluded(rpc, hash))?.gasUsed).toBe(385184n);
  await expect(live.readIncluded(rpc, zeroHash)).rejects.toThrow();
});

import { spawnSync } from "node:child_process";

test("the public runner refuses unspecified mode and blocks in-project keys", () => {
  for (const args of [
    [],
    ["--init", `${process.cwd()}/untrusted`],
    ["--send", "/tmp"],
    ["--status", "0x01"],
  ]) {
    const result = spawnSync(
      process.execPath,
      [
        "--no-env-file",
        join(import.meta.dir, "../examples/devnet0-live/run.ts"),
        ...args,
      ],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Usage: devnet0");
  }
});
