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
  reviewProofFrameTransaction,
  verifyProofFrameSignatures,
} from "@evmcrispr/viem-frames";
import {
  concatHex,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  type Hex,
  hashTypedData,
  keccak256,
  padHex,
  parseAbiParameters,
  sliceHex,
  zeroAddress,
  zeroHash,
} from "viem";
import { fixtureOwner } from "../../../../packages/test-utils/src/onchain/smart-account";
import {
  checkAtomicPayments,
  checkNoDiscovery,
  checkWalletInterface,
  compareAtomicPayments,
  first,
  maxFeeWei,
  operationResult,
  second,
  transfers,
} from "./native-fork";
import {
  abi,
  type Route,
  safeVerification,
  selectors,
  setupSafe,
} from "./safe-fork";
import { context, proofSignatures, signers } from "./treasury-fork";

let node: LocalNode;
let fixture: Awaited<ReturnType<typeof setupSafe>>;
let checkpoint: Hex;
beforeAll(async () => {
  node =
    process.env.EVMCRISPR_WALLET_REPLAY === "1"
      ? await (await import("./wallet-replay")).startReplay()
      : await startNode(["--chain-id", "31337"]);
  fixture = await setupSafe(node);
});
beforeEach(async () => {
  checkpoint = await fixture.anvil.snapshot();
});
afterEach(async () => {
  await fixture.anvil.revert({ id: checkpoint });
});
afterAll(() => node?.kill());

it("Safe emits a module result log even on read-only delegation, which fails in static mode", async () => {
  const { safe, wallet } = fixture;
  const sim = await context(wallet, node.url);
  const read = encodeFunctionData({ abi, functionName: "getThreshold" });
  // Isolate the last call from the enabled Safe7579 adapter into the actual Safe.
  const call = (data: Hex, isStatic = true) =>
    sim.call({
      caller: safe.adapter,
      to: wallet,
      data,
      value: 0n,
      gas: 200000n,
      isStatic,
      observe: [0xf4, 0xa1, 0xa2],
    });
  const exec = encodeFunctionData({
    abi,
    functionName: "execTransactionFromModuleReturnData",
    args: [safe.singleton, 0n, read, 1],
  });
  const ordinary = await call(exec, false);
  expect(ordinary.success).toBe(true);
  expect(ordinary.returnData).toBe(
    encodeAbiParameters(parseAbiParameters("bool,bytes"), [
      true,
      padHex("0x02"),
    ]),
  );
  const verification = await call(exec);
  expect(verification.success).toBe(false);
  for (const result of [ordinary, verification]) {
    expect(result.steps?.map((step) => step.opcode)).toEqual([
      0xf4, 0xf4, 0xa2,
    ]);
    expect(result.steps?.at(-1)?.address).toBe(getAddress(wallet));
  }
  expect(ordinary.logs.length).toBe(1);
  expect(verification.logs.length).toBe(0);
  const simulated = await call(
    encodeFunctionData({
      abi,
      functionName: "simulateAndRevert",
      args: [safe.singleton, read],
    }),
  );
  expect(simulated.success).toBe(false);
  expect(simulated.returnData).toBe(
    concatHex([padHex("0x01"), padHex("0x20"), padHex("0x02")]),
  );
});

it("discovers protocol dispatch on active plain and adapted Safe proxies", async () => {
  for (const account of [fixture.plain, fixture]) {
    await checkNoDiscovery(node, account.wallet);
    await account.activate();
    await checkWalletInterface(node, account.wallet, 0);
    await account.restore();
    await checkNoDiscovery(node, account.wallet);
  }
});

it("approves as the Safe using two distinct current owners", async () => {
  const { request, check, activate, restore } = fixture;
  await check(await request("owners"), false);
  await activate();
  await check(await request("owners"), true);
  await check(await request("validator"), true);
  await restore();
  await check(await request("owners"), false);
});

it("requires the Safe threshold and the expected starting singleton in both directions", async () => {
  const {
    safe,
    swap,
    singleton,
    activate,
    restore,
    replacement,
    profile,
    client,
    wallet,
  } = fixture;
  const before = await client.getBalance({ address: wallet });
  const denied = async (name: "restore" | "activate", enough = true) => {
    await expect(safe.native(swap(name), enough)).rejects.toThrow(
      "Fixture transaction reverted",
    );
  };
  await denied("activate", false);
  await denied("restore");
  expect(await singleton()).toBe(getAddress(safe.singleton));
  await activate();
  await denied("restore", false);
  await denied("activate");
  expect(await singleton()).toBe(getAddress(replacement));
  await profile();
  await restore();
  await denied("restore");
  expect(await singleton()).toBe(getAddress(safe.singleton));
  await profile();
  expect(await client.getBalance({ address: wallet })).toBe(before);
});

const sentinel = padHex("0x01", { size: 20 });
const control = padHex("0xbead", { size: 20 });
async function installControl() {
  // Minimal positive isModuleType / supportsInterface response at a separate test address.
  await fixture.anvil.setCode({
    address: control,
    bytecode: "0x36602414600f5760205f5260405ff35b60015f5260205ff3",
  });
}
const configure = (data: Hex) =>
  fixture.safe.native({ to: fixture.wallet, data });
const bothDenied = async () => {
  for (const route of ["owners", "validator"] as const)
    await fixture.check(await fixture.request(route), false);
};

async function addHandler(callType: "0xfe" | "0x00", selector: Hex) {
  // Return true for isModuleType(uint256), otherwise return ADDRESS.
  await fixture.anvil.setCode({
    address: control,
    bytecode: "0x36602414600e57305f5260205ff35b60015f5260205ff3",
  });
  await configure(
    encodeFunctionData({
      abi,
      functionName: "installModule",
      args: [
        3n,
        control,
        encodeAbiParameters(parseAbiParameters("bytes4,bytes1,bytes"), [
          selector,
          callType,
          "0x",
        ]),
      ],
    }),
  );
}

for (const callType of ["0xfe", "0x00"] as const) {
  it(`exercises the installed Safe7579 fallback ${callType} through the original proxy`, async () => {
    const { wallet } = fixture;
    const [selector] = selectors;
    await addHandler(callType, selector);
    const sim = await context(wallet, node.url);
    const result = await sim.call({
      caller: padHex("0xaa", { size: 20 }),
      to: wallet,
      data: selector,
      value: 0n,
      gas: 200000n,
      isStatic: true,
      observe: [0x30, 0xfd, 0xa2],
    });
    const trace = result.steps!.map((step) => [
      step.opcode,
      getAddress(step.address),
    ]);
    expect(trace).toContainEqual([0x30, getAddress(control)]);
    if (callType === "0xfe") {
      expect(result.success).toBe(true);
      expect(result.returnData).toBe(padHex(control));
      expect(trace).toContainEqual([0xfd, getAddress(wallet)]);
    } else {
      expect(result.success).toBe(false);
      expect(trace).toContainEqual([0xa2, getAddress(wallet)]);
    }
  });
}

for (const selector of selectors) {
  it(`refuses to shadow installed fallback selector ${selector}`, async () => {
    const { client, target, swap, safe, singleton } = fixture;
    await addHandler("0x00", selector);
    expect(
      (
        await client.readContract({
          ...target,
          functionName: "getFallbackHandlerBySelector",
          args: [selector],
        })
      )[1],
    ).toBe(getAddress(control));
    await expect(safe.native(swap("activate"))).rejects.toThrow(
      "Fixture transaction reverted",
    );
    expect(await singleton()).toBe(getAddress(safe.singleton));
  });

  it(`rejects a conflicting fallback selector ${selector} after activation`, async () => {
    await fixture.activate();
    await addHandler("0x00", selector);
    await bothDenied();
    await fixture.restore();
  });
}

for (const kind of [4n, 8n, 9n]) {
  it(`refuses both routes with hook type ${kind}`, async () => {
    const { activate, client, target } = fixture;
    await activate();
    await installControl();
    const data =
      kind === 4n
        ? "0x"
        : encodeAbiParameters(parseAbiParameters("uint256,bytes"), [
            kind,
            "0x",
          ]);
    await configure(
      encodeFunctionData({
        abi,
        functionName: "installModule",
        args: [kind, control, data],
      }),
    );
    const installed =
      kind === 4n
        ? await client.readContract({
            ...target,
            functionName: "getActiveHook",
          })
        : await client.readContract({
            ...target,
            functionName: "getPrevalidationHook",
            args: [kind],
          });
    expect(installed).toBe(getAddress(control));
    await bothDenied();
  });
}

for (const functionName of ["setGuard", "setModuleGuard"] as const) {
  it(`refuses both routes after ${functionName}`, async () => {
    await fixture.activate();
    await installControl();
    await configure(encodeFunctionData({ abi, functionName, args: [control] }));
    await bothDenied();
  });
}
it("refuses direct payments with both Safe{Policies} guards installed", async () => {
  const { installPolicies, activate } = fixture;
  await activate();
  await installPolicies();
  await bothDenied();
});

for (const change of ["threshold", "handler", "module"] as const) {
  it(`rejects a changed ${change} on either route`, async () => {
    const { safe, activate } = fixture;
    await activate();
    await configure(
      change === "threshold"
        ? encodeFunctionData({
            abi,
            functionName: "changeThreshold",
            args: [3n],
          })
        : change === "handler"
          ? encodeFunctionData({
              abi,
              functionName: "setFallbackHandler",
              args: [zeroAddress],
            })
          : encodeFunctionData({
              abi,
              functionName: "disableModule",
              args: [sentinel, safe.adapter],
            }),
    );
    await bothDenied();
  });
}

it("keeps the threshold and installed K1 authorities separate", async () => {
  const { safe, check, request, activate } = fixture;
  await activate();
  const [one, two] = safe.owners;
  for (const keys of [
    [one],
    [one, one],
    [one, safe.validatorSigner],
    [one, signers[0]],
  ])
    await check(await request("owners", transfers(), keys), false);
  await check(await request("validator", transfers(), [two]), false);
  // Bind claimed addresses to proofs independently of membership.
  const valid = await request("owners");
  const [p, q, verify, ...rest] = valid.frames;
  if (verify.mode !== 1) throw Error();
  await check(
    {
      ...valid,
      frames: [
        p,
        q,
        {
          ...verify,
          data: safeVerification(zeroAddress, [
            one.address,
            safe.owners[2].address,
          ]),
        },
        ...rest,
      ],
    },
    false,
  );
});

it("checks current owners after a signed replacement", async () => {
  const { safe, check, request, activate } = fixture;
  await activate();
  await configure(
    encodeFunctionData({
      abi,
      functionName: "swapOwner",
      args: [sentinel, safe.owners[0].address, signers[0].address],
    }),
  );
  await check(await request("owners"), false);
  await check(
    await request("owners", transfers(), [signers[0], safe.owners[2]]),
    true,
  );
  await check(await request("validator"), true);
  await fixture.restore();
});

it("tracks the installed validator owner and revokes approval on uninstall", async () => {
  const { safe, check, request, activate, client, target } = fixture;
  await activate();
  const next = () => request("validator", transfers(), [signers[0]]);
  await check(await next(), false);
  await safe.native({
    to: safe.validator,
    data: encodeFunctionData({
      abi,
      functionName: "transferOwnership",
      args: [signers[0].address],
    }),
  });
  await check(await request("validator"), false);
  await check(await next(), true);
  await configure(
    encodeFunctionData({
      abi,
      functionName: "uninstallModule",
      args: [
        1n,
        safe.validator,
        encodeAbiParameters(parseAbiParameters("address,bytes"), [
          sentinel,
          "0x",
        ]),
      ],
    }),
  );
  expect(
    await client.readContract({
      ...target,
      functionName: "isModuleInstalled",
      args: [1n, safe.validator, "0x"],
    }),
  ).toBe(false);
  await check(await next(), false);
  await check(await request("owners"), true);
});

async function submit(actions: ReturnType<typeof transfers>, route: Route) {
  const { safe, wallet } = fixture;
  const signed = await safe.sign([actions], route);
  const receipt = await safe.handleOps(signed);
  expect(receipt.status).toBe("success");
  return operationResult(
    receipt,
    safe.entryPoint,
    wallet,
    signed[0].userOpHash,
  );
}

for (const route of ["owners", "validator"] as const) {
  for (const [amount, tail] of [
    [12n, false],
    [13n, false],
    [13n, true],
  ] as const) {
    it(`compares ${route} approval for 7 + ${amount} wei with signed ERC-4337${tail ? " and skips the third call" : ""}`, async () => {
      const { safe, client, activate, check, request } = fixture;
      await activate();
      const actions = transfers(amount);
      if (tail) actions.push({ to: first, value: 17n });
      const verified = await check(await request(route, actions), true);
      await compareAtomicPayments(
        verified,
        client,
        safe.entryPoint,
        () => submit(actions, route),
        amount === 12n,
      );
    });
  }
}

it("preserves native transactions, ERC-1271 and both ERC-4337 routes across migration and restoration", async () => {
  const { safe, wallet, client, target, profile, activate, restore } = fixture;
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
      .map((k) => k.sign({ hash: digest })),
  );
  const validate = (count: number) =>
    client.readContract({
      ...target,
      functionName: "isValidSignature",
      args: [hash, concatHex([zeroAddress, ...signatures.slice(0, count)])],
    });
  const ordinary = async () => {
    await profile();
    expect(await validate(2)).toBe("0x1626ba7e");
    await expect(validate(1)).rejects.toThrow();
    const before = await client.getBalance({ address: first });
    await safe.native({ to: first, value: 7n });
    for (const route of ["owners", "validator"] as const)
      expect((await submit([{ to: first, value: 7n }], route)).success).toBe(
        true,
      );
    expect(await client.getBalance({ address: first })).toBe(before + 21n);
  };
  await ordinary();
  await activate();
  await ordinary();
  await restore();
  await bothDenied();
  await ordinary();
});

it("checks canonical verification, network, nonce and fee limits", async () => {
  const { request, check, activate, wallet, replacement } = fixture;
  await activate();
  const valid = await request("validator");
  await check(valid, false, replacement);
  await check(valid, false, wallet, fixtureOwner.address);
  const [proof, verify, ...body] = valid.frames;
  if (verify.mode !== 1) throw Error();
  const payload = sliceHex(verify.data, 68);
  const wrapped = (data: Hex) =>
    encodeFunctionData({ abi, functionName: "verify", args: [data] });
  for (const change of [
    { data: concatHex([verify.data, "0x00"]) },
    { data: concatHex(["0xffffffff", sliceHex(verify.data, 4)]) },
    {
      data: concatHex([
        selectors[0],
        padHex("0x40"),
        zeroHash,
        sliceHex(verify.data, 36),
      ]),
    },
    { data: wrapped(concatHex([payload, zeroHash])) },
    {
      data: wrapped(
        concatHex([
          sliceHex(payload, 0, 32),
          padHex("0x60"),
          zeroHash,
          sliceHex(payload, 64),
        ]),
      ),
    },
    { data: safeVerification(first, [fixture.safe.validatorSigner.address]) },
    { flags: 1 as const },
  ]) {
    await check(
      { ...valid, frames: [proof, { ...verify, ...change }, ...body] },
      false,
    );
  }
  await check(
    { ...valid, fees: { ...valid.fees, maxFeeWei: maxFeeWei + 1n } },
    false,
  );
  await check(
    {
      ...valid,
      blobVersionedHashes: [padHex("0x01", { size: 32, dir: "right" })],
    },
    false,
  );
  await expect(check({ ...valid, chainId: 1n }, true)).rejects.toThrow(
    "Wrong chain",
  );
  await expect(
    check({ ...valid, nonce: valid.nonce - 1n }, true),
  ).rejects.toThrow("Stale native nonce");
  await expect(
    check({ ...valid, nonceKeys: [1n] as unknown as [] }, true),
  ).rejects.toThrow("Invalid RLP list");
});

it("limits authorization to one atomic group of positive ETH payments", async () => {
  const { request, check, activate, wallet } = fixture;
  await activate();
  const valid = await request("owners");
  const [p, q, verify, one, two] = valid.frames;
  if (one.mode !== 2) throw Error();
  for (const change of [
    { target: wallet },
    { target: zeroAddress },
    { target: null },
    { data: "0x01" as const },
    { valueWei: 0n },
    { mode: 0 as const, valueWei: 0n },
    { flags: 0 as const },
  ])
    await check(
      { ...valid, frames: [p, q, verify, { ...one, ...change }, two] },
      false,
    );
  await check({ ...valid, frames: [p, q, verify, one, two, two] }, false);
  await check(await request("owners", []), false);
  await check(await request("owners", [{ to: second, value: 1n }]), true);
  const large = Array.from({ length: 8 }, () => ({ to: second, value: 1n }));
  await check(await request("owners", [...large, large[0]]), false);
  const { plain, plainPeer, adaptedPeer } = fixture;
  for (const [name, account] of [
    ["plain", plain],
    ["plain peer", plainPeer],
    ["Safe7579", fixture],
    ["Safe7579 peer", adaptedPeer],
  ] as const) {
    if (account !== fixture) await account.activate();
    const routes: Route[] =
      account === plain || account === plainPeer
        ? ["owners"]
        : ["owners", "validator"];
    for (const route of routes) {
      const largest = await account.request(route, large);
      const prefix =
        (await account.check(largest, true)).result.gasUsed +
        100n +
        largest.frames
          .filter((f) => f.mode === 3)
          .reduce((sum, f) => sum + f.limits.execution, 0n);
      console.info(
        `${name} ${route} eight-payment verification prefix`,
        prefix,
      );
      expect(prefix).toBeLessThanOrEqual(100000n);
    }
  }
});

it("shares the Safe contracts without sharing the proxy or its native threshold", async () => {
  const { client, safe } = fixture;
  const other = fixture.adaptedPeer.safe;
  expect(other.singleton).toBe(safe.singleton);
  expect(other.adapter).toBe(safe.adapter);
  expect(other.validator).toBe(safe.validator);
  expect(other.address).not.toBe(safe.address);
  expect(other.validatorSigner.address).not.toBe(safe.validatorSigner.address);
  expect(
    await client.readContract({
      address: other.address,
      abi,
      functionName: "getThreshold",
    }),
  ).toBe(1n);
  await expect(other.native({ to: first, value: 7n }, false)).rejects.toThrow(
    "Fixture transaction reverted",
  );
  await other.native({ to: first, value: 7n });
  expect(await client.getBalance({ address: first })).toBe(7n);
});

it("uses the current threshold and restores even when three signatures are required", async () => {
  const { safe, activate, check, request, restore } = fixture;
  const change = (n: bigint) =>
    configure(
      encodeFunctionData({ abi, functionName: "changeThreshold", args: [n] }),
    );
  const one = () => request("owners", transfers(), [safe.owners[0]]);
  await activate();
  await change(1n);
  await check(await one(), true);
  await check(await request("owners"), false);
  await change(2n);
  await check(await one(), false);
  await check(await request("owners"), true);
  await change(3n);
  await bothDenied();
  await restore();
  await change(2n);
  await fixture.profile();
});
it("requires the adapter to be the only enabled Safe module", async () => {
  const { activate, restore, safe, swap } = fixture;
  await activate();
  await configure(
    encodeFunctionData({ abi, functionName: "enableModule", args: [control] }),
  );
  await bothDenied();
  // Put the expected module first. Only the pagination cursor reveals the extra entry.
  await configure(
    encodeFunctionData({
      abi,
      functionName: "disableModule",
      args: [control, safe.adapter],
    }),
  );
  await configure(
    encodeFunctionData({
      abi,
      functionName: "enableModule",
      args: [safe.adapter],
    }),
  );
  await bothDenied();
  await restore();
  await expect(safe.native(swap("activate"))).rejects.toThrow(
    "Fixture transaction reverted",
  );
});

it("refuses to migrate a wallet to the wrong profile", async () => {
  const { safe, plain, deploy, migration, replacement } = fixture;
  for (const [account, next, handler] of [
    [safe, plain.replacement, zeroAddress],
    [plain.safe, replacement, safe.adapter],
  ] as const) {
    const to = await deploy(migration, [
      account.address,
      safe.singleton,
      next,
      handler,
    ]);
    await expect(
      account.native({
        to,
        operation: 1,
        data: encodeFunctionData({ abi, functionName: "activate" }),
      }),
    ).rejects.toThrow("Fixture transaction reverted");
  }
});

it("refuses a migration helper with replacement bytecode for another configuration", async () => {
  const { safe, plain, deploy, migration, replacement } = fixture;
  for (const [account, next, handler] of [
    [safe, plain.replacement, safe.adapter],
    [plain.safe, replacement, zeroAddress],
    [safe, safe.validator, safe.adapter],
  ] as const) {
    await expect(
      deploy(migration, [account.address, safe.singleton, next, handler]),
    ).rejects.toThrow();
  }
});
it("rechecks the replacement runtime at activation after binding the migration helper", async () => {
  const { anvil, replacement, activate, safe, swap } = fixture;
  await anvil.setCode({ address: replacement, bytecode: "0x00" });
  await expect(activate()).rejects.toThrow("Incompatible Safe profile");
  await expect(safe.native(swap("activate"))).rejects.toThrow(
    "Fixture transaction reverted",
  );
});

it("preflights the full migration from the proxy before signing", async () => {
  const { plain } = fixture;
  await plain.safe.native({
    to: plain.wallet,
    data: encodeFunctionData({
      abi,
      functionName: "enableModule",
      args: [control],
    }),
  });
  await expect(plain.activate()).rejects.toThrow("Incompatible Safe profile");
});

it("rejects partial or unpinned deployment configurations", async () => {
  const { safe, deploy, verifier } = fixture;
  for (const args of [
    [safe.singleton, zeroAddress, safe.validator, 0],
    [safe.singleton, safe.adapter, zeroAddress, 0],
    [safe.singleton, safe.validator, safe.adapter, 0],
    [safe.address, zeroAddress, zeroAddress, 0],
    [safe.singleton, zeroAddress, zeroAddress, 1],
    [safe.singleton, safe.adapter, safe.validator, 2],
  ]) {
    await expect(deploy(verifier, args)).rejects.toThrow();
  }
});

for (const kind of ["plain", "adapted"] as const) {
  it(`isolates two ${kind} proxies across activation, rotation and recovery`, async () => {
    const [a, b] =
      kind === "plain"
        ? [fixture.plain, fixture.plainPeer]
        : [fixture, fixture.adaptedPeer];
    expect(a.replacement).toBe(b.replacement);
    expect(a.wallet).not.toBe(b.wallet);
    await expect(b.safe.native(a.swap("activate"))).rejects.toThrow(
      "Fixture transaction reverted",
    );
    await a.activate();
    await b.activate();
    await a.check(await a.request("owners"), true);
    await b.check(await b.request("owners"), true);
    await b.check(
      await b.request("owners", transfers(), [a.safe.owners[1]]),
      false,
    );
    await b.check(await b.request("validator"), kind === "adapted");
    await a.check(
      await a.request("validator", transfers(), [b.safe.validatorSigner]),
      false,
    );
    await a.safe.native({
      to: a.wallet,
      data: encodeFunctionData({
        abi,
        functionName: "swapOwner",
        args: [sentinel, a.safe.owners[0].address, signers[0].address],
      }),
    });
    await a.check(await a.request("owners"), false);
    await a.check(
      await a.request("owners", transfers(), [signers[0], a.safe.owners[1]]),
      true,
    );
    await b.check(await b.request("owners"), true);
    await expect(b.safe.native(a.swap("restore"))).rejects.toThrow(
      "Fixture transaction reverted",
    );
    await a.restore();
    await a.check(
      await a.request("owners", transfers(), a.safe.owners.slice(1)),
      kind === "plain" ? "unhandled" : false,
    );
    await b.check(await b.request("owners"), true);
    await b.restore();
    await b.profile();
  });
}

it("binds the shared owner's proof to the intended wallet", async () => {
  const a = fixture.plain,
    b = fixture.plainPeer;
  await a.activate();
  await b.activate();
  await a.safe.native({
    to: a.wallet,
    data: encodeFunctionData({
      abi,
      functionName: "changeThreshold",
      args: [1n],
    }),
  });
  const keys = [a.safe.owners[0]];
  const left = await a.request("owners", transfers(), keys);
  const right = await b.request("owners", transfers(), keys);
  await a.check(left, true);
  await b.check(right, true);
  const review = reviewProofFrameTransaction(left);
  const signatures = await proofSignatures(review, keys);
  await verifyProofFrameSignatures(review, signatures);
  await expect(
    verifyProofFrameSignatures(reviewProofFrameTransaction(right), signatures),
  ).rejects.toThrow("Proof signer differs from the review");
  await a.check(left, false, b.wallet);
});

it("keeps validator rotation local to each Safe7579 proxy", async () => {
  const { safe, adaptedPeer: b } = fixture;
  await fixture.activate();
  await b.activate();
  await safe.native({
    to: safe.validator,
    data: encodeFunctionData({
      abi,
      functionName: "transferOwnership",
      args: [signers[0].address],
    }),
  });
  await fixture.check(await fixture.request("validator"), false);
  await fixture.check(
    await fixture.request("validator", transfers(), [signers[0]]),
    true,
  );
  await b.check(await b.request("validator", transfers(), [signers[0]]), false);
  await b.check(await b.request("validator"), true);
});

it("keeps plain Safe payments available before, during and after activation", async () => {
  const a = fixture.plain;
  const payments = async () => {
    const before = await a.client.getBalance({ address: first });
    await a.safe.native({ to: first, value: 7n });
    expect(await a.client.getBalance({ address: first })).toBe(before + 7n);
  };
  await payments();
  await a.check(await a.request("owners"), "unhandled");
  await a.activate();
  await a.profile();
  await payments();
  await a.check(await a.request("owners"), true);
  await a.check(await a.request("validator"), false);
  await a.check(await a.request("owners"), false, a.replacement);
  await a.restore();
  await a.profile();
  await payments();
});

for (const [amount, tail] of [
  [12n, false],
  [13n, false],
  [13n, true],
] as const) {
  it(`executes plain Safe 7 + ${amount} wei${tail ? " and skips the third call" : ""}`, async () => {
    const a = fixture.plain;
    await a.activate();
    const actions = transfers(amount);
    if (tail) actions.push({ to: first, value: 17n });
    await checkAtomicPayments(
      await a.check(await a.request("owners", actions), true),
      amount === 12n,
    );
  });
}

for (const functionName of [
  "enableModule",
  "setFallbackHandler",
  "setGuard",
  "setModuleGuard",
] as const) {
  it(`blocks plain approval after ${functionName}`, async () => {
    const a = fixture.plain;
    await a.activate();
    await installControl();
    await a.safe.native({
      to: a.wallet,
      data: encodeFunctionData({ abi, functionName, args: [control] }),
    });
    await a.check(await a.request("owners"), false);
    await a.check(await a.request("validator"), false);
  });
}

if (process.env.EVMCRISPR_WALLET_REPLAY === "1")
  it("Nethermind wallet replay for Safe7579 and plain Safe", async () => {
    const { replayWallet, checkSafeSeed, exportSeed } = await import(
      "./wallet-replay"
    );
    for (const [name, account] of [
      ["safe7579", fixture],
      ["plain", fixture.plain],
    ] as const) {
      const checkpoint = await account.anvil.snapshot();
      await account.activate();
      const seed = await checkSafeSeed(node, account, name);
      await replayWallet(
        seed,
        name === "plain" ? "plain Safe owners" : "Safe7579 owners",
        (actions, keys) => account.request("owners", actions, keys),
      );
      if (name === "safe7579")
        await replayWallet(
          seed,
          "Safe7579 validator",
          (actions, keys) => account.request("validator", actions, keys),
          seed.validator,
        );
      await exportSeed(seed);
      await account.anvil.revert({ id: checkpoint });
    }
  });
