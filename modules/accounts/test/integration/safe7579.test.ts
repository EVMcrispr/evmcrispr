import { afterAll, beforeAll, expect, it } from "bun:test";
import { checkSmartAccountReceipt } from "@evmcrispr/sdk/onchain/compiler";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import {
  createPublicClient,
  createWalletClient,
  getAddress,
  getContractAddress,
  http,
  type PublicClient,
  parseAbi,
  parseEventLogs,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import { entryPoint07Abi, entryPoint07Address } from "viem/account-abstraction";
import {
  installMockTarget,
  MOCK_TARGET_ADDRESS,
} from "../../../../packages/test-utils/src/onchain/install";
import { deploySafe7579 } from "../../../../packages/test-utils/src/onchain/safe7579";
import { fixtureOwner } from "../../../../packages/test-utils/src/onchain/smart-account";
import { inspect } from "../inspect";

let node: LocalNode;
let client: PublicClient;
let safe: Awaited<ReturnType<typeof deploySafe7579>>;
const first = {
  to: "0x1111111111111111111111111111111111111111",
  value: 17n,
} as const;
const second = {
  to: "0x2222222222222222222222222222222222222222",
  value: 23n,
} as const;
const revert = {
  to: MOCK_TARGET_ADDRESS,
  data: toFunctionSelector("revertingFunction()"),
};
const balance = () => client.getBalance({ address: first.to });
async function deploy(options?: Parameters<typeof deploySafe7579>[2]) {
  return deploySafe7579(
    client,
    createWalletClient({ account: fixtureOwner, transport: http(node.url) }),
    options,
  );
}
beforeAll(async () => {
  node = await startNode(["--chain-id", "1"]);
  client = createPublicClient({
    transport: http(node.url, { retryCount: 0 }),
    pollingInterval: 50,
  });
  await installMockTarget(client);
  safe = await deploy();
}, 30_000);
afterAll(() => node?.kill());

it("inspects both adapter roles on an initialized two-of-three Safe", async () => {
  const report = await inspect(safe.address, http(node.url));
  expect(report).toMatchObject({
    verified: true,
    verificationError: null,
    authority: "safe-owners",
    validator: null,
    threshold: 2,
    signers: safe.owners.map((o) => o.address),
    family: "Safe7579",
    entryPoint: entryPoint07Address,
    entryPointDeployed: true,
    modes: { single: true, batch: true },
    executor: { installed: false },
    safe: {
      singleton: getAddress(safe.singleton),
      owners: safe.owners.map((owner) => owner.address),
      threshold: "2",
      fallbackHandler: getAddress(safe.adapter),
      adapterEnabled: true,
      adapterInitialized: true,
      guard: zeroAddress,
      moduleGuard: zeroAddress,
    },
    warnings: [],
  });
  const creator = getContractAddress({ from: entryPoint07Address, nonce: 1n });
  expect(await client.getCode({ address: creator })).toBeDefined();
  expect(await client.getCode({ address: entryPoint07Address })).toContain(
    creator.slice(2).toLowerCase(),
  );
});

for (const authority of ["owners", "validator"] as const) {
  it(`executes and rolls back atomic batches independently in one ${authority} bundle`, async () => {
    const before = await balance();
    const beforeSecond = await client.getBalance({ address: second.to });
    const signed = await safe.sign(
      [
        [first, second],
        [first, revert],
      ],
      authority,
    );
    const receipt = await safe.handleOps(signed);
    expect(receipt.status).toBe("success");
    const events = parseEventLogs({
      abi: entryPoint07Abi,
      eventName: "UserOperationEvent",
      logs: receipt.logs,
    });
    expect(events.map((e) => e.args.success)).toEqual([true, false]);
    expect(events.map((e) => e.args.userOpHash)).toEqual(
      signed.map((s) => s.userOpHash),
    );
    expect(events[0].args.nonce >> 96n).toBe(
      authority === "owners" ? 0n : BigInt(safe.validator),
    );
    expect(events[1].args.nonce).toBe(events[0].args.nonce + 1n);
    const check = (index: number) =>
      checkSmartAccountReceipt(
        { account: safe.address },
        safe.entryPoint,
        receipt,
        signed[index].userOpHash,
      );
    expect(() => check(0)).not.toThrow();
    expect(() => check(1)).toThrow(/UserOperation reverted/);
    expect(await balance()).toBe(before + 17n);
    expect(await client.getBalance({ address: second.to })).toBe(
      beforeSecond + 23n,
    );
    expect((await safe.handleOps(signed)).status).toBe("reverted");
    expect(await balance()).toBe(before + 17n);
  });
  it(`rejects ${authority === "owners" ? "one owner signature" : "a wrong validator signer"}`, async () => {
    const before = await balance();
    const signed = await safe.sign([[first, second]], authority, false);
    expect((await safe.handleOps(signed)).status).toBe("reverted");
    expect(await balance()).toBe(before);
  });
}

it("rejects a requested, uninstalled validator without using Safe owners", async () => {
  const account = await deploy({ validator: false });
  await expect(account.sign([[first]], "validator")).rejects.toThrow(
    /validator.*not installed/i,
  );
});

for (const missing of [
  "module",
  "handler",
  "initialization",
  "plain",
] as const) {
  it(`reports incomplete adapter setup (${missing}) and preserves native signed execution`, async () => {
    const account = await deploy({ missing });
    const report = await inspect(account.address, http(node.url));
    expect(report.verified).toBe(false);
    expect(report.verificationError).toBeTruthy();
    if (missing === "module") {
      expect(report.safe.adapterEnabled).toBe(false);
      expect(report.safe.adapterInitialized).toBe(true);
      expect(report.warnings.join(" ")).toContain("not enabled");
    } else if (missing === "initialization") {
      expect(report.safe.adapterEnabled).toBe(true);
      expect(report.safe.adapterInitialized).toBe(false);
    } else {
      expect(report.family).toBeNull();
      expect(report.safe.fallbackHandler).toBe(zeroAddress);
      expect(
        await client.readContract({
          address: account.address,
          abi: parseAbi([
            "function isModuleEnabled(address) view returns (bool)",
          ]),
          functionName: "isModuleEnabled",
          args: [account.adapter],
        }),
      ).toBe(missing === "handler");
    }
    const before = await balance();
    if (missing === "handler" || missing === "module") {
      const signed = await account.sign([[first]], "owners");
      expect((await account.handleOps(signed)).status).toBe("reverted");
      expect(await balance()).toBe(before);
    }
    await account.native(first);
    expect(await balance()).toBe(before + 17n);
  });
}

it("reports an explicitly requested Safe validator through EVML without falling back to owners", async () => {
  const report = await inspect(safe.address, http(node.url), safe.validator);
  expect(report).toMatchObject({
    verified: true,
    authority: "safe-k1",
    validator: getAddress(safe.validator),
    signers: [safe.validatorSigner.address],
    threshold: 1,
  });
  const absent = await inspect(
    safe.address,
    http(node.url),
    fixtureOwner.address,
  );
  expect(absent).toMatchObject({
    verified: false,
    verificationError: expect.stringMatching(/validator is not installed/),
    authority: null,
    signers: null,
    threshold: null,
  });
});
