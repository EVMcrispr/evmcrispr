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
  hashTypedData,
  keccak256,
  padHex,
  parseAbi,
  parseAbiParameters,
  parseEventLogs,
  toFunctionSelector,
  toHex,
  zeroAddress,
  zeroHash,
} from "viem";
import {
  generationSlot,
  grantAbi,
  grantRoot,
  grantSelectors,
  managerAbi,
  revisionSlot,
} from "./grants";
import { grantSafes, k1Delegate } from "./grants-safe";
import {
  assertNativeCalls,
  checkWalletInterface,
  operationResult,
  transfers,
} from "./native-fork";
import { abi, selectors } from "./safe-fork";
import { protectedRequest } from "./safe-protected";
import { hookAbi, installProtection } from "./safe-protected-policy";

let node: LocalNode;
let setup: Awaited<ReturnType<typeof grantSafes>>;
let checkpoint: Hex;
beforeAll(async () => {
  node = await startNode(["--chain-id", "31337"]);
  setup = await grantSafes(node);
}, 60000);
afterAll(() => node?.kill());
beforeEach(async () => {
  checkpoint = await setup.plain.anvil.snapshot();
});
afterEach(async () => {
  await setup.plain.anvil.revert({ id: checkpoint });
});

const rejected = "Fixture transaction reverted";
const word = async (address: Address, slot: Hex) =>
  BigInt((await setup.client.getStorageAt({ address, slot })) ?? zeroHash);
const counters = async (wallet: Address) =>
  Promise.all([revisionSlot, generationSlot].map((slot) => word(wallet, slot)));

it("discovers all three profiles and isolates signed grants at a fixed native nonce", async () => {
  const { profiles, client, validator, protectedSafe } = setup;
  await setup.protect();
  const ids = new Set<Hex>();
  for (const f of profiles) {
    const { wallet, safe, grants } = f;
    const guarded = f === protectedSafe;
    const nonce = await client.getTransactionCount({ address: wallet });
    await expect(f.version()).rejects.toThrow();
    await f.activate();
    expect(await f.version()).toBe(1n);
    await checkWalletInterface(node, wallet, guarded ? 1 : 0);
    for (const [mode, ok] of [
      ["0x0201", true],
      ["0x0300", !guarded],
      ["0x020101", false],
      ["0x0200", false],
    ] as const)
      expect(
        await client.readContract({
          address: wallet,
          abi: grantAbi,
          functionName: "supportsFrameMode",
          args: [padHex(mode, { dir: "right" })],
        }),
      ).toBe(ok);
    for (const selector of grantSelectors) {
      await expect(
        client.call({ to: wallet, data: concatHex([selector, "0x01"]) }),
      ).rejects.toThrow();
    }
    expect(await grants.installed(validator)).toBe(false);
    const install = await grants.action("install", validator);
    await expect(safe.native(install, false)).rejects.toThrow(rejected);
    for (const signers of [
      [safe.owners[0]],
      [safe.owners[0], safe.owners[0]],
      [safe.owners[0], safe.validatorSigner],
    ]) {
      await expect(
        safe.native(await grants.action("install", validator, { signers })),
      ).rejects.toThrow(rejected);
      expect(await counters(wallet)).toEqual([0n, 0n]);
    }
    const receipt = await safe.native(install);
    const state = await grants.state(validator);
    expect(state.slice(0, 3)).toEqual([1n, 0n, true]);
    ids.add(state[3]);
    expect(
      parseEventLogs({
        abi: managerAbi,
        logs: receipt.logs,
        eventName: "GrantInstalled",
      }).map((l) => [getAddress(l.address), l.args.id, l.args.revision]),
    ).toEqual([[getAddress(wallet), state[3], 1n]]);
    expect(await grants.installed(validator)).toBe(true);
    expect(await grants.installed(validator, "0x00")).toBe(false);
    await expect(safe.native(install)).rejects.toThrow(rejected);
    expect(await grants.state(validator)).toEqual(state);
    const select = () => grants.select(validator, safe.owners[0]);
    const original = await select();
    expect(await original()).toBe(true);
    const stale = await grants.action("revoke", validator);
    await safe.native(await grants.action("install", setup.secondValidator));
    expect((await grants.state(validator)).slice(1)).toEqual(state.slice(1));
    expect(await original()).toBe(false);
    const current = await select();
    expect(await current()).toBe(true);
    await expect(safe.native(stale)).rejects.toThrow(rejected);
    const revoked = await safe.native(await grants.action("revoke", validator));
    expect(
      parseEventLogs({
        abi: managerAbi,
        logs: revoked.logs,
        eventName: "GrantRevoked",
      }).map((l) => [getAddress(l.address), l.args]),
    ).toEqual([
      [
        getAddress(wallet),
        {
          validator: getAddress(validator),
          id: state[3],
          revision: 3n,
          cleaned: true,
        },
      ],
    ]);
    expect(await current()).toBe(false);
    expect(await original()).toBe(false);
    await safe.native(await grants.action("install", validator));
    expect(await original()).toBe(false);
    const fresh = await select();
    expect(await fresh()).toBe(true);
    const reset = await safe.native(await grants.action("reset"));
    expect(
      parseEventLogs({
        abi: managerAbi,
        logs: reset.logs,
        eventName: "GrantsReset",
      }).map((l) => [getAddress(l.address), l.args]),
    ).toEqual([[getAddress(wallet), { revision: 5n, generation: 1n }]]);
    console.info(
      "Safe profile",
      profiles.indexOf(f) + 2,
      "management tx gas (install, revoke, reset)",
      receipt.gasUsed,
      revoked.gasUsed,
      reset.gasUsed,
    );
    expect(await grants.installed(setup.secondValidator)).toBe(false);
    expect(await fresh()).toBe(false);
    await safe.native(await grants.action("install", validator));
    expect(await fresh()).toBe(false);
    expect(await (await select())()).toBe(true);
    expect(await counters(wallet)).toEqual([6n, 1n]);
    expect(await client.getTransactionCount({ address: wallet })).toBe(nonce);
    await f.profile();
  }
  expect(ids.size).toBe(3);
});

it("recovers by signed revoke and reset after raw restoration and resets around supported teardown", async () => {
  const { profiles, validator } = setup;
  const entry = keccak256(
    encodeAbiParameters(parseAbiParameters("address,uint256"), [
      validator,
      BigInt(grantRoot) + 4n,
    ]),
  );
  const idSlot = toHex(BigInt(entry) + 1n, { size: 32 });
  await setup.protect();
  for (const f of profiles) {
    const { wallet, safe, grants } = f;
    await f.activate();
    await safe.native(await grants.action("install", validator));
    const [revision, , , id, , , codeHash] = await grants.state(validator);
    const selected = await grants.select(validator, safe.owners[0]);
    expect(await selected()).toBe(true);
    const pending = await grants.action("install", setup.secondValidator);
    await f.restore();
    await expect(f.version()).rejects.toThrow();
    expect(await selected()).toBe(false);
    expect(await word(wallet, idSlot)).toBe(BigInt(id));
    expect(await counters(wallet)).toEqual([1n, 0n]);
    await expect(safe.native(pending)).rejects.toThrow(rejected);
    // Raw reinstall suspends the grant only until the original profile returns.
    await f.activate();
    expect((await grants.state(validator))[3]).toBe(id);
    expect(await selected()).toBe(true);
    await safe.native(pending);
    expect(await grants.installed(setup.secondValidator)).toBe(true);
    await f.restore();
    await safe.native(
      await grants.action("revoke", validator, {
        revision: revision + 1n,
        id,
        codeHash,
      }),
    );
    expect(await counters(wallet)).toEqual([3n, 0n]);
    expect(await word(wallet, idSlot)).toBe(0n);
    await f.reactivate();
    expect(await counters(wallet)).toEqual([4n, 1n]);
    expect(await grants.installed(validator)).toBe(false);
    await safe.native(await grants.action("install", validator));
    await f.deactivate();
    expect(await counters(wallet)).toEqual([6n, 2n]);
    await f.reactivate();
    expect(await counters(wallet)).toEqual([7n, 3n]);
    expect(await grants.installed(validator)).toBe(false);
    await f.profile();
  }
});

for (const restored of [false, true]) {
  it(`requires 3-of-3 recovery ${restored ? "after" : "before"} restoration`, async () => {
    const { adapted: f, validator } = setup;
    const { wallet, safe, grants } = f;
    await f.activate();
    await safe.native(await grants.action("install", validator));
    const [revision, , , id, , , codeHash] = await grants.state(validator);
    await safe.native({
      to: wallet,
      data: encodeFunctionData({
        abi,
        functionName: "changeThreshold",
        args: [3n],
      }),
    });
    await expect(f.version()).rejects.toThrow();
    if (restored) await f.restore();
    // The supported flows use the original two administrators and must
    // stop on a failed reset. The raw restoration still works at 3-of-3.
    await expect(restored ? f.reactivate() : f.deactivate()).rejects.toThrow(
      rejected,
    );
    expect(await f.singleton()).toBe(
      getAddress(restored ? safe.singleton : f.replacement),
    );
    expect(await counters(wallet)).toEqual([1n, 0n]);
    const revoke = { revision, id, codeHash };
    await expect(
      safe.native(await grants.action("revoke", validator, revoke)),
    ).rejects.toThrow(rejected);
    expect(await counters(wallet)).toEqual([1n, 0n]);
    await safe.native(
      await grants.action("revoke", validator, {
        ...revoke,
        signers: safe.owners,
      }),
    );
    await expect(
      safe.native(await grants.action("reset", zeroAddress, { revision: 2n })),
    ).rejects.toThrow(rejected);
    expect(await counters(wallet)).toEqual([2n, 0n]);
    await safe.native(
      await grants.action("reset", zeroAddress, {
        revision: 2n,
        signers: safe.owners,
      }),
    );
    expect(await counters(wallet)).toEqual([3n, 1n]);
    if (!restored) await f.restore();
  });
}

it("keeps owner and K1 payments separate from grants", async () => {
  const { validator, profiles, plain, protectedSafe } = setup;
  const { hook } = await setup.protect();
  const eight = Array.from({ length: 4 }, () => transfers()).flat();
  for (const f of profiles) {
    const { safe, wallet, grants } = f;
    await f.activate();
    await safe.native(await grants.action("install", validator));
    const state = await grants.state(validator);
    const payment = transfers()[0];
    const balance = () => f.client.getBalance({ address: payment.to });
    const before = await balance();
    await safe.native(payment);
    expect(await balance()).toBe(before + payment.value);
    for (const route of ["owners", "validator"] as const) {
      if (f === plain && route === "validator") continue;
      const request =
        f === protectedSafe
          ? await protectedRequest(f, route, eight)
          : await f.request(route, eight);
      const { result } = await f.check(request, true);
      const prefix =
        result.gasUsed +
        100n +
        request.frames
          .filter((frame) => frame.mode === 3)
          .reduce((total, frame) => total + frame.limits.execution, 0n);
      console.info(
        `Grant Safe ${f === plain ? "plain" : f === protectedSafe ? "protected" : "adapted"} ${route} eight-payment prefix`,
        prefix,
      );
      expect(prefix).toBeLessThanOrEqual(100000n);
      if (f === plain) continue;
      const [signed] = await safe.sign([transfers()], route);
      const receipt = await safe.handleOps([signed]);
      expect(
        operationResult(receipt, safe.entryPoint, wallet, signed.userOpHash)
          .success,
      ).toBe(true);
      assertNativeCalls(wallet, receipt.logs, true);
      if (f === protectedSafe)
        expect(
          parseEventLogs({
            abi: hookAbi,
            logs: receipt.logs.filter(
              (log) => getAddress(log.address) === getAddress(hook),
            ),
          }).map((e) => e.eventName),
        ).toEqual(["Pre", "Post"]);
    }
    expect(await grants.state(validator)).toEqual(state);
  }
});

type Trace = {
  to: Address;
  type: string;
  input: Hex;
  output?: Hex;
  calls?: Trace[];
};
const traced = async (hash: Hex) =>
  (await setup.client.transport.request({
    method: "debug_traceTransaction",
    params: [hash, { tracer: "callTracer" }],
  })) as Trace;
function flatten(t: Trace): Trace[] {
  return [t, ...(t.calls ?? []).flatMap(flatten)];
}

it("validates K1 UserOperations but rejects K1-only management by CALL and DELEGATECALL", async () => {
  const { adapted, protectedSafe, validator } = setup;
  const { guard } = await setup.protect();
  for (const f of [adapted, protectedSafe]) {
    await f.activate();
    const { wallet, safe, grants } = f;
    const k1 = await grants.action("install", validator, {
      signers: [safe.validatorSigner],
    });
    const [signed] = await safe.sign(
      [[{ to: k1.to, data: k1.data }]],
      "validator",
    );
    const receipt = await safe.handleOps([signed]);
    expect(receipt.status).toBe("success");
    expect(
      operationResult(receipt, safe.entryPoint, wallet, signed.userOpHash)
        .success,
    ).toBe(false);
    expect(await counters(wallet)).toEqual([0n, 0n]);
    const delegated = await k1Delegate(f, k1);
    const calls = flatten(await traced(delegated.transactionHash));
    const managerCalls = (trace: Trace[]) =>
      trace.filter((t) => getAddress(t.to) === f.manager);
    expect(await counters(wallet)).toEqual([0n, 0n]);
    if (f === protectedSafe) {
      const denied = (trace: Trace[]) => {
        expect(managerCalls(trace)).toHaveLength(0);
        expect(
          trace.some(
            (t) =>
              getAddress(t.to) === getAddress(guard) &&
              t.output?.startsWith(
                toFunctionSelector("PolicyReverted(address,bytes)"),
              ),
          ),
        ).toBe(true);
      };
      denied(calls);
      // Keep the entire threshold approval valid. The module path alone must fail.
      const valid = await grants.action("install", validator);
      const blocked = await k1Delegate(f, valid);
      denied(flatten(await traced(blocked.transactionHash)));
      expect(await counters(wallet)).toEqual([0n, 0n]);
      await safe.native(valid);
      expect(await counters(wallet)).toEqual([1n, 0n]);
    } else {
      expect(managerCalls(calls)).toMatchObject([
        {
          type: "DELEGATECALL",
          input: k1.data,
          output: toFunctionSelector("Denied()"),
        },
      ]);
    }
  }
});

it("direct K1 callbacks cannot create, replace or erase a grant", async () => {
  const { adapted: f, validator } = setup;
  const { wallet, safe, grants } = f;
  const callbacks = parseAbi([
    "function onGrantInstallV1(bytes32,bytes,bytes)",
    "function onGrantRevokeV1(bytes32,bytes,bytes)",
    "event Callback(address indexed wallet,bytes32 indexed id,bool installing)",
  ]);
  await f.activate();
  for (const stage of ["absent", "active", "revoked"] as const) {
    if (stage !== "absent")
      await safe.native(
        await grants.action(
          stage === "active" ? "install" : "revoke",
          validator,
        ),
      );
    const state = await grants.state(validator);
    for (const functionName of [
      "onGrantInstallV1",
      "onGrantRevokeV1",
    ] as const) {
      const data = encodeFunctionData({
        abi: callbacks,
        functionName,
        args: [state[3], "0x", padHex(safe.validatorSigner.address)],
      });
      const [signed] = await safe.sign(
        [[{ to: validator, data }]],
        "validator",
      );
      const receipt = await safe.handleOps([signed]);
      expect(
        operationResult(receipt, safe.entryPoint, wallet, signed.userOpHash)
          .success,
      ).toBe(true);
      expect(
        parseEventLogs({
          abi: callbacks,
          logs: receipt.logs,
          eventName: "Callback",
        }).map((l) => l.args.wallet),
      ).toEqual([getAddress(wallet)]);
      expect(await grants.state(validator)).toEqual(state);
    }
    expect(await (await grants.select(validator, safe.owners[0]))()).toBe(
      stage === "active",
    );
    expect(await (await grants.select(validator, safe.validatorSigner))()).toBe(
      false,
    );
  }
});

it("the default guard denies management and still permits restoration", async () => {
  const { protectedSafe: f, validator, client } = setup;
  await installProtection(node, f);
  await f.activate();
  await expect(
    f.safe.native(await f.grants.action("install", validator)),
  ).rejects.toThrow(rejected);
  const [hash] = (await client.getBlock()).transactions;
  expect((await traced(hash)).output?.slice(0, 10)).toBe(
    toFunctionSelector("AccessDenied(address)"),
  );
  expect(await counters(f.wallet)).toEqual([0n, 0n]);
  await f.restore();
});

it("limits the owner rule and keeps both guards and the hook through recovery", async () => {
  const { protectedSafe: f, validator, client } = setup;
  const { safe, grants, wallet, manager } = f;
  const { guard, hook } = await setup.protect();
  const controls = async () => {
    for (const name of [
      "guard_manager.guard.address",
      "module_manager.module_guard.address",
    ])
      expect(await word(wallet, keccak256(toHex(name)))).toBe(BigInt(guard));
    expect(
      await client.readContract({ ...f.target, functionName: "getActiveHook" }),
    ).toBe(getAddress(hook));
  };
  await f.activate();
  await controls();
  const valid = await grants.action("install", validator);
  const denied = async (
    action: Parameters<typeof safe.native>[0],
    reason = "PolicyReverted(address,bytes)",
  ) => {
    await expect(safe.native(action)).rejects.toThrow(rejected);
    const [hash] = (await client.getBlock()).transactions;
    expect((await traced(hash)).output?.slice(0, 10)).toBe(
      toFunctionSelector(reason),
    );
    expect(await counters(wallet)).toEqual([0n, 0n]);
  };
  await denied({ ...valid, value: 1n });
  await denied({ ...valid, data: concatHex([valid.data, "0x00"]) });
  await denied({ ...valid, data: "0xffffffff" }, "AccessDenied(address)");
  await denied({ ...valid, operation: 0 }, "AccessDenied(address)");
  const runtime = (await client.getCode({ address: manager }))!;
  await f.anvil.setCode({
    address: manager,
    bytecode: concatHex([runtime, "0x00"]),
  });
  await denied(valid);
  await f.anvil.setCode({ address: manager, bytecode: runtime });
  await safe.native(valid);
  await controls();
  await f.anvil.setCode({ address: validator, bytecode: "0x" });
  await f.anvil.setCode({ address: hook, bytecode: "0x00" });
  await expect(f.version()).rejects.toThrow();
  await f.restore();
  await safe.native(
    await grants.action("reset", zeroAddress, { revision: 1n }),
  );
  expect(await counters(wallet)).toEqual([2n, 1n]);
  await controls();
});

it("rejects conflicts on each payment and grant selector", async () => {
  const { adapted: f, validator } = setup;
  const { safe, wallet } = f;
  const handler = padHex("0x9876", { size: 20 });
  await f.anvil.setCode({
    address: handler,
    bytecode: "0x36602414600e57305f5260205ff35b60015f5260205ff3",
  });
  for (const selector of [...selectors, ...grantSelectors]) {
    const snapshot = await f.anvil.snapshot();
    const data = encodeFunctionData({
      abi,
      functionName: "installModule",
      args: [
        3n,
        handler,
        encodeAbiParameters(parseAbiParameters("bytes4,bytes1,bytes"), [
          selector,
          "0x00",
          "0x",
        ]),
      ],
    });
    await safe.native({ to: wallet, data });
    await expect(safe.native(f.swap("activate"))).rejects.toThrow(rejected);
    expect(await f.singleton()).toBe(getAddress(safe.singleton));
    await f.anvil.revert({ id: snapshot });
    const activated = await f.anvil.snapshot();
    await f.activate();
    const valid = await f.grants.action("install", validator);
    await safe.native({ to: wallet, data });
    await expect(f.version()).rejects.toThrow();
    await expect(safe.native(valid)).rejects.toThrow(rejected);
    expect(await counters(wallet)).toEqual([0n, 0n]);
    await f.restore();
    await f.anvil.revert({ id: activated });
  }
});

it("preserves Safe7579 ERC-1271 threshold checks with an active grant", async () => {
  const { adapted, protectedSafe, validator } = setup;
  await setup.protect();
  for (const f of [adapted, protectedSafe]) {
    const { safe, wallet, grants } = f;
    await f.activate();
    await safe.native(await grants.action("install", validator));
    const hash = keccak256("0x1234");
    const digest = hashTypedData({
      domain: { chainId: 31337, verifyingContract: wallet },
      types: { SafeMessage: [{ name: "message", type: "bytes" }] },
      primaryType: "SafeMessage",
      message: { message: hash },
    });
    const signatures = await Promise.all(
      safe.owners
        .slice(0, 2)
        .sort((a, b) => (BigInt(a.address) < BigInt(b.address) ? -1 : 1))
        .map((owner) => owner.sign({ hash: digest })),
    );
    const validate = (n: number) =>
      f.client.readContract({
        ...f.target,
        functionName: "isValidSignature",
        args: [hash, concatHex([zeroAddress, ...signatures.slice(0, n)])],
      });
    expect(await validate(2)).toBe("0x1626ba7e");
    await expect(validate(1)).rejects.toThrow();
  }
});
