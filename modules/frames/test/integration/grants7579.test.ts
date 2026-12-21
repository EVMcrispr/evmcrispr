import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
} from "bun:test";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import {
  type Address,
  concatHex,
  createTestClient,
  encodeFunctionData,
  getAddress,
  type Hex,
  http,
  keccak256,
  padHex,
  parseAbi,
  parseEventLogs,
  size,
  sliceHex,
  toHex,
  zeroAddress,
  zeroHash,
} from "viem";
import { fixtureOwner } from "../../../../packages/test-utils/src/onchain/smart-account";
import {
  checkKernelPayments,
  installFallback,
  kernelAbi,
  nexusAbi,
} from "./frames7579";
import {
  generationSlot,
  grantAbi,
  grantRoot,
  grantSelectors,
  managerAbi,
  revisionSlot,
} from "./grants";
import {
  implementationSlot,
  removeExecutor,
  selectors,
  setupGrants7579,
  teardown,
} from "./grants7579";
import {
  checkAtomicPayments,
  checkNoDiscovery,
  checkWalletInterface,
  second,
  transfers,
} from "./native-fork";
import { signers } from "./treasury-fork";

let node: LocalNode;
let shared: Awaited<ReturnType<typeof setupGrants7579>>;
let checkpoint: Hex;
beforeAll(async () => {
  node = await startNode(["--chain-id", "31337"]);
  shared = await setupGrants7579(node);
});
beforeEach(async () => {
  checkpoint = await shared.kernel.anvil.snapshot();
});
afterEach(async () => {
  await shared.kernel.anvil.revert({ id: checkpoint });
});
afterAll(() => node?.kill());

const empty = (revision: bigint, generation = 0n) =>
  [
    revision,
    generation,
    false,
    zeroHash,
    zeroHash,
    zeroHash,
    zeroHash,
  ] as const;
const slot = async (address: Address, slot: Hex) =>
  (await shared.client.getStorageAt({ address, slot })) ?? zeroHash;
async function counters(wallet: Address, revision: bigint, generation = 0n) {
  expect(await slot(wallet, grantRoot)).toBe(
    revision ? padHex("0x01") : zeroHash,
  );
  expect(BigInt(await slot(wallet, revisionSlot))).toBe(revision);
  expect(BigInt(await slot(wallet, generationSlot))).toBe(generation);
}
type Wallet = typeof shared.kernel | typeof shared.nexus;
function event(w: Wallet, receipt: Awaited<ReturnType<Wallet["manage"]>>) {
  const events = parseEventLogs({ abi: managerAbi, logs: receipt.logs });
  expect(events).toHaveLength(1);
  expect(getAddress(events[0].address)).toBe(getAddress(w.wallet));
  return events[0].args;
}

it("isolates grants for a shared validator on Kernel and Nexus", async () => {
  const { kernel, nexus, a, module } = shared;
  await kernel.manage(await kernel.action("install", a));
  expect(await kernel.installed(a)).toBe(true);
  expect(await nexus.state(a)).toEqual(empty(0n));
  await nexus.manage(await nexus.action("install", a));
  expect((await kernel.state(a))[3]).not.toBe((await nexus.state(a))[3]);
  await kernel.manage(await kernel.action("reset"));
  expect(await nexus.installed(a)).toBe(true);
  for (const address of [kernel.helper, nexus.helper, module, a])
    await counters(address, 0n);
});

for (const family of ["kernel", "nexus"] as const) {
  it(`${family} checks complete discovery, outer modes and canonical encodings`, async () => {
    const w = shared[family];
    const { client, module, a } = shared;
    const address = w.wallet;
    expect(await w.version()).toBe(1n);
    await checkWalletInterface(node, address, "config" in w ? 1 : 0);
    for (const prefix of [
      "0x0201",
      "0x0300",
      "0x0200",
      "0x0301",
      "0x020101",
      "0x03000001",
      "0x",
    ] as const) {
      expect(
        await client.readContract({
          address,
          abi: grantAbi,
          functionName: "supportsFrameMode",
          args: [padHex(prefix, { dir: "right" })],
        }),
      ).toBe(
        prefix === "0x0201" || (family === "nexus" && prefix === "0x0300"),
      );
    }
    const membership = encodeFunctionData({
      abi: grantAbi,
      functionName: "isFrameValidatorInstalled",
      args: [a, "0x12"],
    });
    for (const data of [
      concatHex([grantSelectors[0], "0x00"]),
      concatHex([grantSelectors[1], zeroHash, "0x00"]),
      concatHex([grantSelectors[3], padHex(a), fixtureOwner.address]),
      concatHex([
        sliceHex(membership, 0, 36),
        padHex("0x60"),
        zeroHash,
        sliceHex(membership, 68),
      ]),
      concatHex([sliceHex(membership, 0, size(membership) - 1), "0x01"]),
      sliceHex(membership, 0, size(membership) - 1),
      encodeFunctionData({
        abi: parseAbi(["function readNexus(address,bool)"]),
        functionName: "readNexus",
        args: [a, true],
      }),
    ]) {
      await expect(client.call({ to: address, data })).rejects.toThrow();
      await expect(client.call({ to: module, data })).rejects.toThrow();
    }
    await expect(
      client.call({ to: module, data: concatHex([membership, address]) }),
    ).rejects.toThrow();
    const rpc = createTestClient({ transport: http(node.url), mode: "anvil" });
    const old = await slot(address, implementationSlot);
    const replacement = padHex("0xbbcc", { size: 20 });
    await w.anvil.setCode({
      address: replacement,
      bytecode: (await client.getCode({ address: sliceHex(old, 12) }))!,
    });
    await rpc.setStorageAt({
      address,
      index: implementationSlot,
      value: padHex(replacement),
    });
    await expect(w.version()).rejects.toThrow();
    await expect(w.state(a)).rejects.toThrow();
  });

  it(`${family} requires every handler for grant reads and installs`, async () => {
    const w = shared[family],
      { a, b } = shared;
    await w.manage(await w.action("install", a));
    const install = await w.action("install", b);
    const original = await w.state(a);
    const selected = await w.select(a, fixtureOwner);
    for (const [i, id] of selectors.entries()) {
      const remove =
        "config" in w ? w.removals[i] : w.moduleAction(3n, id, true);
      const restore =
        "config" in w
          ? w.installs[i]
          : w.moduleAction(3n, concatHex([id, "0xfe"]));
      expect((await w.submit([remove])).success).toBe(true);
      await expect(w.version()).rejects.toThrow();
      await expect(w.state(a)).rejects.toThrow();
      await expect(w.installed(a)).rejects.toThrow();
      expect(await selected()).toBe(false);
      await expect(w.installFrames()).rejects.toThrow("selector occupied");
      await w.manage(install, false);
      expect((await w.submit([restore])).success).toBe(true);
      expect(await w.state(a)).toEqual(original);
      expect(await w.installed(b)).toBe(false);
    }
    if ("executor" in w) {
      expect((await w.submit([removeExecutor(w)])).success).toBe(true);
      await expect(w.state(a)).rejects.toThrow();
      await expect(w.version()).rejects.toThrow();
      await w.manage(install, false);
      expect((await w.submit([w.moduleAction(2n, "0x")])).success).toBe(true);
      expect(await w.state(a)).toEqual(original);
    }

    // Leave a conflicting handler on the last selector. Even the original
    // payment module cannot stand in for the grant extension.
    const id = selectors.at(-1)!;
    const conflict =
      "config" in w
        ? [
            w.removals.at(-1)!,
            installFallback(w.wallet, shared.previous, id, "0xff"),
          ]
        : [
            w.moduleAction(3n, id, true),
            w.moduleAction(3n, concatHex([id, "0xfe"]), false, shared.previous),
          ];
    expect((await w.submit(conflict)).success).toBe(true);
    await expect(w.version()).rejects.toThrow();
    expect(await selected()).toBe(false);
    await w.manage(install, false);
    await counters(w.wallet, 1n);
  });

  it(`${family} separates UserOperation validation, normal CALL and approved delegatecall`, async () => {
    const w = shared[family],
      { a } = shared;
    const install = await w.action("install", a);
    await w.manage(install, "validation failure", signers[0]);
    expect(
      (await w.submit([{ to: install.to, data: install.data }])).success,
    ).toBe(false);
    await w.manage(await w.action("install", a, { signers: [] }), false);
    await w.manage(
      await w.action("install", a, { signers: [signers[0]] }),
      false,
    );
    await counters(w.wallet, 0n);
    expect(await w.state(a)).toEqual(empty(0n));
    await w.manage(install);
    const original = await w.state(a);
    expect(original[2]).toBe(true);
    const stale = await w.action("reset");
    const next = signers[0];
    const data =
      "config" in w
        ? encodeFunctionData({
            abi: kernelAbi,
            functionName: "onInstall",
            args: [next.address],
          })
        : encodeFunctionData({
            abi: nexusAbi,
            functionName: "transferOwnership",
            args: [next.address],
          });
    expect((await w.submit([{ to: w.account.validator, data }])).success).toBe(
      true,
    );
    expect(await w.account.owner()).toBe(next.address);
    await w.manage(stale, false, next);
    expect(await w.state(a)).toEqual(original);
    expect(await (await w.select(a, fixtureOwner))()).toBe(true);
    expect(await (await w.select(a, next))()).toBe(false);
    await w.manage(
      await w.action("reset", zeroAddress, { signers: [next] }),
      true,
      next,
    );
    expect(await w.state(a)).toEqual(empty(2n, 1n));
  });

  it(`${family} keeps direct validator callbacks separate from management`, async () => {
    const w = shared[family],
      { a } = shared;
    const abi = parseAbi([
      "function setMode(uint8)",
      "function onGrantInstallV1(bytes32,bytes,bytes) returns(bytes4)",
      "function onGrantRevokeV1(bytes32,bytes,bytes) returns(bytes4)",
    ]);
    const call = async (data: Hex) =>
      expect((await w.submit([{ to: a, data }])).success).toBe(true);
    const mode = (value: number) =>
      call(encodeFunctionData({ abi, functionName: "setMode", args: [value] }));
    const callbacks = async () => {
      const before = await w.state(a);
      for (const functionName of [
        "onGrantInstallV1",
        "onGrantRevokeV1",
      ] as const) {
        await call(
          encodeFunctionData({
            abi,
            functionName,
            args: [before[3], "0x", padHex(signers[0].address)],
          }),
        );
        expect(await w.state(a)).toEqual(before);
      }
    };
    await callbacks();
    const install = await w.action("install", a);
    await mode(2);
    await w.manage(install, false);
    expect(await w.state(a)).toEqual(empty(0n));
    // The test validator requires a failed state query during initialization.
    await mode(4);
    await w.manage(install);
    await mode(0);
    await callbacks();
    expect(await (await w.select(a, fixtureOwner))()).toBe(true);
    expect(await (await w.select(a, signers[0]))()).toBe(false);
    const id = (await w.state(a))[3];
    await mode(3);
    const receipt = await w.manage(await w.action("revoke", a));
    expect(event(w, receipt)).toEqual({
      validator: a,
      id,
      revision: 2n,
      cleaned: false,
    });
    expect(await w.state(a)).toEqual(empty(2n));
    await mode(0);
    await callbacks();
    expect(await w.installed(a)).toBe(false);
    await w.manage(await w.action("install", a));
    expect(await w.installed(a)).toBe(true);
  });

  it(`${family} binds selection to the installation and current wallet revision at a fixed native nonce`, async () => {
    const w = shared[family],
      { client, a, b, codeHash } = shared;
    const nonce = () => client.getTransactionCount({ address: w.wallet });
    const before = await nonce();
    const context = "0xabcd";
    const install = () => w.action("install", a, { context });
    const select = () => w.select(a, fixtureOwner, context);
    const stale = await w.action("install", b);
    const installed = await w.manage(await install());
    const original = await w.state(a);
    const id = original[3];
    expect(id).not.toBe(zeroHash);
    expect(event(w, installed)).toEqual({ validator: a, id, revision: 1n });
    expect(original).toEqual([
      1n,
      0n,
      true,
      id,
      keccak256(context),
      keccak256(padHex(fixtureOwner.address)),
      await codeHash(a),
    ]);
    expect(await w.installed(a)).toBe(false);
    const first = await select();
    expect(await first()).toBe(true);
    await w.manage(stale, false);
    await w.manage(await install(), false);
    expect(await w.state(a)).toEqual(original);
    await w.manage(await w.action("install", b));
    expect((await w.state(a)).slice(1)).toEqual(original.slice(1));
    await counters(w.wallet, 2n);
    expect(await first()).toBe(false);
    const second = await select();
    expect(await second()).toBe(true);
    const revoked = await w.manage(await w.action("revoke", a, { context }));
    expect(event(w, revoked)).toEqual({
      validator: a,
      id,
      revision: 3n,
      cleaned: true,
    });
    expect(await w.state(a)).toEqual(empty(3n));
    expect(await w.installed(b)).toBe(true);
    expect(await second()).toBe(false);
    await w.manage(await install());
    expect((await w.state(a))[3]).not.toBe(id);
    expect(await second()).toBe(false);
    const third = await select();
    expect(await third()).toBe(true);
    const reset = await w.manage(await w.action("reset"));
    console.info(
      family,
      "management tx gas (install, revoke, reset)",
      installed.gasUsed,
      revoked.gasUsed,
      reset.gasUsed,
    );
    expect(event(w, reset)).toEqual({ revision: 5n, generation: 1n });
    for (const v of [a, b]) expect(await w.state(v)).toEqual(empty(5n, 1n));
    expect(await third()).toBe(false);
    await w.manage(await install());
    expect(await third()).toBe(false);
    expect(await (await select())()).toBe(true);
    expect(await nonce()).toBe(before);
    await counters(w.wallet, 6n, 1n);
    await w.assertUnchanged();
  });

  it(`${family} preserves raw grants on removal and allows signed recovery without handlers`, async () => {
    const w = shared[family],
      { a, b } = shared;
    await w.manage(await w.action("install", a));
    const pending = await w.action("install", b);
    const original = await w.state(a);
    const selected = await w.select(a, fixtureOwner);
    await teardown(w);
    await checkNoDiscovery(node, w.wallet);
    expect(await selected()).toBe(false);
    await expect(w.state(a)).rejects.toThrow();
    await w.manage(pending, false);
    await counters(w.wallet, 1n);
    expect((await w.installFrames()).success).toBe(true);
    expect(await w.state(a)).toEqual(original);
    expect(await selected()).toBe(true);
    await w.manage(pending);
    expect(await w.installed(b)).toBe(true);
    await teardown(w);
    const revision = async () => BigInt(await slot(w.wallet, revisionSlot));
    const record = keccak256(
      concatHex([padHex(a), toHex(BigInt(grantRoot) + 4n, { size: 32 })]),
    );
    const field = (i: bigint) =>
      slot(w.wallet, toHex(BigInt(record) + i, { size: 32 }));
    const id = await field(1n),
      codeHash = await field(4n);
    expect(id).toBe(original[3]);
    expect(codeHash).toBe(original[6]);
    const revoke = await w.action("revoke", a, {
      revision: await revision(),
      id,
      codeHash,
    });
    await w.manage(revoke);
    await counters(w.wallet, 3n);
    expect(await field(1n)).toBe(zeroHash);
    await w.manage(
      await w.action("reset", zeroAddress, { revision: await revision() }),
    );
    await counters(w.wallet, 4n, 1n);
    expect((await w.installFrames()).success).toBe(true);
    expect(await selected()).toBe(false);
    for (const v of [a, b]) expect(await w.state(v)).toEqual(empty(4n, 1n));
    await w.assertUnchanged();
  });

  it(`${family} requires a verified reset before both removal and reactivation`, async () => {
    const w = shared[family],
      { a } = shared;
    await w.manage(await w.action("install", a));
    const selected = await w.select(a, fixtureOwner);
    await expect(w.removeFrames(signers[0])).rejects.toThrow(
      "Grant operation failed",
    );
    expect(await selected()).toBe(true);
    await counters(w.wallet, 1n);

    await w.removeFrames();
    await checkNoDiscovery(node, w.wallet);
    await counters(w.wallet, 2n, 1n);
    await expect(w.reactivateFrames(signers[0])).rejects.toThrow(
      "Grant operation failed",
    );
    await counters(w.wallet, 2n, 1n);
    for (const id of selectors) {
      expect(
        "config" in w ? (await w.config(id)).target : (await w.handler(id))[1],
      ).toBe(zeroAddress);
    }
    if ("executor" in w) expect(await w.executor()).toBe(false);

    await w.reactivateFrames();
    await counters(w.wallet, 3n, 2n);
    expect(await w.state(a)).toEqual(empty(3n, 2n));
    expect(await selected()).toBe(false);
    await w.assertUnchanged();
  });

  it(`${family} keeps native approval owner-only and measures eight payments separately`, async () => {
    const w = shared[family],
      { a } = shared;
    await w.manage(
      await w.action("install", a, { data: padHex(signers[0].address) }),
    );
    expect(
      await (await w.select(a, signers[0], "0x", padHex(signers[0].address)))(),
    ).toBe(true);
    await w.check(await w.request(transfers(), signers[0]), false);
    if ("config" in w)
      await checkKernelPayments(w, transfers(), fixtureOwner, true);
    else
      await checkAtomicPayments(await w.check(await w.request(), true), true);
    const req = await w.request(
      Array.from({ length: 8 }, () => ({ to: second, value: 1n })),
    );
    const prefix =
      (await w.check(req, true)).result.gasUsed +
      100n +
      req.frames[0].limits.execution;
    console.info(
      family,
      "grant extension eight-payment verification prefix",
      prefix,
    );
    expect(prefix).toBeLessThanOrEqual(100000n);
    expect((await w.submit(transfers())).success).toBe(true);
    await counters(w.wallet, 1n);
  });
}

it("rejects a replacement Kernel root validator with the same code and owner", async () => {
  const { kernel: w, a, client } = shared;
  const install = await w.action("install", a);
  const replacement = padHex("0xcafe", { size: 20 });
  await w.anvil.setCode({
    address: replacement,
    bytecode: (await client.getCode({ address: w.account.validator }))!,
  });
  const data = encodeFunctionData({
    abi: kernelAbi,
    functionName: "changeRootValidator",
    args: [
      concatHex(["0x01", replacement]),
      zeroAddress,
      fixtureOwner.address,
      "0x",
    ],
  });
  expect((await w.submit([{ to: w.wallet, data }])).success).toBe(true);
  await expect(w.version()).rejects.toThrow();
  await w.manage(install, false);
  await counters(w.wallet, 0n);
});

for (const role of [4n, 8n, 9n, "registry"] as const) {
  it(`refuses Nexus grants with an active control (${role})`, async () => {
    const { nexus: w, a } = shared;
    const install = await w.action("install", a);
    // Use the same control stub as the native Nexus fixture.
    const control = padHex("0xcafe", { size: 20 });
    await w.anvil.setCode({
      address: control,
      bytecode: "0x36602414600f5760205f5260405ff35b60015f5260205ff3",
    });
    const change =
      role === "registry"
        ? {
            to: w.wallet,
            data: encodeFunctionData({
              abi: nexusAbi,
              functionName: "setRegistry",
              args: [control, [], 0],
            }),
          }
        : w.moduleAction(role, "0x", false, control);
    expect((await w.submit([change])).success).toBe(true);
    await expect(w.version()).rejects.toThrow();
    await expect(w.state(a)).rejects.toThrow();
    // Hook type 9 expects a pre-validation response the stub cannot give.
    // In that case EntryPoint rejects the operation before execution.
    await w.manage(install, role === 9n ? "validation failure" : false);
    await counters(w.wallet, 0n);
  });
}
