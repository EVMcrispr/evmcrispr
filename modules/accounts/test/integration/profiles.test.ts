import { afterAll, beforeAll, expect, it } from "bun:test";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import {
  type Address,
  createPublicClient,
  createTestClient,
  createWalletClient,
  getAddress,
  getContractAddress,
  type Hex,
  http,
  type PublicClient,
  zeroAddress,
} from "viem";
import {
  deployEntryPoint07,
  deploySafe7579,
} from "../../../../packages/test-utils/src/onchain/safe7579";
import {
  deploySmartAccount,
  fixtureOwner,
} from "../../../../packages/test-utils/src/onchain/smart-account";
import { inspectAccount, verifyAccount } from "../../src/inspect";

let node: LocalNode;
let client: PublicClient;
const wallet = () =>
  createWalletClient({ transport: http(node.url), account: fixtureOwner });
const chainId = 31337;
beforeAll(async () => {
  node = await startNode(["--chain-id", String(chainId)]);
  client = createPublicClient({
    transport: http(node.url),
    pollingInterval: 50,
  });
});
afterAll(() => node?.kill());

// Suffix changes leave view results intact. Mutating a specific immutable
// separately catches a verifier that blindly skips constructor-patched bytes.
async function rejectTamper(
  account: Address,
  address: Address,
  reason: RegExp,
  offset?: number,
  validator?: Address,
) {
  const local = createTestClient({ mode: "anvil", transport: http(node.url) });
  const original = (await client.getCode({ address }))!;
  const i = 2 + (offset ?? 0) * 2;
  const code: Hex =
    offset === undefined
      ? `${original}00`
      : `0x${original.slice(2, i)}${original[i] === "f" ? "0" : "f"}${original.slice(i + 1)}`;
  try {
    await local.setCode({ address, bytecode: code });
    await expect(
      verifyAccount(client, chainId, account, validator),
    ).rejects.toThrow(reason);
    if (!validator) {
      const report = await inspectAccount(client, chainId, account);
      expect(report.family).toBeTruthy();
      expect(report.verified).toBe(false);
      expect(report.verificationError).toMatch(reason);
    }
  } finally {
    await local.setCode({ address, bytecode: original });
  }
}

for (const kind of ["kernel", "nexus"] as const) {
  it(`verifies ${kind} with the canonical EntryPoint`, async () => {
    const entryPoint = await deployEntryPoint07(client, wallet());
    const { address, validator } = await deploySmartAccount(
      client,
      wallet(),
      kind,
      false,
      entryPoint,
    );
    const profile = await verifyAccount(client, chainId, address, validator);
    expect(profile.entryPoint).toBe(entryPoint);
    expect(profile.signers).toEqual([fixtureOwner.address]);
  });
  it(`rejects counterfeit ${kind} components even when views still answer`, async () => {
    const { address, validator, entryPoint } = await deploySmartAccount(
      client,
      wallet(),
      kind,
      false,
    );
    const profile = await verifyAccount(client, chainId, address);
    expect(profile.validator).toBe(getAddress(validator));
    await expect(
      verifyAccount(client, chainId, address, fixtureOwner.address),
    ).rejects.toThrow(/validator/);
    await rejectTamper(address, address, /proxy/);
    await rejectTamper(address, profile.implementation, /implementation/);
    await rejectTamper(address, validator, /validator/);
    await rejectTamper(address, entryPoint, /EntryPoint immutable/, 2634);
    await rejectTamper(
      address,
      getContractAddress({ from: entryPoint, nonce: 1n }),
      /SenderCreator/,
    );
    for (const offset of kind === "kernel"
      ? [944, 17526, 17571, 17594]
      : [972, 9660, 21230, 21275, 21298])
      await rejectTamper(
        address,
        profile.implementation,
        /implementation immutable/,
        offset,
      );
  });
}

it("checks both Safe authorities independently and rejects substitute modules", async () => {
  const {
    address,
    validator,
    validatorSigner,
    singleton,
    adapter,
    entryPoint,
  } = await deploySafe7579(client, wallet());
  const profile = await verifyAccount(client, chainId, address, validator);
  expect(profile).toMatchObject({
    authority: "safe-k1",
    threshold: 1,
    validator: getAddress(validator),
    signers: [validatorSigner.address],
    adapter: getAddress(adapter),
  });
  for (const missing of [zeroAddress, fixtureOwner.address])
    await expect(
      verifyAccount(client, chainId, address, missing),
    ).rejects.toThrow(/validator is not installed/);
  await rejectTamper(address, singleton, /singleton/);
  await rejectTamper(address, adapter, /adapter/);
  await rejectTamper(address, adapter, /adapter immutable/, 5547);
  await rejectTamper(
    address,
    getContractAddress({ from: adapter, nonce: 1n }),
    /DCUtil/,
  );
  await rejectTamper(address, entryPoint, /EntryPoint/);
  await rejectTamper(address, validator, /validator/, undefined, validator);
  expect((await verifyAccount(client, chainId, address)).authority).toBe(
    "safe-owners",
  );
});
