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
  type Address,
  concatHex,
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  type Hex,
  http,
  padHex,
  parseAbiParameters,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import { entryPoint07Abi } from "viem/account-abstraction";
import kernel from "../../../../packages/test-utils/src/onchain/fixtures/kernel.json";
import {
  accountExecution,
  fixtureOperation,
  fixtureOwner,
} from "../../../../packages/test-utils/src/onchain/smart-account";
import {
  kernelAbi as abi,
  checkKernelPayments,
  hook,
  installFallback,
  verifySelector as selector,
  setupFrames7579,
  walletSelectors,
} from "./frames7579";
import {
  first,
  maxFeeWei,
  operationResult,
  second,
  transfers,
} from "./native-fork";
import { signers } from "./treasury-fork";

let node: LocalNode;
let fixture: Awaited<ReturnType<typeof setupFrames7579>>["kernel"];
let checkpoint: Hex;
beforeAll(async () => {
  node =
    process.env.EVMCRISPR_WALLET_REPLAY === "1"
      ? await (await import("./wallet-replay")).startReplay()
      : await startNode();
  fixture = (await setupFrames7579(node)).kernel;
});
beforeEach(async () => {
  checkpoint = await fixture.anvil.snapshot();
});
afterEach(async () => {
  await fixture.anvil.revert({ id: checkpoint });
});
afterAll(() => node?.kill());

it("only approves the canonical ETH batch in Kernel context", async () => {
  const { check, request, module } = fixture;
  await check(await request(), false, module);
  await check(await request([{ to: second, value: 1n }]), true);
  await check(await request(transfers(), signers[0]), false);
  await check(await request([{ to: zeroAddress, value: 1n }]), false);
  await check(await request([{ to: second, value: 0n }]), false);
  await check(await request([]), false);
});

it("fits eight payments in the modeled verification budget", async () => {
  const { check, request } = fixture;
  const large = Array.from({ length: 8 }, () => ({ to: second, value: 1n }));
  await check(await request([...large, large[0]]), false);
  const largest = await request(large);
  const prefix =
    (await check(largest, true)).result.gasUsed +
    100n +
    largest.frames[0].limits.execution;
  expect(prefix).toBeLessThanOrEqual(100000n);
  console.info("Kernel eight-payment verification prefix", prefix);
});

it("rejects extra frames, malformed encodings, changed calls and fees above the cap", async () => {
  const { check, request, installs, wallet } = fixture;
  const valid = await request();
  const [proof, verify, dispatch] = valid.frames;
  if (verify.mode !== 1 || dispatch.mode !== 2) throw Error();
  await check(
    { ...valid, fees: { ...valid.fees, maxFeeWei: maxFeeWei + 1n } },
    false,
  );
  for (const frames of [
    [...valid.frames, dispatch],
    [proof, { ...verify, flags: 2 }, dispatch],
    [proof, { ...verify, data: concatHex([verify.data, "0x00"]) }, dispatch],
    [proof, verify, { ...dispatch, target: first }],
    [proof, verify, { ...dispatch, data: accountExecution(transfers(14n)) }],
    [proof, verify, { ...dispatch, data: concatHex([dispatch.data, "0x00"]) }],
    [
      proof,
      verify,
      { ...dispatch, data: accountExecution([...transfers(), installs[0]]) },
    ],
    [
      proof,
      verify,
      {
        ...dispatch,
        data: accountExecution([
          { ...transfers()[0], data: "0x1234" },
          transfers()[1],
        ]),
      },
    ],
  ])
    await check({ ...valid, frames }, false);
  await check(await request([{ to: wallet, value: 1n }]), false);
});

it("checks signature bytes, chain and native nonce before exposing a claim", async () => {
  const { check, request } = fixture;
  const valid = await request();
  const review = reviewProofFrameTransaction(valid);
  await expect(
    verifyProofFrameSignatures(review, [padHex("0x", { size: 65 })]),
  ).rejects.toThrow("Noncanonical secp256k1 proof");
  await expect(
    check({ ...valid, nonce: valid.nonce - 1n }, true),
  ).rejects.toThrow("Stale native nonce");
  await expect(check({ ...valid, chainId: 1n }, true)).rejects.toThrow(
    "Wrong chain",
  );
});

it("Kernel and EntryPoint execute the same atomic batch and roll back the same effects", async () => {
  const { client, submit, assertCalls } = fixture;
  for (const value of [12n, 13n]) {
    const actions = transfers(value);
    const ok = value === 12n;
    const before = await checkKernelPayments(
      fixture,
      actions,
      fixtureOwner,
      ok,
    );
    const receipt = await submit(actions);
    expect(receipt.status).toBe("success");
    expect(receipt.success).toBe(ok);
    assertCalls(receipt.logs, ok);
    expect((await client.getBalance({ address: first })) - before[0]).toBe(
      ok ? 7n : 0n,
    );
    expect((await client.getBalance({ address: second })) - before[1]).toBe(
      ok ? 12n : 0n,
    );
  }
});

it("uses the current ECDSA owner after an authorized key rotation", async () => {
  const { account, check, request, submit } = fixture;
  const newOwner = signers[0];
  const rotate = {
    to: account.validator,
    data: encodeFunctionData({
      abi,
      functionName: "onInstall",
      args: [newOwner.address],
    }),
  };
  expect((await submit([rotate])).success).toBe(true);
  expect(await account.owner()).toBe(newOwner.address);
  await check(await request(), false);
  await check(await request(transfers(), newOwner), true);
});

async function deployValidator() {
  const hash = await fixture.owner.deployContract({
    chain: null,
    abi: [],
    bytecode: kernel.contracts.ECDSAValidator.bytecode as Hex,
  });
  return (await fixture.client.waitForTransactionReceipt({ hash }))
    .contractAddress!;
}

it("refuses a different root validator even with the same owner", async () => {
  const { check, request, root, submit, wallet } = fixture;
  const replacement = await deployValidator();
  const change = {
    to: wallet,
    data: encodeFunctionData({
      abi,
      functionName: "changeRootValidator",
      args: [
        concatHex(["0x01", replacement]),
        zeroAddress,
        fixtureOwner.address,
        "0x",
      ],
    }),
  };
  expect((await submit([change])).success).toBe(true);
  expect(await root()).toBe(concatHex(["0x01", replacement]));
  await check(await request(), false);
});

// Use a separate pinned ECDSA contract as a CALL handler. Its getter
// gives the fallback an observable result from storage keyed by wallet.
async function withExistingFallback(id: Hex) {
  const { removals, submit, wallet } = fixture;
  const handler = await deployValidator();
  const data = concatHex(["0x00", signers[1].address]);
  expect(
    (await submit([...removals, installFallback(wallet, handler, id, data)]))
      .success,
  ).toBe(true);
  return getAddress(handler);
}

it("refuses a selector collision in the rehearsal even though Kernel allows replacement", async () => {
  const {
    assertUnchanged,
    check,
    config,
    installs,
    installFrames,
    module,
    removals,
    request,
    submit,
  } = fixture;
  const handler = await withExistingFallback(selector);
  const occupied = { hook, target: handler, callType: "0x00" } as const;
  expect(await config()).toEqual(occupied);
  await expect(installFrames()).rejects.toThrow("selector occupied");
  expect(await config()).toEqual(occupied);
  await check(await request(), false);

  // Characterize a direct signed install without the rehearsal's preflight.
  expect((await submit(installs)).success).toBe(true);
  expect(await config()).toEqual({
    hook,
    target: getAddress(module),
    callType: "0xff",
  });
  await check(await request(), true);
  expect((await submit(removals)).success).toBe(true);
  expect((await config()).target).toBe(zeroAddress);
  await check(await request(), false);
  await assertUnchanged();
});

const delegate = signers[0];
async function submitAsDelegate(
  validator: Address,
  callData: Hex,
  valid: boolean,
) {
  const { account, client, wallet } = fixture;
  const endpoint = { address: account.entryPoint, abi: entryPoint07Abi };
  // Kernel default mode, validator ID and two-byte nonce key.
  const key = BigInt(concatHex(["0x0001", validator, "0x0000"]));
  const nonce = await client.readContract({
    ...endpoint,
    functionName: "getNonce",
    args: [wallet, key],
  });
  const op = { ...fixtureOperation(wallet, transfers(), nonce), callData };
  const userOpHash = await client.readContract({
    ...endpoint,
    functionName: "getUserOpHash",
    args: [op],
  });
  op.signature = await delegate.signMessage({ message: { raw: userOpHash } });
  const bundler = createWalletClient({
    transport: http(node.url),
    account: fixtureOwner,
  });
  const hash = await bundler.writeContract({
    ...endpoint,
    chain: null,
    functionName: "handleOps",
    args: [[op], fixtureOwner.address],
    gas: 15_000_000n,
  });
  const receipt = await client.waitForTransactionReceipt({ hash });
  return operationResult(
    receipt,
    account.entryPoint,
    wallet,
    userOpHash,
    valid,
  );
}

it("preserves an existing fallback and a secondary validator's selector permissions", async () => {
  const {
    assertUnchanged,
    check,
    client,
    config,
    installFrames,
    removals,
    request,
    submit,
    wallet,
  } = fixture;
  const other = toFunctionSelector("ecdsaValidatorStorage(address)");
  const handler = await withExistingFallback(other);
  const validator = await deployValidator();
  const validation = concatHex([
    hook,
    encodeAbiParameters(parseAbiParameters("bytes,bytes,bytes"), [
      delegate.address,
      "0x",
      other,
    ]),
  ]);
  const grant = {
    to: wallet,
    data: encodeFunctionData({
      abi,
      functionName: "installModule",
      args: [1n, validator, validation],
    }),
  };
  expect((await submit([grant])).success).toBe(true);
  const allowed = (id: Hex) =>
    client.readContract({
      address: wallet,
      abi,
      functionName: "isAllowedSelector",
      args: [concatHex(["0x01", validator]), id],
    });
  const getter = {
    abi,
    functionName: "ecdsaValidatorStorage",
    args: [wallet],
  } as const;
  const assertPreserved = async () => {
    await assertUnchanged();
    expect(await config(other)).toEqual({
      hook,
      target: handler,
      callType: "0x00",
    });
    expect(await client.readContract({ address: wallet, ...getter })).toBe(
      signers[1].address,
    );
    expect(await client.readContract({ address: validator, ...getter })).toBe(
      delegate.address,
    );
    expect(await allowed(other)).toBe(true);
    expect(await allowed(selector)).toBe(false);
    expect(await allowed(toFunctionSelector("execute(bytes32,bytes)"))).toBe(
      false,
    );
    const execute = accountExecution(transfers());
    expect((await submitAsDelegate(validator, execute, false)).status).toBe(
      "reverted",
    );
    expect(
      (await submitAsDelegate(validator, encodeFunctionData(getter), true))
        .success,
    ).toBe(true);
  };
  await assertPreserved();
  await check(await request(), false);
  expect((await installFrames()).success).toBe(true);
  await check(await request(), true);
  await check(await request(transfers(), delegate), false);
  await assertPreserved();
  expect((await submit(removals)).success).toBe(true);
  expect((await config()).target).toBe(zeroAddress);
  await check(await request(), false);
  await assertPreserved();
});

it("removes all selectors while preserving signed ERC-4337 operation", async () => {
  const {
    assertCalls,
    assertUnchanged,
    check,
    config,
    removals,
    request,
    submit,
  } = fixture;
  await assertUnchanged();
  await check(await request(), true);

  expect((await submit(removals)).success).toBe(true);
  expect((await config()).target).toBe(zeroAddress);
  await check(await request(), false);
  await assertUnchanged();
  const receipt = await submit(transfers());
  expect(receipt.success).toBe(true);
  assertCalls(receipt.logs, true);
});

if (process.env.EVMCRISPR_WALLET_REPLAY === "1")
  it("Nethermind wallet replay for Kernel", async () => {
    const { replayWallet, checkSeed, exportSeed } = await import(
      "./wallet-replay"
    );
    const seed = await checkSeed(node, {
      profile: "kernel",
      account: fixture.wallet,
      entryPoint: fixture.account.entryPoint,
      owners: [(await fixture.account.owner()) as Address],
      threshold: 1,
    });
    await replayWallet(seed, "Kernel", (actions, [key]) =>
      fixture.request(actions, key),
    );
    await exportSeed(seed);
  });

for (const id of walletSelectors.slice(1)) {
  it(`preflights the occupied Kernel query selector ${id} before installing anything`, async () => {
    const existing = await withExistingFallback(id);
    await expect(fixture.installFrames()).rejects.toThrow("selector occupied");
    expect((await fixture.config(id)).target).toBe(existing);
    expect((await fixture.config()).target).toBe(zeroAddress);
  });
}
