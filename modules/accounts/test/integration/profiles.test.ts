import { afterAll, beforeAll, expect, it } from "bun:test";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import {
  type Address,
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  getAddress,
  getContractAddress,
  type Hex,
  http,
  type PublicClient,
  parseAbi,
  parseEventLogs,
  toFunctionSelector,
  toHex,
  zeroAddress,
} from "viem";
import { entryPoint07Abi } from "viem/account-abstraction";
import { installSelectorMock } from "../../../../packages/test-utils/src/onchain/mock";
import {
  deployEntryPoint07,
  deploySafe7579,
} from "../../../../packages/test-utils/src/onchain/safe7579";
import {
  deploySmartAccount,
  fixtureOperation,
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
    const report = await inspectAccount(client, chainId, account, validator);
    expect(report.migration).toMatchObject({
      classification: "unverified",
      profile: null,
      framesAvailable: false,
      evidence: { localRehearsal: "unknown" },
    });
    expect(report.migration.blockers).toContain(report.verificationError!);
    expect(report.family).toBeTruthy();
    expect(report.verified).toBe(false);
    expect(report.verificationError).toMatch(reason);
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
    const { migration } = await inspectAccount(
      client,
      chainId,
      address,
      validator,
    );
    expect(migration).toMatchObject({
      classification: "erc4337-only",
      profile:
        kind === "kernel" ? "kernel-0.3.1-fixture" : "nexus-1.2.0-fixture",
      evidence: {
        version: 1,
        localRehearsal: "modeled",
        method:
          kind === "kernel" ? "kernel-fallback" : "nexus-fallback-executor",
        clientReplay: "unverified",
      },
      framesAvailable: false,
      automaticRetry: false,
      relay: "unknown",
      nextStep: expect.stringMatching(/replay/i),
    });
    expect(migration.blockers.join(" ")).toMatch(/independent client replay/i);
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
  const { migration } = await inspectAccount(
    client,
    chainId,
    address,
    validator,
  );
  expect(migration?.account).toMatchObject({
    family: "Safe7579",
    verified: true,
    signers: [validatorSigner.address],
    validator: getAddress(validator),
    hooks: { execution: zeroAddress, validation: zeroAddress },
    modules: { adapterEnabled: true },
  });
  for (const [report, authority] of [
    [migration, "safe-k1"],
    [(await inspectAccount(client, chainId, address)).migration, "safe-owners"],
  ] as const) {
    expect(report).toMatchObject({
      profile: "safe-1.5.0-safe7579-1.0.0",
      classification: "erc4337-only",
      framesAvailable: false,
      account: { authority },
      evidence: {
        localRehearsal: "modeled",
        method: "safe-singleton",
        clientReplay: "unverified",
      },
    });
  }
  expect(migration.account.owners).not.toEqual(migration.account.signers);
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

const restriction = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const recipient = "0x2222222222222222222222222222222222222222";
const controlAbi = parseAbi([
  "function changeRootValidator(bytes21,address,bytes,bytes)",
  "function invalidateNonce(uint32)",
  "function setGuard(address)",
  "function setModuleGuard(address)",
  "function installModule(uint256,address,bytes)",
  "function onUninstall(bytes)",
]);
const yes = toHex(1n, { size: 32 });
// A local module accepts installation and interface checks only. Every
// execution and validation hook callback explicitly reverts.
async function installRestriction() {
  await installSelectorMock(client, restriction, [
    {
      selector: toFunctionSelector("isInitialized(address)"),
      data: toHex(0n, { size: 32 }),
    },
    { selector: toFunctionSelector("isModuleType(uint256)"), data: yes },
    { selector: toFunctionSelector("supportsInterface(bytes4)"), data: yes },
    { selector: toFunctionSelector("onInstall(bytes)"), data: "0x" },
  ]);
}

it("refuses a Kernel permission root and observes Kernel's own UserOperation denial", async () => {
  const entryPoint = await deployEntryPoint07(client, wallet());
  const kernel = await deploySmartAccount(
    client,
    wallet(),
    "kernel",
    false,
    entryPoint,
  );
  await installRestriction();
  // Kernel 0.3.1 permission id 0x11223344. Its 0x0001 SKIP_USEROP
  // flag rejects before consulting the signer. Select it as root using
  // the old ECDSA owner's native transaction, then try the old key.
  const permission = encodePacked(
    ["bytes1", "bytes4", "uint128"],
    ["0x02", "0x11223344", 0n],
  );
  const data = encodeAbiParameters(
    [{ type: "bytes[]" }],
    [[encodePacked(["bytes2", "address"], ["0x0001", restriction])]],
  );
  const from = { account: fixtureOwner, chain: null, gas: 15_000_000n };
  const hash = await wallet().writeContract({
    ...from,
    address: kernel.address,
    abi: controlAbi,
    functionName: "changeRootValidator",
    args: [permission, zeroAddress, data, "0x"],
  });
  expect((await client.waitForTransactionReceipt({ hash })).status).toBe(
    "success",
  );
  await expect(verifyAccount(client, chainId, kernel.address)).rejects.toThrow(
    /root validation type/,
  );
  const { migration } = await inspectAccount(client, chainId, kernel.address);
  expect(migration?.account).toMatchObject({
    verified: false,
    rootValidator: permission,
    permissions: "unknown",
  });
  const op = fixtureOperation(
    kernel.address,
    [{ to: recipient, value: 17n }],
    0n,
  );
  const ep = { address: entryPoint, abi: entryPoint07Abi };
  const digest = await client.readContract({
    ...ep,
    functionName: "getUserOpHash",
    args: [op],
  });
  op.signature = await fixtureOwner.signMessage({ message: { raw: digest } });
  const request = {
    ...from,
    ...ep,
    functionName: "handleOps",
    args: [[op], fixtureOwner.address],
  } as const;
  await expect(
    client.simulateContract({ ...request, chain: undefined }),
  ).rejects.toThrow(toFunctionSelector("PermissionNotAlllowedForUserOp()"));
  const before = await client.getBalance({ address: recipient });
  const receipt = await client.waitForTransactionReceipt({
    hash: await wallet().writeContract(request),
  });
  expect(receipt.status).toBe("reverted");
  expect(await client.getBalance({ address: recipient })).toBe(before);
});

it("stops when the Kernel root nonce is below validNonceFrom", async () => {
  const { address } = await deploySmartAccount(
    client,
    wallet(),
    "kernel",
    false,
  );
  await verifyAccount(client, chainId, address);
  const hash = await wallet().writeContract({
    chain: null,
    account: fixtureOwner,
    address,
    abi: controlAbi,
    functionName: "invalidateNonce",
    args: [2],
  });
  expect((await client.waitForTransactionReceipt({ hash })).status).toBe(
    "success",
  );
  await expect(verifyAccount(client, chainId, address)).rejects.toThrow(
    /inactive kernel/i,
  );
});

for (const functionName of ["setGuard", "setModuleGuard"] as const) {
  it(`rejects a Safe after native owners call ${functionName}`, async () => {
    const account = await deploySafe7579(client, wallet());
    await installRestriction();
    await account.native({
      to: account.address,
      data: encodeFunctionData({
        abi: controlAbi,
        functionName,
        args: [restriction],
      }),
    });
    await expect(
      verifyAccount(client, chainId, account.address),
    ).rejects.toThrow(/Safe guard/);
  });
}

for (const type of [4n, 9n]) {
  it(`refuses an active type-${type} Safe hook and confirms on-chain denial`, async () => {
    const account = await deploySafe7579(client, wallet());
    await installRestriction();
    const init =
      type === 4n
        ? "0x"
        : encodeAbiParameters(
            [{ type: "uint256" }, { type: "bytes" }],
            [type, "0x"],
          );
    const before = await client.getBalance({ address: recipient });
    const signed = await account.sign(
      [[{ to: recipient, value: 17n }]],
      "owners",
    );
    await account.native({
      to: account.address,
      data: encodeFunctionData({
        abi: controlAbi,
        functionName: "installModule",
        args: [type, restriction, init],
      }),
    });
    await expect(
      verifyAccount(client, chainId, account.address),
    ).rejects.toThrow(type === 4n ? /execution hook/ : /validation hook/);
    const { migration } = await inspectAccount(
      client,
      chainId,
      account.address,
    );
    expect(migration?.account.verified).toBe(false);
    expect(
      migration.account.hooks[type === 4n ? "execution" : "validation"],
    ).toBe(getAddress(restriction));
    const receipt = await account.handleOps(signed);
    if (type === 4n) {
      expect(receipt.status).toBe("success");
      const events = parseEventLogs({
        abi: entryPoint07Abi,
        logs: receipt.logs,
        eventName: "UserOperationEvent",
      });
      expect(events.map((e) => e.args.success)).toEqual([false]);
    } else expect(receipt.status).toBe("reverted");
    expect(await client.getBalance({ address: recipient })).toBe(before);
  });
}

it("rejects a listed but deinitialized Safe validator without losing native owner authority", async () => {
  const safe = await deploySafe7579(client, wallet());
  await verifyAccount(client, chainId, safe.address, safe.validator);
  await safe.native({
    to: safe.validator,
    data: encodeFunctionData({
      abi: controlAbi,
      functionName: "onUninstall",
      args: ["0x"],
    }),
  });
  await expect(
    verifyAccount(client, chainId, safe.address, safe.validator),
  ).rejects.toThrow(/uninitialized validator/i);
  expect((await verifyAccount(client, chainId, safe.address)).authority).toBe(
    "safe-owners",
  );
});

it("rejects an otherwise supported Kernel ECDSA root bound to a hook", async () => {
  const { address } = await deploySmartAccount(
    client,
    wallet(),
    "kernel",
    false,
  );
  const { validator } = await deploySmartAccount(
    client,
    wallet(),
    "kernel",
    false,
  );
  await installRestriction();
  const hash = await wallet().writeContract({
    account: fixtureOwner,
    chain: null,
    address,
    abi: controlAbi,
    functionName: "changeRootValidator",
    args: [
      encodePacked(["bytes1", "address"], ["0x01", validator]),
      restriction,
      fixtureOwner.address,
      "0x00",
    ],
  });
  expect((await client.waitForTransactionReceipt({ hash })).status).toBe(
    "success",
  );
  await expect(
    verifyAccount(client, chainId, address, validator),
  ).rejects.toThrow(/unsupported hook/i);
});

it("does not claim the Safe threshold rehearsal covers three signatures, even with separate K1", async () => {
  const { address, validator } = await deploySafe7579(client, wallet(), {
    threshold: 3,
  });
  for (const selected of [undefined, validator]) {
    const { verified, migration } = await inspectAccount(
      client,
      chainId,
      address,
      selected,
    );
    expect(verified).toBe(true);
    expect(migration.evidence.localRehearsal).toBe("untested");
    expect(migration.blockers.join(" ")).toMatch(/threshold/i);
    expect(migration.framesAvailable).toBe(false);
  }
});
