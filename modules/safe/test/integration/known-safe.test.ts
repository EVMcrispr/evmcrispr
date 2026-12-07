import "../setup";
import { beforeAll, describe, expect, it } from "bun:test";
import type { TransactionAction } from "@evmcrispr/sdk";
import { getPublicClient, getWalletClients } from "@evmcrispr/test-utils";
import { type Address, encodeFunctionData, parseAbi, zeroAddress } from "viem";
import { gnosis } from "viem/chains";
import knownSafeSet from "../../../contracts/src/known/sets/safe.json";
import {
  CREATE2_DEPLOYMENT,
  CANONICAL_DEPLOYMENT as D,
  isKnownSafe,
  safeDeployment,
} from "../../src/addresses";
import { SAFE_SELF_ABI } from "../../src/utils/assess";
import { buildSafeTx } from "../../src/utils/safeTx";
import {
  reviewSafeSignable,
  signableHashes,
  transactionSignable,
} from "../../src/utils/signables";

const FACTORY_ABI = parseAbi([
  "function createProxyWithNonce(address,bytes,uint256) returns (address)",
]);
const SETUP_ABI = parseAbi([
  "function setup(address[],uint256,address,bytes,address,address,uint256,address)",
]);
const APPROVE_ABI = parseAbi(["function approveHash(bytes32 hashToApprove)"]);
/** A contract with code on gnosis that is not a Safe: WXDAI. */
const NOT_A_SAFE = "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d";
const NEW_OWNER = "0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC";

/** Each release's official factory and singleton on gnosis. */
const RELEASES: [string, Address, Address][] = [
  [
    "1.3.0",
    "0xa6B71E26C5e0845f74c812102Ca7114b6a896AB2",
    "0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552",
  ],
  [
    "1.3.0 eip155",
    "0xC22834581EbC8527d974F8a1c97E1bEA4EF910BC",
    "0x69f4D1788e39c87893C980c06EdF4b7f686e2938",
  ],
  [
    "1.4.1",
    "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67",
    "0x41675C099F32341bf84BFc5382aF534df5C7461a",
  ],
  ["1.5.0", D.proxyFactory, D.singleton],
  [
    "1.5.0 CREATE2",
    CREATE2_DEPLOYMENT.proxyFactory,
    CREATE2_DEPLOYMENT.singleton,
  ],
];
const ARACHNID = "0x4e59b44847b379578588920cA78FbF26c0B4956C";

const client = getPublicClient();
const [wallet] = getWalletClients();
let saltNonce = BigInt(Date.now());

/** A new Safe of `owner`, made by `factory` on `singleton`. */
async function newSafe(
  factory: Address,
  singleton: Address,
  owner: Address,
): Promise<Address> {
  const initializer = encodeFunctionData({
    abi: SETUP_ABI,
    args: [
      [owner],
      1n,
      zeroAddress,
      "0x",
      zeroAddress,
      zeroAddress,
      0n,
      zeroAddress,
    ],
  });
  const { request, result } = await client.simulateContract({
    account: wallet.account!,
    address: factory,
    abi: FACTORY_ABI,
    functionName: "createProxyWithNonce",
    args: [singleton, initializer, saltNonce++],
  });
  const hash = await wallet.writeContract({ ...request, chain: gnosis });
  expect((await client.waitForTransactionReceipt({ hash })).status).toBe(
    "success",
  );
  return result;
}

/** `approver` approves, on `on`, a transaction of `on` adding an owner. */
const approvalOf = (approver: Address, on: Address) => {
  const addOwner: TransactionAction = {
    to: on,
    data: encodeFunctionData({
      abi: SAFE_SELF_ABI,
      functionName: "addOwnerWithThreshold",
      args: [NEW_OWNER, 1n],
    }),
  };
  const inner = transactionSignable(
    gnosis.id,
    on,
    buildSafeTx([addOwner], 0n, D),
  );
  const approveHash: TransactionAction = {
    to: on,
    data: encodeFunctionData({
      abi: APPROVE_ABI,
      args: [signableHashes(inner).finalHash],
    }),
  };
  return {
    ...transactionSignable(
      gnosis.id,
      approver,
      buildSafeTx([approveHash], 0n, D),
    ),
    approves: [inner],
  };
};

/** Safe v1.5.0's CREATE2 deployment, put on the fork as `contracts:install
 *  safe` puts it: each creation replayed through the Arachnid deployer. */
async function installCreate2Deployment() {
  for (const contract of knownSafeSet.contracts as {
    address: Address;
    salt: `0x${string}`;
    initCode: `0x${string}`;
  }[]) {
    const code = await client.getCode({ address: contract.address });
    if (code && code !== "0x") continue;
    const hash = await wallet.sendTransaction({
      chain: gnosis,
      account: wallet.account!,
      to: ARACHNID,
      data: `${contract.salt}${contract.initCode.slice(2)}`,
      gas: 15_000_000n,
    });
    expect((await client.waitForTransactionReceipt({ hash })).status).toBe(
      "success",
    );
  }
}

describe("Safe > known Safes on a chain", () => {
  beforeAll(installCreate2Deployment, 120_000);

  for (const [release, factory, singleton] of RELEASES)
    it(`reviews an approveHash on a Safe ${release} by what it approves`, async () => {
      const approver = await newSafe(
        D.proxyFactory,
        D.singleton,
        wallet.account!.address,
      );
      const owned = await newSafe(factory, singleton, approver);
      expect(await isKnownSafe(client, owned)).toBe(true);

      const report = await reviewSafeSignable(
        approvalOf(approver, owned),
        client,
      );
      expect(report.decodedCalls[0].decoded.approved).toBeDefined();
      const messages = report.findings.map((f) => f.message).join("\n");
      expect(messages).not.toContain("not a known Safe");
      // The approved transaction's finding, as the approval's own.
      expect(report.findings.map((f) => f.check)).toContain("new-owners");
    }, 60_000);

  it("uses the deployment of the singleton a Safe points to", async () => {
    // The chain holds both deployments; each Safe is read as its own.
    for (const deployment of [D, CREATE2_DEPLOYMENT]) {
      const safe = await newSafe(
        deployment.proxyFactory,
        deployment.singleton,
        wallet.account!.address,
      );
      expect(await safeDeployment(client, safe)).toBe(deployment);
    }
    // Without a Safe, the canonical one, which the chain holds.
    expect(await safeDeployment(client)).toBe(D);
  }, 60_000);

  it("blocks an approveHash on a contract that is not a Safe", async () => {
    const approver = await newSafe(
      D.proxyFactory,
      D.singleton,
      wallet.account!.address,
    );
    expect(await isKnownSafe(client, NOT_A_SAFE)).toBe(false);
    const report = await reviewSafeSignable(
      approvalOf(approver, NOT_A_SAFE),
      client,
    );
    expect(report.decodedCalls[0].decoded.status).toBe("unverified");
    const blocking = report.findings.filter((f) => f.severity === "block");
    expect(blocking.map((f) => f.message).join("\n")).toContain(
      `on ${NOT_A_SAFE}, which is not a known Safe`,
    );
  }, 60_000);
});
