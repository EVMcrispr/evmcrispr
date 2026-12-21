import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
} from "bun:test";
import type { SimCallResult } from "@evmcrispr/sdk";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import {
  type Address,
  concatHex,
  createPublicClient,
  encodeAbiParameters,
  encodeErrorResult,
  encodeFunctionData,
  getAddress,
  type Hex,
  http,
  keccak256,
  padHex,
  parseAbi,
  parseAbiParameters,
  stringToHex,
  toEventSelector,
  zeroAddress,
} from "viem";
import { entryPoint07Abi } from "viem/account-abstraction";
import {
  checkNoDiscovery,
  checkWalletInterface,
  first,
  operationResult,
  second,
  transfers,
} from "./native-fork";
import { type Route, type SafeFixture, setupSafe } from "./safe-fork";
import { protectedData, protectedRequest } from "./safe-protected";
import { hookAbi, installProtection } from "./safe-protected-policy";

type Protection = Awaited<ReturnType<typeof installProtection>>;
const routes = ["owners", "validator"] as const;
const denied = padHex("0x9992", { size: 20 });
let node: LocalNode;
let fixture: SafeFixture;
let checkpoint: Hex;
beforeAll(async () => {
  node =
    process.env.EVMCRISPR_WALLET_REPLAY === "1"
      ? await (await import("./wallet-replay")).startReplay()
      : await startNode(["--chain-id", "31337"]);
  fixture = (await setupSafe(node)).protectedSafe;
});
beforeEach(async () => {
  checkpoint = await fixture.anvil.snapshot();
});
afterEach(async () => {
  await fixture.anvil.revert({ id: checkpoint });
});
afterAll(() => node?.kill());

async function controls({ guard, hook }: Protection, expected: Address) {
  const { profile, singleton, target, wallet } = fixture;
  const client = createPublicClient({ transport: http(node.url) });
  expect(await singleton()).toBe(getAddress(expected));
  await profile();
  for (const key of [
    "guard_manager.guard.address",
    "module_manager.module_guard.address",
  ]) {
    expect(
      await client.getStorageAt({
        address: wallet,
        slot: keccak256(stringToHex(key)),
      }),
    ).toBe(padHex(guard).toLowerCase() as Hex);
  }
  expect(
    await client.readContract({ ...target, functionName: "getActiveHook" }),
  ).toBe(getAddress(hook));
}

for (const transition of ["activate", "restore"] as const) {
  it(`requires separate guard permission to ${transition}`, async () => {
    const { safe, swap, activate, replacement } = fixture;
    const protection = await installProtection(node, fixture, {
      [transition]: false,
    });
    if (transition === "restore") await activate();
    await expect(safe.native(swap(transition))).rejects.toThrow(
      "Fixture transaction reverted",
    );
    const client = createPublicClient({ transport: http(node.url) });
    const [hash] = (await client.getBlock()).transactions;
    const trace = await client.transport.request({
      method: "debug_traceTransaction",
      params: [hash, { tracer: "callTracer" }],
    });
    expect(trace).toMatchObject({
      output: encodeErrorResult({
        abi: parseAbi(["error AccessDenied(address policy)"]),
        errorName: "AccessDenied",
        args: [zeroAddress],
      }),
    });
    await controls(
      protection,
      transition === "activate" ? safe.singleton : replacement,
    );
  });
}

async function submit(route: Route, actions: ReturnType<typeof transfers>) {
  const { safe } = fixture;
  const [signed] = await safe.sign([actions], route);
  const receipt = await safe.handleOps([signed]);
  expect(receipt.status).toBe("success");
  return operationResult(
    receipt,
    safe.entryPoint,
    safe.address,
    signed.userOpHash,
  );
}

const unlisted = [transfers()[0], { to: denied, value: 12n }];

it("preserves native and ERC-4337 enforcement before, during and after activation", async () => {
  const { safe, client, activate, restore, check, replacement } = fixture;
  const protection = await installProtection(node, fixture);
  const exercise = async (active: boolean) => {
    await controls(protection, active ? replacement : safe.singleton);
    if (active) await checkWalletInterface(node, fixture.wallet, 1);
    else await checkNoDiscovery(node, fixture.wallet);
    const balance = (address: Address) => client.getBalance({ address });
    const before = [await balance(first), await balance(second)];
    await safe.native(transfers()[0]);
    await expect(safe.native(unlisted[1])).rejects.toThrow(
      "Fixture transaction reverted",
    );
    for (const route of routes) {
      await check(await protectedRequest(fixture, route), active);
      expect((await submit(route, transfers())).success).toBe(true);
      expect((await submit(route, unlisted)).success).toBe(false);
    }
    expect(await balance(first)).toBe(before[0] + 21n);
    expect(await balance(second)).toBe(before[1] + 24n);
    expect(await balance(denied)).toBe(0n);
  };
  await exercise(false);
  await activate();
  await exercise(true);
  await restore();
  await exercise(false);
});

it("restores through the transaction guard even when Frames no longer recognizes the hook", async () => {
  const { safe, anvil, activate, check, restore } = fixture;
  const protection = await installProtection(node, fixture);
  await activate();
  const client = createPublicClient({ transport: http(node.url) });
  const address = protection.hook;
  // Only here, append an unreachable STOP to the local hook. This changes
  // its code hash while retaining its behavior and all wallet configuration.
  const runtime = (await client.getCode({ address }))!;
  await anvil.setCode({ address, bytecode: concatHex([runtime, "0x00"]) });
  for (const route of routes)
    await check(await protectedRequest(fixture, route), false);
  await restore();
  await controls(protection, safe.singleton);
});

function expectLogs(
  logs: readonly { address: Address; topics: readonly string[]; data: Hex }[],
  hook: Address,
  caller: Address,
  data: Hex,
  ok: boolean,
) {
  const wallet = fixture.wallet;
  const relevant = logs.filter((l) =>
    [hook, first, second, denied].includes(l.address.toLowerCase() as Address),
  );
  // Safe appends the original caller to the adapter's calldata.
  const preData = encodeAbiParameters(parseAbiParameters("uint256,bytes"), [
    0n,
    concatHex([data, caller]),
  ]);
  const original = padHex(caller).toLowerCase();
  const payer = padHex(wallet).toLowerCase();
  const pre = toEventSelector("Pre(address,uint256,bytes)");
  const post = toEventSelector("Post(address)");
  const observed = relevant.map((log) => [
    log.address.toLowerCase(),
    log.topics,
    log.data,
  ]);
  expect(observed).toEqual(
    ok
      ? [
          [hook, [pre, original], preData.toLowerCase()],
          [first, [payer], "0x"],
          [second, [payer], "0x"],
          [hook, [post, original], "0x"],
        ]
      : [],
  );
}

interface Trace {
  type: string;
  from: Address;
  to: Address;
  input: Hex;
  value: Hex;
  error?: string;
  calls?: Trace[];
}
function flatten(trace: Trace): Trace[] {
  return [trace, ...(trace.calls ?? []).flatMap(flatten)];
}

const cases = [
  ["allowed", 0, transfers()],
  ["policy", 0, unlisted],
  ["pre", 1, transfers()],
  ["post", 2, transfers()],
  ["caller", 3, transfers()],
  ["recipient", 0, [...transfers(13n), { to: first, value: 17n }]],
] as const;
type Outcome = (typeof cases)[number][0];
type Attempt = [from: Address, to: Address, wei: bigint, reverted: boolean];

function expectedCalls(
  { hook, batchPolicy, guard }: Protection,
  outcome: Outcome,
): Attempt[] {
  const wallet = fixture.wallet;
  const rejected = outcome === "pre" || outcome === "caller";
  const pre: Attempt = [wallet, hook, 0n, rejected];
  if (rejected) return [pre];
  const batch: Attempt = [guard, batchPolicy, 0n, outcome === "policy"];
  if (outcome === "policy") return [pre, batch];
  const paid: Attempt = [wallet, first, 7n, false];
  if (outcome === "recipient")
    return [pre, batch, paid, [wallet, second, 13n, true]];
  return [
    pre,
    batch,
    paid,
    [wallet, second, 12n, false],
    [wallet, hook, 0n, outcome === "post"],
  ];
}

function checkSteps(
  result: SimCallResult,
  protection: Protection,
  outcome: Outcome,
) {
  const targets = [
    first,
    second,
    denied,
    protection.hook,
    protection.batchPolicy,
  ].map(BigInt);
  const steps = result.steps!;
  // Revm exposes the two top stack words at CALL (gas, destination).
  const calls = steps.filter(
    (s) => s.opcode === 0xf1 && targets.includes(s.stack[1]),
  );
  const reverts = steps.filter(
    (s) => s.opcode === 0xfd && targets.includes(BigInt(s.address)),
  );
  // LOG1 is the last operation before each accepting recipient stops.
  // Observe even the logs discarded by a later revert.
  const receipts = steps.filter(
    (s) =>
      s.opcode === 0xa1 &&
      [first, second].includes(s.address.toLowerCase() as Address),
  );
  const expected = expectedCalls(protection, outcome);
  expect(receipts.map((s) => BigInt(s.address))).toEqual(
    expected
      .filter(([, to, , failed]) => !failed && [first, second].includes(to))
      .map(([, to]) => BigInt(to)),
  );
  expect(calls.map((s) => [BigInt(s.address), s.stack[1]])).toEqual(
    expected.map(([from, to]) => [BigInt(from), BigInt(to)]),
  );
  expect(reverts.map((s) => BigInt(s.address))).toEqual(
    expected.filter((c) => c[3]).map((c) => BigInt(c[1])),
  );
}

async function checkTrace(
  hash: Hex,
  protection: Protection,
  outcome: Outcome,
  data: Hex,
) {
  const { client, safe } = fixture;
  const { hook, batchPolicy } = protection;
  const trace = await client.transport.request({
    method: "debug_traceTransaction",
    params: [hash, { tracer: "callTracer" }],
  });
  const attempts = flatten(trace as Trace).filter(
    (c) =>
      c.type === "CALL" &&
      [first, second, denied, hook, batchPolicy].includes(c.to),
  );
  expect(attempts[0].input).toBe(
    encodeFunctionData({
      abi: hookAbi,
      functionName: "preCheck",
      args: [safe.entryPoint, 0n, concatHex([data, safe.entryPoint])],
    }).toLowerCase() as Hex,
  );
  expect(
    attempts.map((c) => [c.from, c.to, BigInt(c.value), !!c.error]),
  ).toEqual(expectedCalls(protection, outcome));
}

for (const route of routes) {
  for (const [outcome, mode, actions] of cases) {
    it(`compares protected ${route} calls and rollback for ${outcome}`, async () => {
      const { safe, wallet, client, activate, check } = fixture;
      const protection = await installProtection(node, fixture);
      const { hook, setMode } = protection;
      await activate();
      if (mode) await setMode(mode);
      const request = await protectedRequest(fixture, route, [...actions]);
      // A failure here is a verification refusal. All six cases should
      // approve before the adapter or an individual payment can reject.
      const { sim, snapshot } = await check(request, true);
      const frame = snapshot.frames.at(-1)!;
      if (frame.mode !== 2 || frame.target !== wallet)
        throw Error("Expected Safe self-call");
      const addresses = [first, second, denied, wallet];
      const balances = () =>
        Promise.all(addresses.map((address) => client.getBalance({ address })));
      const modeled = () =>
        Promise.all(addresses.map((address) => sim.getBalance(address)));
      const before = await balances();
      expect(await modeled()).toEqual(before);
      const paid = [
        before[0] + 7n,
        before[1] + 12n,
        before[2],
        before[3] - 19n,
      ];
      await sim.checkpoint();
      const result = await sim.call({
        caller: wallet,
        to: frame.target,
        value: frame.valueWei,
        data: frame.data,
        gas: frame.limits.execution,
        stateGas: frame.limits.state,
        isStatic: false,
        schedule: "proof",
        observe: [0xf1, 0xfd, 0xa1],
      });
      const changes = await sim.stateChanges();
      await sim.commit();
      const ok = outcome === "allowed";
      expect(result.success).toBe(ok);
      checkSteps(result, protection, outcome);
      expectLogs(result.logs, hook, wallet, frame.data, ok);
      expect(await modeled()).toEqual(ok ? paid : before);
      if (!ok) expect(changes).toEqual({ balances: [], slots: [], codes: [] });
      else
        expect(
          changes.slots.map((s) => [
            getAddress(s.address),
            BigInt(s.before),
            BigInt(s.after),
          ]),
        ).toEqual([
          [getAddress(hook), 0n, 1n],
          [getAddress(hook), 0n, 1n],
        ]);

      // The Anvil head has not moved since the revm fork. The EntryPoint
      // deposit pays gas separately from the Safe's ETH payments.
      const deposit = () =>
        client.readContract({
          address: safe.entryPoint,
          abi: entryPoint07Abi,
          functionName: "balanceOf",
          args: [wallet],
        });
      const initialDeposit = await deposit();
      const receipt = await submit(route, [...actions]);
      expect(receipt.blockNumber).toBe(sim.blockNumber + 1n);
      const signedOutcome = outcome === "caller" ? "allowed" : outcome;
      const success = signedOutcome === "allowed";
      expect(receipt.success).toBe(success);
      expect(initialDeposit - (await deposit())).toBe(receipt.actualGasCost);
      expect(await balances()).toEqual(success ? paid : before);
      expectLogs(receipt.logs, hook, safe.entryPoint, frame.data, success);
      for (const functionName of ["preCount", "postCount"] as const)
        expect(
          await client.readContract({
            address: hook,
            abi: hookAbi,
            functionName,
          }),
        ).toBe(success ? 1n : 0n);
      await checkTrace(
        receipt.transactionHash,
        protection,
        signedOutcome,
        frame.data,
      );
    });
  }
}

if (process.env.EVMCRISPR_WALLET_REPLAY === "1")
  it("Nethermind wallet replay for protected Safe7579 owners and validator", async () => {
    const { replayBatch, stock, checkSafeSeed, exportSeed } = await import(
      "./wallet-replay"
    );
    const { wallet } = fixture;
    const protection = await installProtection(node, fixture);
    const { hook, setMode } = protection;
    await fixture.activate();
    await controls(protection, fixture.replacement);
    const seed = await checkSafeSeed(node, fixture, "protected");
    for (const [outcome, mode, actions] of cases) {
      const checkpoint = await fixture.anvil.snapshot();
      if (mode) await setMode(mode);
      for (const route of routes) {
        const logs = await replayBatch(
          seed,
          `protected Safe7579 ${route}`,
          (keys) => protectedRequest(fixture, route, [...actions], keys),
          route === "validator" ? seed.validator : undefined,
          outcome,
          actions,
          hook,
          mode ? node : undefined,
        );
        if (!stock)
          expectLogs(
            logs,
            hook,
            wallet,
            protectedData([...actions]),
            outcome === "allowed",
          );
      }
      await fixture.anvil.revert({ id: checkpoint });
      if (stock) break;
    }
    await exportSeed(seed);
  });
