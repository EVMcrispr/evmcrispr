import { expect, test } from "bun:test";
import {
  createPublicClient,
  createWalletClient,
  http,
  padHex,
  toHex,
} from "viem";
import { startNode } from "../src/node";
import {
  deploySmartAccountFactory,
  fixtureOwner,
} from "../src/onchain/smart-account";

const implementationSlot =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

for (const kind of ["kernel", "nexus"] as const) {
  test.skipIf(!Bun.which("anvil"))(
    `${kind} proxies share an implementation and honor signatures on the second account`,
    async () => {
      const node = await startNode();
      try {
        const transport = http(node.url);
        const client = createPublicClient({ transport, pollingInterval: 10 });
        const wallet = createWalletClient({
          transport,
          account: fixtureOwner,
        });
        const factory = await deploySmartAccountFactory(client, wallet, kind);
        const first = await factory.create(toHex(1n, { size: 32 }), false);
        const second = await factory.create(toHex(2n, { size: 32 }), false);
        expect(first.address).not.toBe(second.address);
        for (const account of [first, second]) {
          expect(account.entryPoint).toBe(factory.entryPoint);
          expect(account.validator).toBe(factory.validator);
          expect(await account.owner()).toBe(fixtureOwner.address);
          expect(
            await client.getStorageAt({
              address: account.address,
              slot: implementationSlot,
            }),
          ).toBe(padHex(factory.implementation));
        }

        const calls = [{ to: first.address, value: 7n }];
        for (const valid of [false, true]) {
          const { transactionHash } = await second.submitUserOperation(
            calls,
            valid,
          );
          const receipt = await client.waitForTransactionReceipt({
            hash: transactionHash,
          });
          expect(receipt.status).toBe(valid ? "success" : "reverted");
          expect(await client.getBalance({ address: first.address })).toBe(
            10n ** 18n + (valid ? 7n : 0n),
          );
        }
      } finally {
        node.kill();
      }
    },
  );
}
