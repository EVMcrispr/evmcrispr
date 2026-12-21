import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startNode } from "@evmcrispr/test-utils";
import {
  decodeDevnet0Transaction,
  hashDevnet0Transaction,
  jointDevnet0,
} from "@evmcrispr/viem-frames";
import {
  createPublicClient,
  createTestClient,
  custom,
  type Hex,
  http,
  padHex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { devnet0FrameAccount } from "../../src";
import { chainId, funding, reviewBatch } from "../examples/devnet0-live/batch";
import * as live from "../examples/devnet0-live/live";
import * as setup from "../examples/devnet0-live/setup";

test("deploy and fund exactly once with pinned code, then reject changed helpers", async () => {
  const node = await startNode([
    "--chain-id",
    String(chainId),
    "--timestamp",
    "1800000000",
  ]);
  const dir = mkdtempSync(join(tmpdir(), "d0-deploy-"));
  try {
    const testClient = createTestClient({
      mode: "anvil",
      transport: http(node.url),
    });
    const local = createPublicClient({ transport: http(node.url) });
    const payer = privateKeyToAccount(generatePrivateKey());
    const publicKey = padHex("0x0123", { size: 36 });
    const account = devnet0FrameAccount({ publicKey });
    let stale = true;
    const sent: Hex[] = [];
    const rpc = createPublicClient({
      cacheTime: 0,
      pollingInterval: 10,
      transport: custom(
        {
          request: async (q) => {
            if (q.method === "eth_getBlockByNumber" && q.params[0] === "0x0")
              return { number: "0x0", hash: jointDevnet0.genesisHash };
            if (
              q.method === "eth_sendRawTransaction" &&
              q.params[0].startsWith("0x06")
            ) {
              sent.push(q.params[0]);
              return hashDevnet0Transaction(
                decodeDevnet0Transaction(q.params[0]),
              ).txHash;
            }
            if (
              stale &&
              q.method === "eth_getTransactionCount" &&
              q.params[0].toLowerCase() === account.account.toLowerCase() &&
              q.params[1] === "pending"
            )
              return "0x3";
            return local.request(q);
          },
        },
        { retryCount: 0 },
      ),
    });
    await testClient.setBalance({ address: payer.address, value: 10n ** 18n });
    await expect(
      setup.ensureDeployment(local, dir, payer, publicKey),
    ).rejects.toThrow(/genesis/);
    expect(await local.getTransactionCount({ address: payer.address })).toBe(0);
    await expect(
      setup.ensureDeployment(rpc, dir, payer, publicKey),
    ).rejects.toThrow();
    expect(await local.getBalance({ address: account.account })).toBe(0n);
    expect(await local.getTransactionCount({ address: payer.address })).toBe(3);
    stale = false;
    await setup.ensureDeployment(rpc, dir, payer, publicKey);
    expect(await local.getBalance({ address: account.account })).toBe(funding);
    await setup.ensureDeployment(rpc, dir, payer, publicKey);
    expect(await local.getTransactionCount({ address: payer.address })).toBe(4);
    let signatures = 0;
    const signer = {
      publicKey,
      sign: async () => {
        signatures++;
        return padHex("0x01", { size: 5646 });
      },
      verify: async () => true,
    };
    const approved = (await reviewBatch(publicKey, payer.address)).sigHash;
    await expect(
      live.submitBatch(
        rpc,
        dir,
        payer.address,
        signer,
        padHex("0x01", { size: 32 }),
      ),
    ).rejects.toThrow(/approval/i);
    expect(signatures).toBe(0);
    expect(sent).toHaveLength(0);
    const cancelled = AbortSignal.abort();
    await expect(
      live.submitBatch(rpc, dir, payer.address, signer, approved, cancelled),
    ).rejects.toThrow();
    expect(signatures).toBe(0);
    const hash = await live.submitBatch(
      rpc,
      dir,
      payer.address,
      signer,
      approved,
    );
    expect(sent.length).toBe(1);
    const confirmed = decodeDevnet0Transaction(sent[0]);
    expect(confirmed.nonce).toBe(2n);
    expect(hashDevnet0Transaction(confirmed).txHash).toBe(hash);
    await expect(
      live.submitBatch(rpc, dir, payer.address, signer, approved),
    ).rejects.toThrow();
    expect(sent.length).toBe(1);
    expect(signatures).toBe(1);
    await testClient.setCode({
      address: account.validatorHelper,
      bytecode: "0x00",
    });
    await expect(
      setup.ensureDeployment(rpc, dir, payer, publicKey),
    ).rejects.toThrow(/runtime/);
    expect(await local.getTransactionCount({ address: payer.address })).toBe(4);
  } finally {
    node.kill();
    rmSync(dir, { recursive: true, force: true });
  }
}, 45000);
