import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { checkSmartAccountReceipt } from "@evmcrispr/sdk/onchain/compiler";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import {
  createPublicClient,
  createWalletClient,
  type Hex,
  http,
  type PublicClient,
  parseEventLogs,
  type TransactionReceipt,
  toFunctionSelector,
} from "viem";
import { entryPoint07Abi } from "viem/account-abstraction";
import {
  installMockTarget,
  MOCK_TARGET_ADDRESS,
} from "../../../../packages/test-utils/src/onchain/install";
import {
  deploySmartAccount,
  fixtureOwner,
} from "../../../../packages/test-utils/src/onchain/smart-account";

for (const kind of ["kernel", "nexus"] as const) {
  describe(`${kind} signed operations without a composability executor`, () => {
    let node: LocalNode;
    let client: PublicClient;
    let account: Awaited<ReturnType<typeof deploySmartAccount>>;
    const first = {
      to: "0x1111111111111111111111111111111111111111",
      value: 17n,
    } as const;
    const second = {
      to: "0x2222222222222222222222222222222222222222",
      value: 23n,
    } as const;
    beforeAll(async () => {
      node = await startNode([]);
      const transport = http(node.url, { retryCount: 0 });
      client = createPublicClient({ transport, pollingInterval: 100 });
      const wallet = createWalletClient({ account: fixtureOwner, transport });
      await installMockTarget(client);
      account = await deploySmartAccount(client, wallet, kind, false);
    }, 20_000);
    afterAll(() => node?.kill());

    function check(receipt: TransactionReceipt, userOpHash: Hex) {
      checkSmartAccountReceipt(
        { account: account.address },
        account.entryPoint,
        receipt,
        userOpHash,
      );
    }

    async function expectOperation(
      {
        transactionHash,
        userOpHash,
      }: Awaited<ReturnType<typeof account.submitUserOperation>>,
      success: boolean,
    ) {
      expect(transactionHash).toBeDefined();
      const receipt = await client.waitForTransactionReceipt({
        hash: transactionHash,
      });
      expect(receipt.status).toBe("success");
      const events = parseEventLogs({
        abi: entryPoint07Abi,
        eventName: "UserOperationEvent",
        logs: receipt.logs.filter(
          (log) =>
            log.address.toLowerCase() === account.entryPoint.toLowerCase(),
        ),
      });
      expect(events).toHaveLength(1);
      expect(events[0].args.userOpHash).toBe(userOpHash);
      expect(events[0].args.sender.toLowerCase()).toBe(
        account.address.toLowerCase(),
      );
      expect(events[0].args.success).toBe(success);
      if (success) expect(() => check(receipt, userOpHash)).not.toThrow();
      else
        expect(() => check(receipt, userOpHash)).toThrow(
          /UserOperation reverted/,
        );
    }

    it("transfers both amounts in one signed operation", async () => {
      const op = await account.submitUserOperation([first, second]);
      await expectOperation(op, true);
      expect(await client.getBalance({ address: first.to })).toBe(17n);
      expect(await client.getBalance({ address: second.to })).toBe(23n);
    });

    it("reports a failed operation and rolls back the first transfer when the second call reverts", async () => {
      const before = await client.getBalance({ address: first.to });
      const op = await account.submitUserOperation([
        first,
        {
          to: MOCK_TARGET_ADDRESS,
          data: toFunctionSelector("revertingFunction()"),
        },
      ]);
      await expectOperation(op, false);
      expect(await client.getBalance({ address: first.to })).toBe(before);
    });

    it("checks each signed operation independently in a mixed same-sender bundle", async () => {
      const before = await client.getBalance({ address: first.to });
      const { transactionHash, userOpHashes } =
        await account.submitUserOperations([
          [first],
          [
            first,
            {
              to: MOCK_TARGET_ADDRESS,
              data: toFunctionSelector("revertingFunction()"),
            },
          ],
        ]);
      const receipt = await client.waitForTransactionReceipt({
        hash: transactionHash,
      });
      expect(receipt.status).toBe("success");
      const events = parseEventLogs({
        abi: entryPoint07Abi,
        eventName: "UserOperationEvent",
        logs: receipt.logs,
      });
      expect(events).toHaveLength(2);
      expect(events[1].args.nonce).toBe(events[0].args.nonce + 1n);
      expect(events.map(({ args }) => args.userOpHash)).toEqual(userOpHashes);
      expect(events.map(({ args }) => args.success)).toEqual([true, false]);
      expect(() => check(receipt, userOpHashes[0])).not.toThrow();
      expect(() => check(receipt, userOpHashes[1])).toThrow(
        /UserOperation reverted/,
      );
      expect(await client.getBalance({ address: first.to })).toBe(
        before + first.value,
      );
    });

    it("rejects a signature over the wrong hash before executing either transfer", async () => {
      const before = await client.getBalance({ address: first.to });
      const { transactionHash, userOpHash } = await account.submitUserOperation(
        [first, second],
        false,
      );
      expect(transactionHash).toBeDefined();
      const receipt = await client.waitForTransactionReceipt({
        hash: transactionHash,
      });
      expect(receipt.status).toBe("reverted");
      expect(() => check(receipt, userOpHash)).toThrow(
        /missing.*UserOperationEvent/i,
      );
      expect(await client.getBalance({ address: first.to })).toBe(before);
    });
  });
}
