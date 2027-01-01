import { afterAll, beforeAll, expect, it } from "bun:test";
import Contracts from "@evmcrispr/module-contracts";
import Proxies from "@evmcrispr/module-proxies";
import { BindingsSpace, isTransactionAction } from "@evmcrispr/sdk";
import { waitForSubmittedTransaction } from "@evmcrispr/sdk/host";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import {
  createPublicClient,
  createTestClient,
  custom,
  getContractAddress,
  type Hash,
  http,
  walletActions,
} from "viem";
import { createEvml, Interpreter } from "../../src";

let node: LocalNode;
beforeAll(async () => {
  node = await startNode(["--chain-id", "31337", "--no-mining"]);
});
afterAll(async () => {
  node.kill();
  await node.exited;
});

for (const [module, deploy] of [
  ["contracts", "deploy 0x60006000f3 => [$child]"],
  ["proxies", "clone 0x0000000000000000000000000000000000001234 => [$child]"],
]) {
  it(`stops after ${module} creates at a different nonce on Anvil`, async () => {
    const transport = http(node.url);
    const wallet = createTestClient({ mode: "anvil", transport }).extend(
      walletActions,
    );
    const client = createPublicClient({ transport });
    const [account, to] = await wallet.getAddresses();
    const runtime = new Interpreter(
      createEvml().use(Contracts, Proxies).registry,
      {
        chainId: 31337,
        account,
        transports: { 31337: transport },
      },
    );
    const nonce = await client.getTransactionCount({ address: account });
    const actual = getContractAddress({
      from: account,
      nonce: BigInt(nonce + 1),
    });
    let requests = 0;
    const run = runtime.interpret(
      `load ${module}\n${module}:${deploy}\nexec $child "init()"`,
      async (action) => {
        requests++;
        if (!isTransactionAction(action) || action.to)
          throw new Error("unexpected follow-up");
        // Another wallet activity consumes the nonce seen during composition.
        await wallet.sendTransaction({ account, chain: null, to, gas: 21000n });
        await wallet.mine({ blocks: 1 });
        const hash = await wallet.sendTransaction({
          account,
          chain: null,
          data: action.data,
          gas: 200000n,
        });
        await wallet.mine({ blocks: 1 });
        const receipt = await client.getTransactionReceipt({ hash });
        expect(receipt.status).toBe("success");
        expect(receipt.contractAddress?.toLowerCase()).toBe(
          actual.toLowerCase(),
        );
        return receipt;
      },
    );
    await expect(run).rejects.toThrow(/deployed at .*expected/i);
    expect(requests).toBe(1);
  });
}

it("uses the consumed account nonce after a mined CREATE revert on Anvil", async () => {
  const transport = http(node.url);
  const wallet = createTestClient({ mode: "anvil", transport }).extend(
    walletActions,
  );
  const client = createPublicClient({ transport });
  const [account] = await wallet.getAddresses();
  const runtime = new Interpreter(createEvml().use(Contracts).registry, {
    chainId: 31337,
    account,
    transports: { 31337: transport },
  });
  const nonce = await client.getTransactionCount({ address: account });
  const results: string[] = [];
  await runtime.interpret(
    `load contracts
contracts:deploy 0x60006000fd => [$bad] -?!> $failed
contracts:deploy 0x60006000f3 => [$good]`,
    async (action) => {
      if (!isTransactionAction(action) || action.to)
        throw new Error("unexpected action");
      expect(action.expectedContractAddress).toBe(
        getContractAddress({
          from: account,
          nonce: BigInt(nonce + results.length),
        }),
      );
      const hash = await wallet.sendTransaction({
        account,
        chain: null,
        data: action.data,
        gas: 200000n,
      });
      await wallet.mine({ blocks: 1 });
      const receipt = await client.getTransactionReceipt({ hash });
      results.push(receipt.status);
      return receipt;
    },
  );
  expect(results).toEqual(["reverted", "success"]);
  expect(runtime.getBinding("$failed", BindingsSpace.USER)).toBe(true);
});

for (const reason of ["cancelled", "replaced", "repriced"] as const) {
  it(`follows a pending transaction that gets ${reason} on Anvil`, async () => {
    const wallet = createTestClient({
      mode: "anvil",
      transport: http(node.url),
    }).extend(walletActions);
    const [account, to] = await wallet.getAddresses();
    const tx = {
      account,
      chain: null,
      to,
      gas: 21000n,
      value: 1n,
      gasPrice: 2000000000n,
    };
    const hash = await wallet.sendTransaction(tx);
    let replacement: Hash | undefined;
    // Replace only after viem has seen the pending transaction. Mining
    // earlier could drop the original before viem learns its nonce.
    const client = createPublicClient({
      pollingInterval: 30,
      transport: custom({
        async request(args: { method: string; params?: unknown[] }) {
          const result = await wallet.request(
            args as Parameters<typeof wallet.request>[0],
          );
          if (!replacement && args.method === "eth_getTransactionByHash") {
            replacement = await wallet.sendTransaction({
              ...tx,
              nonce: Number((result as { nonce: string }).nonce),
              gasPrice: tx.gasPrice * 2n,
              to: reason === "cancelled" ? account : to,
              value:
                reason === "cancelled"
                  ? 0n
                  : reason === "replaced"
                    ? 2n
                    : tx.value,
            });
            await wallet.mine({ blocks: 1 });
          }
          return result;
        },
      }),
    });
    const waiting = waitForSubmittedTransaction(client, hash);
    if (reason === "repriced") {
      const receipt = await waiting;
      expect(receipt.transactionHash).toBe(replacement);
    } else await expect(waiting).rejects.toThrow(reason);
    expect(replacement).toBeDefined();
  });
}
