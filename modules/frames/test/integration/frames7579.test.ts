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
  concatHex,
  createTestClient,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  type Hex,
  http,
  padHex,
  parseAbiParameters,
  sliceHex,
  zeroAddress,
} from "viem";
import { fixtureOwner } from "../../../../packages/test-utils/src/onchain/smart-account";
import {
  checkKernelPayments,
  hook,
  kernelAbi,
  nexusAbi,
  setupFrames7579,
  verifySelector,
  walletSelectors,
} from "./frames7579";
import {
  checkAtomicPayments,
  checkNoDiscovery,
  checkWalletInterface,
  transfers,
} from "./native-fork";
import { signers } from "./treasury-fork";

let node: LocalNode;
let shared: Awaited<ReturnType<typeof setupFrames7579>>;
let extra: Awaited<ReturnType<typeof shared.additionalPair>>;
let checkpoint: Hex;
beforeAll(async () => {
  node = await startNode();
  shared = await setupFrames7579(node);
  extra = await shared.additionalPair();
});
beforeEach(async () => {
  checkpoint = await shared.kernel.anvil.snapshot();
});
afterEach(async () => {
  await shared.kernel.anvil.revert({ id: checkpoint });
});
afterAll(() => node?.kill());
const wallets = () =>
  [shared.kernel, extra.kernel, shared.nexus, extra.nexus] as const;
const removeExecutor = () =>
  shared.nexus.moduleAction(
    2n,
    encodeAbiParameters(parseAbiParameters("address,bytes"), [hook, "0x"]),
    true,
  );

it("uses the same module in all four wallets and checks the live owner of each payment", async () => {
  const { module, initialized } = shared;
  expect(new Set(wallets().map((w) => w.wallet)).size).toBe(4);
  expect(await initialized(zeroAddress)).toBe(false);
  expect(await initialized(module)).toBe(false);
  const keys = [fixtureOwner, ...signers];
  for (const [i, w] of wallets().entries()) {
    expect(await initialized(w.wallet)).toBe(true);
    const kernel = "config" in w;
    if (kernel) expect((await w.config()).target).toBe(getAddress(module));
    else {
      expect((await w.handler())[1]).toBe(getAddress(module));
      expect(await w.executor()).toBe(true);
    }
    if (i !== 0) {
      const data = kernel
        ? encodeFunctionData({
            abi: kernelAbi,
            functionName: "onInstall",
            args: [keys[i].address],
          })
        : encodeFunctionData({
            abi: nexusAbi,
            functionName: "transferOwnership",
            args: [keys[i].address],
          });
      expect(
        (await w.submit([{ to: w.account.validator, data }])).success,
      ).toBe(true);
    }
  }
  for (const [i, w] of wallets().entries()) {
    expect(await w.account.owner()).toBe(keys[i].address);
    for (const [j, key] of keys.entries())
      await w.check(await w.request(transfers(), key), i === j);
    for (const value of [12n, 13n]) {
      const actions = transfers(value);
      const ok = value === 12n;
      if ("config" in w) await checkKernelPayments(w, actions, keys[i], ok);
      else
        await checkAtomicPayments(
          await w.check(await w.request(actions, keys[i]), true),
          ok,
        );
    }
  }
});

for (const role of [
  "Kernel fallback",
  "Nexus fallback",
  "Nexus executor",
] as const) {
  it(`isolates removal and reinstallation of the ${role}`, async () => {
    const { kernel, nexus, initialized } = shared;
    const changed = role === "Kernel fallback" ? kernel : nexus;
    const remove =
      role === "Kernel fallback"
        ? kernel.removals
        : role === "Nexus fallback"
          ? [nexus.moduleAction(3n, verifySelector, true)]
          : [removeExecutor()];
    const reinstall = () =>
      role === "Kernel fallback"
        ? kernel.installFrames()
        : nexus.submit([
            role === "Nexus fallback"
              ? nexus.moduleAction(3n, concatHex([verifySelector, "0xfe"]))
              : nexus.moduleAction(2n, "0x"),
          ]);
    expect((await changed.submit(remove)).success).toBe(true);
    for (const w of wallets()) {
      expect(await initialized(w.wallet)).toBe(w !== changed);
      await w.check(await w.request(), w !== changed);
    }
    expect((await changed.submit(transfers())).success).toBe(true);
    expect((await reinstall()).success).toBe(true);
    for (const w of wallets()) {
      expect(await initialized(w.wallet)).toBe(true);
      await w.check(await w.request(), true);
    }
  });
}

for (const family of ["kernel", "nexus"] as const) {
  it(
    "checks the " +
      family +
      " proxy runtime independently of its implementation",
    async () => {
      const w = shared[family];
      const code = (await w.client.getCode({ address: w.wallet }))!;
      await w.anvil.setCode({
        address: w.wallet,
        bytecode: concatHex([code, "0x00"]),
      });
      expect(await shared.initialized(w.wallet)).toBe(false);
      await w.check(await w.request(), false);
    },
  );
  it(
    "refuses a different " +
      family +
      " implementation address with identical code and permits removal",
    async () => {
      const w = shared[family];
      const { client, wallet: address, anvil } = w;
      const index =
        "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
      const original = (await client.getStorageAt({ address, slot: index }))!;
      const replacement = padHex("0xcc00", { size: 20 });
      const bytecode = (await client.getCode({
        address: sliceHex(original, 12),
      }))!;
      await anvil.setCode({ address: replacement, bytecode });
      const rpc = createTestClient({
        transport: http(node.url),
        mode: "anvil",
      });
      await rpc.setStorageAt({ address, index, value: padHex(replacement) });
      await w.check(await w.request(), false);
      await extra[family].check(await extra[family].request(), true);
      const removals =
        "removals" in w
          ? w.removals
          : [
              ...walletSelectors.map((id) => w.moduleAction(3n, id, true)),
              removeExecutor(),
            ];
      expect((await w.submit(removals)).success).toBe(true);
      await rpc.setStorageAt({ address, index, value: original });
      expect(await shared.initialized(address)).toBe(false);
      if ("executor" in w) expect(await w.executor()).toBe(false);
    },
  );
}

it("exposes combined approval and the pinned route on every installed wallet", async () => {
  for (const w of wallets())
    await checkWalletInterface(node, w.wallet, "config" in w ? 1 : 0);
});

for (const [i, id] of walletSelectors.entries()) {
  it(`requires selector ${id} independently on both wallets`, async () => {
    const { kernel, nexus, initialized } = shared;
    for (const w of [kernel, nexus]) {
      const remove =
        "removals" in w ? w.removals[i] : w.moduleAction(3n, id, true);
      expect((await w.submit([remove])).success).toBe(true);
      expect(await initialized(w.wallet)).toBe(false);
      await w.check(await w.request(), false);
      await checkNoDiscovery(node, w.wallet);
      await expect(w.installFrames()).rejects.toThrow("selector occupied");
      const peer = "removals" in w ? extra.kernel : extra.nexus;
      await peer.check(await peer.request(), true);
    }
  });
}
it("rejects the other wallet's payload and noncanonical ABI even when signed", async () => {
  const { kernel, nexus } = shared;
  const k = await kernel.request();
  const n = await nexus.request();
  const a = k.frames[1],
    b = n.frames[1];
  if (a.mode !== 1 || b.mode !== 1) throw Error();
  const payload = sliceHex(a.data, 68);
  const encode = (inner: Hex) =>
    concatHex([
      verifySelector,
      encodeAbiParameters(parseAbiParameters("bytes"), [inner]),
    ]);
  for (const [w, req, wrong] of [
    [kernel, k, b.data],
    [nexus, n, a.data],
  ] as const) {
    const [proof, verify, ...body] = req.frames;
    if (verify.mode !== 1) throw Error();
    const badOffset = concatHex([
      verifySelector,
      padHex("0x40"),
      padHex("0x00"),
      sliceHex(verify.data, 36),
    ]);
    const malformed = [wrong, badOffset, concatHex([verify.data, "0x00"])];
    if (w === kernel)
      malformed.push(
        encode(concatHex([payload, "0x00"])),
        encode(
          concatHex([padHex("0x40"), padHex("0x00"), sliceHex(payload, 32)]),
        ),
      );
    for (const data of malformed)
      await w.check(
        { ...req, frames: [proof, { ...verify, data }, ...body] },
        false,
      );
  }
});

it("checks the last Nexus selector before installing the executor", async () => {
  const { nexus } = shared;
  const [verify, supports, route] = walletSelectors;
  expect(
    (
      await nexus.submit([
        nexus.moduleAction(3n, verify, true),
        nexus.moduleAction(3n, supports, true),
        removeExecutor(),
      ])
    ).success,
  ).toBe(true);
  expect(await nexus.executor()).toBe(false);
  await expect(nexus.installFrames()).rejects.toThrow(
    "Nexus selector occupied",
  );
  expect(await nexus.executor()).toBe(false);
  expect((await nexus.handler(verify))[1]).toBe(zeroAddress);
  expect((await nexus.handler(supports))[1]).toBe(zeroAddress);
  expect((await nexus.handler(route))[1]).toBe(getAddress(shared.module));
  await checkNoDiscovery(node, nexus.wallet);
});
