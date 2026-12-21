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
  nexusSelector,
  setupFrames7579,
} from "./frames7579";
import { checkAtomicPayments, transfers } from "./native-fork";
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
        ? kernel.remove
        : role === "Nexus fallback"
          ? nexus.moduleAction(3n, nexusSelector, true)
          : removeExecutor();
    const reinstall = () =>
      role === "Kernel fallback"
        ? kernel.installFrames()
        : nexus.submit([
            role === "Nexus fallback"
              ? nexus.moduleAction(3n, concatHex([nexusSelector, "0xfe"]))
              : nexus.moduleAction(2n, "0x"),
          ]);
    expect((await changed.submit([remove])).success).toBe(true);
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
        "remove" in w
          ? [w.remove]
          : [w.moduleAction(3n, nexusSelector, true), removeExecutor()];
      expect((await w.submit(removals)).success).toBe(true);
      await rpc.setStorageAt({ address, index, value: original });
      expect(await shared.initialized(address)).toBe(false);
      if ("executor" in w) expect(await w.executor()).toBe(false);
    },
  );
}
