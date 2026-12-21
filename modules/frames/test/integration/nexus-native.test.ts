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
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  type Hex,
  padHex,
  parseAbiParameters,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import { fixtureOwner } from "../../../../packages/test-utils/src/onchain/smart-account";
import {
  nexusAbi as abi,
  verifySelector as selector,
  setupFrames7579,
  walletSelectors,
} from "./frames7579";
import {
  compareAtomicPayments,
  first,
  maxFeeWei,
  second,
  transfers,
} from "./native-fork";
import { context, draftOps, signed, signers } from "./treasury-fork";

let node: LocalNode;
let fixture: Awaited<ReturnType<typeof setupFrames7579>>["nexus"];
let checkpoint: Hex;
beforeAll(async () => {
  node =
    process.env.EVMCRISPR_WALLET_REPLAY === "1"
      ? await (await import("./wallet-replay")).startReplay()
      : await startNode();
  fixture = (await setupFrames7579(node)).nexus;
});
beforeEach(async () => {
  checkpoint = await fixture.anvil.snapshot();
});
afterEach(async () => {
  await fixture.anvil.revert({ id: checkpoint });
});
afterAll(() => node?.kill());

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
    expect(
      (
        await submit([
          remove(kind === 2n ? 3n : 2n),
          ...walletSelectors.slice(1).map((id) => moduleAction(3n, id, true)),
        ])
      ).success,
    ).toBe(true);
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
    const { client, submit, check, request } = fixture;
    const actions = transfers(amount);
    const ok = amount === 12n;
    // A successful third call would reveal a failure to skip after rollback.
    if (tail) actions.push({ to: first, value: 17n });
    const verified = await check(await request(actions), true);
    await compareAtomicPayments(
      verified,
      client,
      fixture.account.entryPoint,
      () => submit(actions),
      ok,
    );
  });
}

if (process.env.EVMCRISPR_WALLET_REPLAY === "1")
  it("Nethermind wallet replay for Nexus", async () => {
    const { replayWallet, checkSeed, exportSeed } = await import(
      "./wallet-replay"
    );
    const seed = await checkSeed(node, {
      profile: "nexus",
      account: fixture.wallet,
      entryPoint: fixture.account.entryPoint,
      owners: [(await fixture.account.owner()) as Address],
      threshold: 1,
    });
    await replayWallet(seed, "Nexus", (actions, [key]) =>
      fixture.request(actions, key),
    );
    await exportSeed(seed);
  });

it("refuses an empty, short or incorrect approval word from the Nexus executor", async () => {
  const { wallet, request } = fixture;
  const { proofs, request: snapshot } = await signed(await request(), [
    fixtureOwner,
  ]);
  const frame = snapshot.frames[1];
  if (frame.mode !== 1) throw Error();
  for (const [offset, size] of [
    [0n, 0n],
    [0n, 31n],
    [1n, 32n],
  ] as const) {
    const sim = await context(wallet, node.url);
    const ops = draftOps(snapshot, proofs);
    // Model an inner success with malformed returndata. The outer call must fail.
    let reached = false;
    const approval = ops.find((op) => op.opcode === 0xaa)!;
    approval.run = () => {
      reached = true;
      return { return: { offset, size } };
    };
    const result = await sim.withOpcodes(ops, () =>
      sim.call({
        caller: padHex("0xaa", { size: 20 }),
        to: wallet,
        data: frame.data,
        gas: frame.limits.execution - 100n,
        value: 0n,
        isStatic: true,
        schedule: "proof",
      }),
    );
    expect(reached).toBe(true);
    expect(result.success).toBe(false);
  }
});
