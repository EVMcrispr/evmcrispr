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
  createPublicClient,
  createTestClient,
  createWalletClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  getContractAddress,
  type Hex,
  http,
  keccak256,
  padHex,
  parseAbi,
  parseAbiParameters,
  parseEventLogs,
  sliceHex,
  type TransactionReceipt,
  toFunctionSelector,
  toHex,
  zeroAddress,
  zeroHash,
} from "viem";
import { deploySafe7579 } from "../../../../packages/test-utils/src/onchain/safe7579";
import { fixtureOwner } from "../../../../packages/test-utils/src/onchain/smart-account";
import { compileGrant } from "../../scripts/compile-grants";
import {
  generationSlot,
  grantKit,
  grantPins,
  grantRoot,
  managerAbi,
  revisionSlot,
} from "./grants";
import { abi as safeAbi } from "./safe-fork";

const name = keccak256(toHex("evmcrispr.frames.validators.v1"));
const root = BigInt(keccak256(toHex(BigInt(name) - 1n, { size: 32 }))) & ~255n;
const slot = (offset: bigint) => toHex(root + offset, { size: 32 });
const events = parseAbi([
  "event GrantInstalled(address indexed validator,bytes32 indexed id,uint256 revision)",
  "event GrantRevoked(address indexed validator,bytes32 indexed id,uint256 revision,bool cleaned)",
  "event GrantsReset(uint256 revision,uint256 generation)",
  "event Callback(address indexed wallet,bytes32 indexed id,bool installing)",
  "event Nested(bool success)",
]);
const context = "0x0001ff";
const empty = (revision = 0n, generation = 0n) =>
  [
    revision,
    generation,
    false,
    zeroHash,
    zeroHash,
    zeroHash,
    zeroHash,
  ] as const;

async function setup(node: LocalNode) {
  const transport = http(node.url);
  const anvil = createTestClient({ transport, mode: "anvil" });
  const client = createPublicClient({ transport, pollingInterval: 10 });
  expect(await client.getChainId()).toBe(31337);
  const owner = createWalletClient({ transport, account: fixtureOwner });
  const safe = await deploySafe7579(client, owner, { missing: "plain" });
  const peer = await deploySafe7579(client, owner, {
    shared: safe,
    missing: "plain",
  });
  const mined = async (hash: Hex) => {
    const receipt = await client.waitForTransactionReceipt({ hash });
    expect(receipt.status).toBe("success");
    return receipt;
  };
  const deploy = async (name: string, args: unknown[] = []) => {
    const artifact = compileGrant(name, name === "GrantSafeFrames");
    const receipt = await mined(
      await owner.deployContract({ ...artifact, chain: null, args }),
    );
    return getAddress(receipt.contractAddress!);
  };
  const nonce = await client.getTransactionCount({
    address: fixtureOwner.address,
  });
  const predicted = getContractAddress({
    from: fixtureOwner.address,
    nonce: BigInt(nonce + 1),
  });
  const extension = await deploy("GrantSafeFrames", [
    safe.singleton,
    zeroAddress,
    zeroAddress,
    0,
    predicted,
  ]);
  const manager = await deploy("FrameGrantManager", [
    2,
    safe.singleton,
    zeroAddress,
    extension,
    zeroAddress,
  ]);
  expect(manager).toBe(predicted);
  // Only fixture setup. The Safe integration suite covers the signed migration.
  for (const { address } of [safe, peer])
    await anvil.setStorageAt({
      address,
      index: zeroHash,
      value: padHex(extension),
    });
  const wallet = safe.address;
  const owners = safe.owners.slice(0, 2);
  const pins = await grantPins(client, extension, safe.singleton, manager);
  const kit = grantKit(client, wallet, 2, manager, owners, pins);
  const other = grantKit(client, peer.address, 2, manager, owners, pins);
  const a = await deploy("GrantValidator");
  const b = await deploy("GrantValidator");
  const mode = async (value: number) =>
    mined(
      await owner.writeContract({
        chain: null,
        address: a,
        abi: compileGrant("GrantValidator").abi,
        functionName: "setMode",
        args: [value],
      }),
    );
  const header = async () =>
    Promise.all(
      [0n, 1n, 2n, 3n].map(async (offset) =>
        BigInt(
          (await client.getStorageAt({
            address: wallet,
            slot: slot(offset),
          })) ?? zeroHash,
        ),
      ),
    );
  const reject = async (action: Parameters<typeof safe.native>[0]) => {
    await expect(safe.native(action)).rejects.toThrow(
      "Fixture transaction reverted",
    );
  };
  return {
    anvil,
    client,
    safe,
    peer,
    wallet,
    owners,
    manager,
    kit,
    pins,
    other,
    a,
    b,
    mode,
    deploy,
    header,
    reject,
  };
}
let node: LocalNode;
let fixture: Awaited<ReturnType<typeof setup>>;
let checkpoint: Hex;
beforeAll(async () => {
  node = await startNode(["--chain-id", "31337"]);
  fixture = await setup(node);
}, 60_000);
beforeEach(async () => {
  checkpoint = await fixture.anvil.snapshot();
});
afterEach(async () => {
  await fixture.anvil.revert({ id: checkpoint });
});
afterAll(() => node?.kill());

function event(
  receipt: TransactionReceipt,
  eventName: (typeof events)[number]["name"],
  address: Address,
) {
  const logs = parseEventLogs({ abi: events, logs: receipt.logs, eventName });
  expect(logs).toHaveLength(1);
  expect(getAddress(logs[0].address)).toBe(getAddress(address));
  return logs[0].args;
}

it("refuses version, mode and noncanonical discovery answers when rechecking a signed selection", async () => {
  const { client, wallet, manager, owners, a, kit, safe } = fixture;
  await safe.native(await kit.action("install", a));
  let override: ((call: Hex, response: Hex) => Hex) | undefined;
  const witness = createPublicClient({
    transport: custom({
      async request(req) {
        const result = await client.request(req);
        return req.method === "eth_call" && override
          ? override(req.params[0].data, result as Hex)
          : result;
      },
    }),
  });
  const selected = await grantKit(
    witness,
    wallet,
    2,
    manager,
    owners,
    fixture.pins,
  ).select(a, owners[0]);
  expect(await selected()).toBe(true);
  for (const [name, answer] of [
    ["frameConfigVersion()", padHex("0x02")],
    ["executionRoute()", padHex("0x01")],
    ["supportsFrameMode(bytes32)", zeroHash],
    ["frameConfigVersion()", "0x01"],
    ["isFrameValidatorInstalled(address,bytes)", undefined],
    ["frameValidatorState(address)", undefined],
  ] as const) {
    override = (call, result) =>
      call.startsWith(toFunctionSelector(name))
        ? (answer ?? concatHex([result, zeroHash]))
        : result;
    expect(await selected()).toBe(false);
  }
});

it("uses the ERC-7201 root and leaves the namespace untouched on invalid headers", async () => {
  const { a, kit, wallet, anvil, reject, header } = fixture;
  expect(slot(0n)).toBe(grantRoot);
  expect(revisionSlot).toBe(slot(1n));
  expect(generationSlot).toBe(slot(2n));
  expect(await header()).toEqual([0n, 0n, 0n, 0n]);
  expect(await kit.state(a)).toEqual(empty());
  for (const words of [
    [2n, 1n, 0n, 0n],
    [0n, 1n, 0n, 0n],
    [1n, 0n, 0n, 0n],
    [1n, 1n, 2n, 0n],
    [1n, 1n, 0n, 1n],
  ]) {
    for (const [index, word] of words.entries())
      await anvil.setStorageAt({
        address: wallet,
        index: slot(BigInt(index)),
        value: toHex(word, { size: 32 }),
      });
    await expect(kit.state(a)).rejects.toThrow();
    await expect(kit.installed(a)).rejects.toThrow();
    await reject(
      await kit.action("reset", zeroAddress, { revision: words[1] }),
    );
    expect(await header()).toEqual(words);
  }
});

it("isolates grants by wallet and invalidates selections on every revision at one native nonce", async () => {
  const {
    safe,
    peer,
    kit,
    other,
    wallet,
    client,
    owners: [signer, wrong],
    a,
    b,
    reject,
    header,
  } = fixture;
  const nonce = () => client.getTransactionCount({ address: wallet });
  const original = await nonce();
  const codeHash = keccak256((await client.getCode({ address: a }))!);
  const install = await kit.action("install", a, { context });
  await expect(peer.native(install)).rejects.toThrow(
    "Fixture transaction reverted",
  );
  expect(await other.state(a)).toEqual(empty());
  const receipt = await safe.native(install);
  const grantId = (revision: bigint, generation: bigint) =>
    keccak256(
      encodeAbiParameters(
        parseAbiParameters(
          "uint256,address,uint8,address,bytes32,bytes32,uint256,uint256",
        ),
        [
          31337n,
          wallet,
          2,
          a,
          keccak256(context),
          keccak256(padHex(signer.address)),
          generation,
          revision,
        ],
      ),
    );
  const id = grantId(1n, 0n);
  const fields = [
    id,
    keccak256(context),
    keccak256(padHex(signer.address)),
    codeHash,
  ] as const;
  expect(await kit.state(a)).toEqual([1n, 0n, true, ...fields]);
  expect(await header()).toEqual([1n, 1n, 0n, 0n]);
  expect(event(receipt, "GrantInstalled", wallet)).toEqual({
    validator: a,
    id,
    revision: 1n,
  });
  expect(event(receipt, "Callback", a)).toEqual({
    wallet: getAddress(wallet),
    id,
    installing: true,
  });
  expect(await kit.installed(a, context)).toBe(true);
  expect(await kit.installed(a, "0x01ff")).toBe(false);
  expect(await other.state(a)).toEqual(empty());
  await peer.native(await other.action("install", a, { context }));
  expect((await other.state(a))[3]).not.toBe(id);
  const select = () => kit.select(a, signer, context);
  const first = await select();
  expect(await first()).toBe(true);
  expect(await (await kit.select(a, wrong, context))()).toBe(false);
  const mismatch = { address: signer.address, sign: wrong.sign };
  expect(await (await kit.select(a, mismatch, context))()).toBe(false);
  expect(await (await kit.select(a, signer, "0x01ff"))()).toBe(false);
  const stale = await kit.action("revoke", a, { context });
  await safe.native(await kit.action("install", b));
  expect(await kit.state(a)).toEqual([2n, 0n, true, ...fields]);
  expect(await kit.installed(b)).toBe(true);
  expect(await first()).toBe(false);
  const second = await select();
  expect(await second()).toBe(true);
  await reject(stale);
  await reject(await kit.action("install", a, { context: "0x99" }));
  await reject(
    await kit.action("revoke", a, { context, id: (await kit.state(b))[3] }),
  );
  await reject(await kit.action("revoke", a, { context, codeHash: zeroHash }));
  await reject(await kit.action("revoke", a, { context: "0x01ff" }));
  expect(await kit.state(a)).toEqual([2n, 0n, true, ...fields]);
  const revoked = await safe.native(await kit.action("revoke", a, { context }));
  expect(event(revoked, "GrantRevoked", wallet)).toEqual({
    validator: a,
    id,
    revision: 3n,
    cleaned: true,
  });
  expect(event(revoked, "Callback", a)).toEqual({
    wallet: getAddress(wallet),
    id,
    installing: false,
  });
  expect(await kit.state(a)).toEqual(empty(3n));
  expect(await second()).toBe(false);
  await safe.native(await kit.action("install", a, { context }));
  expect((await kit.state(a))[3]).toBe(grantId(4n, 0n));
  expect(await second()).toBe(false);
  const third = await select();
  expect(await third()).toBe(true);
  for (const generation of [1n, 2n]) {
    const revision = generation + 4n;
    const reset = await safe.native(await kit.action("reset"));
    expect(event(reset, "GrantsReset", wallet)).toEqual({
      revision,
      generation,
    });
    expect(
      parseEventLogs({ abi: events, logs: reset.logs, eventName: "Callback" }),
    ).toHaveLength(0);
    expect(await header()).toEqual([1n, revision, generation, 0n]);
    for (const address of [a, b])
      expect(await kit.state(address)).toEqual(empty(revision, generation));
    expect(await third()).toBe(false);
  }
  await safe.native(await kit.action("install", a, { context }));
  expect(await third()).toBe(false);
  expect((await kit.state(a))[3]).toBe(grantId(7n, 2n));
  expect(await (await select())()).toBe(true);
  expect(await other.installed(a, context)).toBe(true);
  expect(await nonce()).toBe(original);
});

it("reads the profile from the wallet record and rejects an earlier native nonce", async () => {
  const { a, safe, wallet, kit, anvil, client, owners } = fixture;
  await safe.native(await kit.action("install", a));
  const pending = await kit.select(a, owners[0]);
  const nonce = await client.getTransactionCount({ address: wallet });
  await anvil.setNonce({ address: wallet, nonce: nonce + 1 });
  expect(await pending()).toBe(false);
  const fresh = await kit.select(a, owners[0]);
  expect(await fresh()).toBe(true);
  const base = keccak256(
    encodeAbiParameters(parseAbiParameters("address,bytes32"), [a, slot(4n)]),
  );
  const index = toHex(BigInt(base) + 5n, { size: 32 });
  expect(await client.getStorageAt({ address: wallet, slot: index })).toBe(
    padHex("0x02"),
  );
  await anvil.setStorageAt({ address: wallet, index, value: padHex("0x03") });
  expect(await kit.installed(a)).toBe(false);
  expect(await fresh()).toBe(false);
});

it("requires a canonical, current threshold approval for the exact change", async () => {
  const { a, b, safe, wallet, owners, manager, kit, client, reject, header } =
    fixture;
  const [first, second] = owners;
  const install = await kit.action("install", a, { context });
  const [change, , data, signatures] = decodeFunctionData({
    abi: managerAbi,
    data: install.data,
  }).args;
  const altered = (args: readonly [typeof change, Hex, Hex, Hex]) => ({
    ...install,
    data: encodeFunctionData({ abi: managerAbi, functionName: "manage", args }),
  });
  const wrongProfile = grantKit(
    client,
    wallet,
    3,
    manager,
    owners,
    fixture.pins,
  );
  const wrongHelper = grantKit(
    client,
    wallet,
    2,
    b,
    owners,
    await grantPins(client, fixture.pins.extension, safe.singleton, b),
  );
  for (const action of [
    { ...install, operation: 0 as const },
    { ...install, data: concatHex([install.data, "0x00"]) },
    await kit.action("install", a, { signers: [first] }),
    await kit.action("install", a, { signers: [first, first] }),
    await kit.action("install", a, { signers: safe.owners }),
    await kit.action("install", a, { signers: [first, safe.validatorSigner] }),
    await kit.action("install", a, { expiry: 1n }),
    await kit.action("install", a, { id: padHex("0x01") }),
    await kit.action("install", a, { codeHash: zeroHash }),
    await kit.action("install", second.address),
    await kit.action("reset", a),
    await kit.action("reset", zeroAddress, { context }),
    await kit.action("reset", zeroAddress, { data }),
    await wrongProfile.action("install", a),
    { ...(await wrongHelper.action("install", a)), to: manager },
    altered([{ ...change, action: 2 }, context, data, signatures]),
    altered([{ ...change, validator: b }, context, data, signatures]),
    altered([
      { ...change, expiry: change.expiry + 1n },
      context,
      data,
      signatures,
    ]),
    altered([change, "0x00ff", data, signatures]),
    altered([change, context, padHex(second.address), signatures]),
    altered([
      change,
      context,
      data,
      concatHex([sliceHex(signatures, 65), sliceHex(signatures, 0, 65)]),
    ]),
  ]) {
    await reject(action);
    expect(await header()).toEqual([0n, 0n, 0n, 0n]);
  }
  await safe.native(install);
  expect(await (await kit.select(a, first, context))()).toBe(true);
  for (const invalid of [wrongProfile, wrongHelper])
    expect(await (await invalid.select(a, first, context))()).toBe(false);
});

it("derives the selection signer from the original validator configuration", async () => {
  const {
    kit,
    a,
    safe,
    owners: [first, second],
  } = fixture;
  const data = padHex(second.address);
  await safe.native(await kit.action("install", a, { data }));
  expect(await (await kit.select(a, second))()).toBe(false);
  expect(await (await kit.select(a, second, "0x", data))()).toBe(true);
  expect(await (await kit.select(a, first, "0x", data))()).toBe(false);
  expect(
    await (await kit.select(a, second, "0x", padHex(first.address)))(),
  ).toBe(false);
});

it("replaces administrators immediately while keeping the configured signer until revocation", async () => {
  const { a, safe, wallet, kit, reject } = fixture;
  const [former, second, third] = safe.owners;
  await safe.native(await kit.action("install", a));
  const pending = await kit.action("revoke", a);
  const selected = await kit.select(a, former);
  await safe.native({
    to: wallet,
    data: encodeFunctionData({
      abi: safeAbi,
      functionName: "swapOwner",
      args: [
        padHex("0x01", { size: 20 }),
        former.address,
        safe.validatorSigner.address,
      ],
    }),
  });
  await reject(pending);
  expect(await selected()).toBe(true);
  await safe.native(
    await kit.action("revoke", a, { signers: [second, third] }),
  );
  expect(await selected()).toBe(false);
  expect(await kit.state(a)).toEqual(empty(2n));
});

it("ignores direct validator calls even from the wallet with a different signer", async () => {
  const {
    a,
    kit,
    safe,
    wallet,
    owners: [first, second],
  } = fixture;
  const callbacks = async () => {
    const before = await kit.state(a);
    for (const functionName of ["onGrantInstallV1", "onGrantRevokeV1"]) {
      const receipt = await safe.native({
        to: a,
        data: encodeFunctionData({
          abi: compileGrant("GrantValidator").abi,
          functionName,
          args: [before[3], context, padHex(second.address)],
        }),
      });
      expect(event(receipt, "Callback", a)).toEqual({
        wallet: getAddress(wallet),
        id: before[3],
        installing: functionName === "onGrantInstallV1",
      });
      expect(await kit.state(a)).toEqual(before);
    }
  };
  await callbacks();
  await safe.native(await kit.action("install", a, { context }));
  const selected = await kit.select(a, first, context);
  await callbacks();
  expect(await selected()).toBe(true);
  expect(await (await kit.select(a, second, context))()).toBe(false);
  await safe.native(await kit.action("revoke", a, { context }));
  await callbacks();
  expect(await selected()).toBe(false);
});

it("rolls back failed initialization and retires grants even if cleanup reverts or runs out of gas", async () => {
  const { kit, safe, a, mode, header, reject, wallet } = fixture;
  const install = await kit.action("install", a);
  for (const failure of [1, 2, 6]) {
    await mode(failure);
    await reject(install);
    expect(await header()).toEqual([0n, 0n, 0n, 0n]);
    expect(await kit.state(a)).toEqual(empty());
  }
  let revision = 0n;
  for (const failure of [3, 5]) {
    await mode(4);
    await safe.native(await kit.action("install", a));
    const id = (await kit.state(a))[3];
    expect(await kit.installed(a)).toBe(true);
    await mode(failure);
    const receipt = await safe.native(await kit.action("revoke", a));
    revision += 2n;
    expect(event(receipt, "GrantRevoked", wallet)).toEqual({
      validator: a,
      id,
      revision,
      cleaned: false,
    });
    expect(await kit.state(a)).toEqual(empty(revision));
  }
});

it("rechecks the extension and writer runtimes even if their answers are unchanged", async () => {
  const { a, safe, wallet, kit, client, anvil, owners, manager } = fixture;
  await safe.native(await kit.action("install", a));
  const selected = await kit.select(a, owners[0]);
  const extension = sliceHex(
    (await client.getStorageAt({ address: wallet, slot: zeroHash }))!,
    12,
  );
  for (const address of [manager, extension]) {
    const bytecode = (await client.getCode({ address }))!;
    expect(await selected()).toBe(true);
    await anvil.setCode({ address, bytecode: concatHex([bytecode, "0x00"]) });
    expect(await selected()).toBe(false);
    await expect(kit.select(a, owners[0])).rejects.toThrow(
      "Unexpected grant deployment",
    );
    await expect(kit.action("install", a)).rejects.toThrow(
      "Unexpected grant deployment",
    );
    await anvil.setCode({ address, bytecode });
  }
});

it("retains the grant for revocation when validator code changes or disappears", async () => {
  const { a, safe, wallet, kit, client, anvil, reject, owners } = fixture;
  const bytecode = (await client.getCode({ address: a }))!;
  // Appending an unreachable byte preserves callback behavior under a new code hash.
  for (const replacement of [concatHex([bytecode, "0x00"]), "0x"] as const) {
    await safe.native(await kit.action("install", a));
    const selected = await kit.select(a, owners[0]);
    const state = await kit.state(a);
    expect(await selected()).toBe(true);
    await anvil.setCode({ address: a, bytecode: replacement });
    expect(await kit.state(a)).toEqual([
      state[0],
      state[1],
      false,
      state[3],
      state[4],
      state[5],
      state[6],
    ]);
    expect(await kit.installed(a)).toBe(false);
    expect(await selected()).toBe(false);
    await reject(await kit.action("install", a));
    const receipt = await safe.native(await kit.action("revoke", a));
    expect(event(receipt, "GrantRevoked", wallet)).toEqual({
      validator: a,
      id: state[3],
      revision: state[0] + 1n,
      cleaned: false,
    });
    expect(
      parseEventLogs({
        abi: events,
        logs: receipt.logs,
        eventName: "Callback",
      }),
    ).toHaveLength(0);
    await anvil.setCode({ address: a, bytecode });
    expect(await kit.state(a)).toEqual(empty(state[0] + 1n));
    expect(await selected()).toBe(false);
  }
  await safe.native(await kit.action("install", a));
  expect(await kit.installed(a)).toBe(true);
});

// Record the Safe's exact signatures at the next nonce and prove that the
// nested transaction works outside the install callback.
async function nested(action: Parameters<typeof fixture.safe.native>[0]) {
  const { anvil, safe, client } = fixture;
  const id = await anvil.snapshot();
  try {
    await safe.native({ to: fixtureOwner.address });
    const receipt = await safe.native(action);
    return (await client.getTransaction({ hash: receipt.transactionHash }))
      .input;
  } finally {
    await anvil.revert({ id });
  }
}

it("blocks both grant queries and an independently approved nested reset during initialization", async () => {
  const { kit, wallet, safe, deploy, header } = fixture;
  const validator = await deploy("GrantHarness");
  const context = await nested(await kit.action("reset"));
  const receipt = await safe.native(
    await kit.action("install", validator, { context }),
  );
  expect(event(receipt, "Nested", validator)).toEqual({ success: false });
  expect(await header()).toEqual([1n, 1n, 0n, 0n]);
  expect(await kit.installed(validator, context)).toBe(true);
  expect(event(receipt, "GrantInstalled", wallet)).toMatchObject({
    validator,
    revision: 1n,
  });
});

it("rechecks the administrator threshold after the callback before publishing a grant", async () => {
  const { kit, wallet, deploy, header, reject, client } = fixture;
  const validator = await deploy("GrantHarness");
  const context = await nested({
    to: wallet,
    data: encodeFunctionData({
      abi: safeAbi,
      functionName: "changeThreshold",
      args: [1n],
    }),
  });
  await reject(await kit.action("install", validator, { context }));
  expect(await header()).toEqual([0n, 0n, 0n, 0n]);
  expect(
    await client.readContract({
      address: wallet,
      abi: safeAbi,
      functionName: "getThreshold",
    }),
  ).toBe(2n);
});
