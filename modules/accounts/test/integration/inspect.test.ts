import { afterAll, beforeAll, expect, it } from "bun:test";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import { createPublicClient, createWalletClient, getAddress, http } from "viem";
import {
  deploySmartAccount,
  fixtureOwner,
} from "../../../../packages/test-utils/src/onchain/smart-account";
import { inspect } from "../inspect";

let node: LocalNode;
beforeAll(async () => {
  node = await startNode(["--chain-id", "1"]);
});
afterAll(() => node?.kill());

for (const [kind, id] of [
  ["kernel", "kernel.advanced.v0.3.1"],
  ["nexus", "biconomy.nexus.1.2.0"],
] as const) {
  it(`inspects deployed ${kind} without a connected wallet`, async () => {
    const transport = http(node.url, { retryCount: 0 });
    const account = await deploySmartAccount(
      createPublicClient({ transport, pollingInterval: 100 }),
      createWalletClient({ account: fixtureOwner, transport }),
      kind,
      false,
    );
    const report = await inspect(account.address, transport);
    expect(report).toMatchObject({
      migration: {
        classification: "erc4337-only",
        evidence: {
          version: 1,
          scope: "build",
          localRehearsal: "modeled",
          clientReplay: "unverified",
        },
        framesAvailable: false,
        profile:
          kind === "kernel" ? "kernel-0.3.1-fixture" : "nexus-1.2.0-fixture",
        account: {
          verified: true,
          validator: getAddress(account.validator),
          owners: [fixtureOwner.address],
          threshold: "1",
          classical: "present",
        },
        protocol: { kind: "contract" },
        balanceWei: expect.stringMatching(/^\d+$/),
      },
      verified: true,
      verificationError: null,
      authority: kind === "kernel" ? "kernel-ecdsa" : "nexus-k1",
      validator: getAddress(account.validator),
      signers: [fixtureOwner.address],
      threshold: 1,
      entryPointVersion: "0.7",
    });
    expect(report.accountId).toBe(id);
    expect(report.family.toLowerCase()).toBe(kind);
    expect(report.entryPoint.toLowerCase()).toBe(
      account.entryPoint.toLowerCase(),
    );
    expect(report.entryPointDeployed).toBe(true);
    expect(report.modes).toEqual({ single: true, batch: true });
    expect(report.executor.installed).toBe(false);
    expect(report.implementation).toMatch(/^0x[a-fA-F0-9]{40}$/);
  });
}

it("reports an address without deployed code", async () => {
  expect((await inspect(fixtureOwner.address, http(node.url))).deployed).toBe(
    false,
  );
});
