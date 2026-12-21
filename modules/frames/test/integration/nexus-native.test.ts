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
  type ProofFrameRequest,
  proofFrameCandidate,
} from "@evmcrispr/viem-frames";
import {
  type Address,
  concatHex,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  type Hex,
  keccak256,
  padHex,
  parseAbi,
  parseAbiParameters,
  sliceHex,
  toFunctionSelector,
  zeroAddress,
  zeroHash,
} from "viem";
import { fixtureOwner } from "../../../../packages/test-utils/src/onchain/smart-account";
import { compileNexusFrames } from "../../scripts/compile-treasury";
import { first, maxFeeWei, nativeFork, second, transfers } from "./native-fork";
import { signers } from "./treasury-fork";

const abi = parseAbi([
  "function installModule(uint256,address,bytes)",
  "function uninstallModule(uint256,address,bytes)",
  "function isModuleInstalled(uint256,address,bytes) view returns (bool)",
  "function getFallbackHandlerBySelector(bytes4) view returns (bytes1,address)",
  "function transferOwnership(address)",
  "function onUninstall(bytes)",
  "function setRegistry(address,address[],uint8)",
  "function getRegistry() view returns (address)",
  "function balanceOf(address) view returns (uint256)",
]);
const selector = toFunctionSelector("verifyNexus()");
let node: LocalNode;
let fixture: Awaited<ReturnType<typeof installNexus>>;
let checkpoint: Hex;
beforeAll(async () => {
  node = await startNode();
  fixture = await installNexus();
});
beforeEach(async () => {
  checkpoint = await fixture.anvil.snapshot();
});
afterEach(async () => {
  await fixture.anvil.revert({ id: checkpoint });
});
afterAll(() => node?.kill());

async function installNexus() {
  const fork = await nativeFork(node, "nexus");
  const { account, check, client, owner, submit, wallet } = fork;
  const request = async (
    actions = transfers(),
    signer = fixtureOwner,
  ): Promise<ProofFrameRequest> => ({
    chainId: 31337n,
    nonce: BigInt(await client.getTransactionCount({ address: wallet })),
    nonceKeys: [],
    sender: wallet,
    fees: { maxFeeWei, maxPriorityFeePerGasWei: 1n },
    blobVersionedHashes: [],
    frames: [
      {
        mode: 3,
        flags: 0,
        target: proofFrameCandidate.provisionalVerifiers.secp256k1,
        key: padHex(signer.address),
        message: zeroHash,
        proofLength: 65,
        valueWei: 0n,
        limits: { execution: 3100n, state: 0n },
      },
      {
        mode: 1,
        flags: 3,
        target: wallet,
        valueWei: 0n,
        limits: { execution: 96900n, state: 0n },
        data: selector,
      },
      ...actions.map(({ to, value }, i) => ({
        mode: 2 as const,
        flags: i === actions.length - 1 ? 0 : 4,
        target: to,
        valueWei: value,
        data: "0x" as const,
        limits: { execution: 100000n, state: 500000n },
      })),
    ],
  });
  const handler = () =>
    client.readContract({
      address: wallet,
      abi,
      functionName: "getFallbackHandlerBySelector",
      args: [selector],
    });
  expect((await handler())[1]).toBe(zeroAddress);
  await check(await request(), false);
  const slots = () =>
    Promise.all(
      [
        "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc" as Hex,
        padHex(wallet),
      ].map((slot) => client.getStorageAt({ address: wallet, slot })),
    );
  const before = await slots();
  const original = sliceHex(before[0]!, 12);
  const assertUnchanged = async () => {
    expect(await slots()).toEqual(before);
    expect(await account.owner()).toBe(fixtureOwner.address);
  };
  const compiled = compileNexusFrames();
  const hash = await owner.deployContract({
    ...compiled,
    chain: null,
    args: [wallet, account.validator],
  });
  const module = (await client.waitForTransactionReceipt({ hash }))
    .contractAddress!;
  const codeHash = async (address: Address) =>
    keccak256((await client.getCode({ address }))!);
  // Runtime hashes include the fixture's deployment-specific immutables.
  expect(
    await Promise.all(
      [wallet, original, account.validator, module].map(codeHash),
    ),
  ).toEqual([
    "0x37f47513090b87acd09e20f11f5536ac41e0a4403b6d782f4073e3cebfb263ab",
    "0x3752942e9f22697cb69b48b5f4264d054e5c35d5ac94122e20508455ea37712e",
    "0x92e1a56640488abb13c1f7476453bed4dfb2e898a73c6e53d8640900b8e6fcfe",
    "0xe0b4e8c370edcc15931ae70bb7b376d45e4c17a128b43ff654fe14124d165672",
  ]);
  const moduleAction = (
    kind: bigint,
    data: Hex,
    remove = false,
    target = module,
  ) => ({
    to: wallet,
    data: encodeFunctionData({
      abi,
      functionName: remove ? "uninstallModule" : "installModule",
      args: [kind, target, data],
    }),
  });
  const executor = () =>
    client.readContract({
      address: wallet,
      abi,
      functionName: "isModuleInstalled",
      args: [2n, module, "0x"],
    });
  const fallbackData = concatHex([selector, "0xfe"]);
  const actions = [moduleAction(2n, "0x"), moduleAction(3n, fallbackData)];
  expect((await submit(actions, false)).status).toBe("reverted");
  // A failed second install must roll back the executor role as well.
  expect(
    (
      await submit([
        actions[0],
        moduleAction(3n, concatHex([selector, "0xff"])),
      ])
    ).success,
  ).toBe(false);
  expect(await executor()).toBe(false);
  expect((await handler())[1]).toBe(zeroAddress);
  await assertUnchanged();
  expect((await submit(actions)).success).toBe(true);
  expect(await handler()).toEqual(["0xfe", getAddress(module)]);
  expect(await executor()).toBe(true);
  await assertUnchanged();
  return {
    ...fork,
    request,
    handler,
    module,
    executor,
    moduleAction,
    assertUnchanged,
  };
}

it("approves as Nexus through the static fallback and fixed executor delegation", async () => {
  const { check, request } = fixture;
  await check(await request(), true);
});

it("requires a single atomic group including every payment", async () => {
  const { request, check } = fixture;
  const valid = await request();
  const [proof, verify, one, two] = valid.frames;
  await check(
    { ...valid, frames: [proof, verify, { ...one, flags: 0 }, two] },
    false,
  );
  await check({ ...valid, frames: [proof, verify, one, two, two] }, false);
});

it("rejects foreign callers, direct module entry and noncanonical verification", async () => {
  const { wallet, module, check, request } = fixture;
  const valid = await request();
  await check(valid, false, module);
  await check(valid, false, wallet, fixtureOwner.address);
  const [proof, verify, ...body] = valid.frames;
  if (verify.mode !== 1) throw Error();
  for (const data of [
    concatHex([selector, "0x00"]),
    concatHex([selector, padHex("0xaa", { size: 20 })]),
    toFunctionSelector("approveNexus()"),
  ]) {
    await check(
      { ...valid, frames: [proof, { ...verify, data }, ...body] },
      false,
    );
  }
  await check(
    { ...valid, frames: [proof, { ...verify, flags: 1 }, ...body] },
    false,
  );
  await check(
    { ...valid, fees: { ...valid.fees, maxFeeWei: maxFeeWei + 1n } },
    false,
  );
  await expect(check({ ...valid, chainId: 1n }, true)).rejects.toThrow(
    "Wrong chain",
  );
  await expect(
    check({ ...valid, nonce: valid.nonce - 1n }, true),
  ).rejects.toThrow("Stale native nonce");
});

it("limits signed bodies to one through eight positive ETH transfers", async () => {
  const { check, request, wallet } = fixture;
  const valid = await request();
  const [proof, verify, one, two] = valid.frames;
  if (one.mode !== 2) throw Error();
  for (const change of [
    { target: wallet },
    { target: zeroAddress },
    { target: null },
    { valueWei: 0n },
    { data: "0x00" as const },
    { mode: 0 as const, valueWei: 0n },
  ])
    await check(
      { ...valid, frames: [proof, verify, { ...one, ...change }, two] },
      false,
    );
  await check(await request([]), false);
  await check(
    {
      ...valid,
      blobVersionedHashes: [padHex("0x01", { size: 32, dir: "right" })],
    },
    false,
  );
  await check(await request([{ to: first, value: 1n }]), true);
  const large = Array.from({ length: 8 }, () => ({ to: second, value: 1n }));
  await check(await request([...large, large[0]]), false);
  const largest = await request(large);
  const prefix =
    (await check(largest, true)).result.gasUsed +
    100n +
    largest.frames[0].limits.execution;
  console.info("Nexus eight-payment verification prefix", prefix);
  expect(prefix).toBeLessThanOrEqual(100000n);
});

it("checks the live K1 owner and revokes the old key after rotation", async () => {
  const { account, check, request, submit } = fixture;
  const next = signers[0];
  await check(await request(transfers(), next), false);
  const change = {
    to: account.validator,
    data: encodeFunctionData({
      abi,
      functionName: "transferOwnership",
      args: [next.address],
    }),
  };
  expect((await submit([change])).success).toBe(true);
  expect(await account.owner()).toBe(next.address);
  await check(await request(), false);
  await check(await request(transfers(), next), true);
});

it("rejects a cleared K1 owner even though getOwner falls back to the wallet", async () => {
  const { account, wallet, submit, check, request } = fixture;
  const clear = {
    to: account.validator,
    data: encodeFunctionData({
      abi,
      functionName: "onUninstall",
      args: ["0x"],
    }),
  };
  expect((await submit([clear])).success).toBe(true);
  expect(await account.owner()).toBe(getAddress(wallet));
  await check(await request(), false);
});

for (const kind of [2n, 3n]) {
  it(`removing type ${kind} disables verification and preserves ERC-4337`, async () => {
    const {
      moduleAction,
      executor,
      handler,
      submit,
      check,
      request,
      assertUnchanged,
      assertCalls,
    } = fixture;
    const remove = (role: bigint) =>
      moduleAction(
        role,
        role === 3n
          ? selector
          : encodeAbiParameters(parseAbiParameters("address,bytes"), [
              padHex("0x01", { size: 20 }),
              "0x",
            ]),
        true,
      );
    expect((await submit([remove(kind)])).success).toBe(true);
    expect(await executor()).toBe(kind !== 2n);
    expect((await handler())[1] === zeroAddress).toBe(kind === 3n);
    await check(await request(), false);
    expect((await submit([remove(kind === 2n ? 3n : 2n)])).success).toBe(true);
    expect(await executor()).toBe(false);
    expect((await handler())[1]).toBe(zeroAddress);
    await check(await request(), false);
    await assertUnchanged();
    const receipt = await submit(transfers());
    expect(receipt.success).toBe(true);
    assertCalls(receipt.logs, true);
  });
}

for (const role of [4n, 8n, 9n, "registry"] as const) {
  it(`declines native transfers with ${role === "registry" ? role : `hook type ${role}`} configured`, async () => {
    const { wallet, anvil, moduleAction, client, submit, check, request } =
      fixture;
    // A permissive control: true for isModuleType(uint256), ABI empty bytes
    // for preCheck, and success for setup, registry checks and postCheck.
    const control = padHex("0xcafe", { size: 20 });
    await anvil.setCode({
      address: control,
      bytecode: "0x36602414600f5760205f5260405ff35b60015f5260205ff3",
    });
    const action =
      role === "registry"
        ? {
            to: wallet,
            data: encodeFunctionData({
              abi,
              functionName: "setRegistry",
              args: [control, [], 0],
            }),
          }
        : moduleAction(role, "0x", false, control);
    expect((await submit([action])).success).toBe(true);
    if (role === "registry")
      expect(
        await client.readContract({
          address: wallet,
          abi,
          functionName: "getRegistry",
        }),
      ).toBe(getAddress(control));
    else
      expect(
        await client.readContract({
          address: wallet,
          abi,
          functionName: "isModuleInstalled",
          args: [role, control, "0x"],
        }),
      ).toBe(true);
    await check(await request(), false);
  });
}

for (const [amount, tail] of [
  [12n, false],
  [13n, false],
  [13n, true],
] as const) {
  it(`compares atomic 7 + ${amount} wei from Nexus with signed ERC-4337${tail ? " and skips the third call" : ""}`, async () => {
    const { wallet, client, submit, assertCalls, check, request } = fixture;
    const actions = transfers(amount);
    const ok = amount === 12n;
    // A successful third call would reveal a failure to skip after rollback.
    if (tail) actions.push({ to: first, value: 17n });
    const { sim, snapshot } = await check(await request(actions), true);
    const before = await Promise.all(
      [first, second, wallet].map((a) => sim.getBalance(a)),
    );
    // Model one signed atomic group. Revm executes each body frame as an
    // individual call, so the harness must journal the group and its logs.
    await sim.checkpoint();
    const attempts = [];
    for (const frame of snapshot.frames.slice(2)) {
      if (frame.mode !== 2 || !frame.target) throw Error();
      const result = await sim.call({
        caller: snapshot.sender,
        to: frame.target,
        value: frame.valueWei,
        data: frame.data,
        gas: frame.limits.execution,
        stateGas: frame.limits.state,
        isStatic: false,
        schedule: "proof",
      });
      attempts.push(result);
      if (!result.success || !(frame.flags & 4)) break;
    }
    const failed = attempts.some((r) => !r.success);
    if (failed) await sim.revert();
    else await sim.commit();
    const committed = failed ? [] : attempts.flatMap((r) => r.logs);
    assertCalls(committed, ok);
    expect(attempts.map((r) => r.success)).toEqual([true, ok]);
    expect(BigInt(attempts[0].logs[0].topics[0])).toBe(BigInt(wallet));
    expect((await sim.getBalance(first)) - before[0]).toBe(ok ? 7n : 0n);
    expect((await sim.getBalance(second)) - before[1]).toBe(ok ? 12n : 0n);
    expect(before[2] - (await sim.getBalance(wallet))).toBe(ok ? 19n : 0n);
    // EntryPoint retains unused prefunding as a deposit. Include it when
    // separating the transfer debit from the actual ERC-4337 gas charge.
    const deposit = () =>
      client.readContract({
        address: fixture.account.entryPoint,
        abi,
        functionName: "balanceOf",
        args: [wallet],
      });
    const funds = before[2] + (await deposit());
    const receipt = await submit(actions);
    expect(receipt.success).toBe(ok);
    const spent =
      funds -
      (await client.getBalance({ address: wallet })) -
      (await deposit());
    expect(spent - receipt.actualGasCost).toBe(ok ? 19n : 0n);
    assertCalls(receipt.logs, ok);
    expect((await client.getBalance({ address: first })) - before[0]).toBe(
      ok ? 7n : 0n,
    );
    expect((await client.getBalance({ address: second })) - before[1]).toBe(
      ok ? 12n : 0n,
    );
  });
}
