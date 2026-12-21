import { expect } from "bun:test";
import type { LocalNode } from "@evmcrispr/test-utils";
import {
  type ProofFrameRequest,
  proofFrameCandidate,
} from "@evmcrispr/viem-frames";
import {
  type Address,
  concatHex,
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  type Hex,
  http,
  keccak256,
  padHex,
  parseAbi,
  parseAbiParameters,
  sliceHex,
  toFunctionSelector,
  zeroAddress,
  zeroHash,
} from "viem";
import {
  accountExecution,
  deploySmartAccountFactory,
  fixtureOwner,
} from "../../../../packages/test-utils/src/onchain/smart-account";
import { compileFrames7579 } from "../../scripts/compile-treasury";
import { first, maxFeeWei, nativeFork, second, transfers } from "./native-fork";

const verifyAbi = parseAbi(["function verify(bytes) view returns (uint8)"]);
export const kernelAbi = parseAbi([
  "function installModule(uint256,address,bytes)",
  "function uninstallModule(uint256,address,bytes)",
  "function selectorConfig(bytes4) view returns ((address hook,address target,bytes1 callType))",
  "function ecdsaValidatorStorage(address) view returns (address)",
  "function isAllowedSelector(bytes21,bytes4) view returns (bool)",
  "function rootValidator() view returns (bytes21)",
  "function execute(bytes32,bytes)",
  "function onInstall(bytes)",
  "function changeRootValidator(bytes21,address,bytes,bytes)",
]);
export const walletSelectors = [
  toFunctionSelector("verify(bytes)"),
  toFunctionSelector("supportsApprovalMode(uint8)"),
  toFunctionSelector("executionRoute()"),
] as const;
export const [verifySelector] = walletSelectors;
export const hook = padHex("0x01", { size: 20 });
export function installFallback(
  wallet: Address,
  target: Address,
  id: Hex,
  data: Hex,
) {
  const init = concatHex([
    id,
    hook,
    encodeAbiParameters(parseAbiParameters("bytes,bytes"), [data, "0x"]),
  ]);
  return {
    to: wallet,
    data: encodeFunctionData({
      abi: kernelAbi,
      functionName: "installModule",
      args: [3n, target, init],
    }),
  };
}

export async function checkKernelPayments(
  {
    request,
    check,
    wallet,
    assertCalls,
  }: Awaited<ReturnType<typeof installKernel>>,
  actions: ReturnType<typeof transfers>,
  signer: { address: Address },
  ok: boolean,
) {
  const { sim, snapshot } = await check(await request(actions, signer), true);
  const body = snapshot.frames[2];
  if (body.mode !== 2) throw Error();
  expect(body.data).toBe(accountExecution(actions));
  const before = await Promise.all(
    [first, second, wallet].map((address) => sim.getBalance(address)),
  );
  const executed = await sim.call({
    caller: wallet,
    to: wallet,
    data: body.data,
    gas: body.limits.execution,
    stateGas: body.limits.state,
    value: body.valueWei,
    isStatic: false,
    schedule: "proof",
  });
  expect(executed.success).toBe(ok);
  assertCalls(executed.logs, ok);
  expect((await sim.getBalance(first)) - before[0]).toBe(ok ? 7n : 0n);
  expect((await sim.getBalance(second)) - before[1]).toBe(ok ? 12n : 0n);
  expect(before[2] - (await sim.getBalance(wallet))).toBe(ok ? 19n : 0n);
  return before;
}
// Keep this independent of the session builder, which replay checks against these bytes.
async function paymentRequest(
  { client, wallet }: ReturnType<typeof nativeFork>,
  signer: { address: Address },
  data: Hex,
  body: ProofFrameRequest["frames"],
): Promise<ProofFrameRequest> {
  return {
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
        data,
      },
      ...body,
    ],
  };
}

export async function installKernel(
  fork: ReturnType<typeof nativeFork>,
  module: Address,
  expectedImplementation: Address,
  selectors: readonly Hex[] = walletSelectors,
) {
  const abi = kernelAbi,
    selector = verifySelector;
  const { account, check, client, submit, wallet } = fork;
  const implementation = async () =>
    sliceHex(
      (await client.getStorageAt({
        address: wallet,
        slot: "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc",
      }))!,
      12,
    );
  const original = await implementation();
  const root = () =>
    client.readContract({
      address: wallet,
      abi,
      functionName: "rootValidator",
    });
  const assertUnchanged = async () => {
    expect(await implementation()).toBe(original);
    expect(await root()).toBe(
      concatHex(["0x01", account.validator]).toLowerCase() as Hex,
    );
    expect(await account.owner()).toBe(fixtureOwner.address);
  };
  const config = (id = selector) =>
    client.readContract({
      address: wallet,
      abi,
      functionName: "selectorConfig",
      args: [id],
    });
  const request = async (
    actions = transfers(),
    signer: { address: Address } = fixtureOwner,
  ): Promise<ProofFrameRequest> => {
    const payments = actions.map(({ to: target, value }) => ({
      target,
      value,
    }));
    return paymentRequest(
      fork,
      signer,
      encodeFunctionData({
        abi: verifyAbi,
        functionName: "verify",
        args: [
          encodeAbiParameters(
            parseAbiParameters("(address target,uint256 value)[]"),
            [payments],
          ),
        ],
      }),
      [
        {
          mode: 2,
          flags: 0,
          target: wallet,
          valueWei: 0n,
          limits: { execution: 1000000n, state: 500000n },
          data: encodeFunctionData({
            abi,
            functionName: "execute",
            args: [
              padHex("0x01", { dir: "right" }),
              encodeAbiParameters(
                parseAbiParameters(
                  "(address target,uint256 value,bytes callData)[]",
                ),
                [payments.map((p) => ({ ...p, callData: "0x" as const }))],
              ),
            ],
          }),
        },
      ],
    );
  };
  expect((await config()).target).toBe(zeroAddress);
  await check(await request(), false);
  expect(getAddress(original)).toBe(getAddress(expectedImplementation));
  const installs = selectors.map((id) =>
    installFallback(wallet, module, id, "0xff"),
  );
  const installFrames = async (valid = true) => {
    for (const id of selectors) {
      if ((await config(id)).target !== zeroAddress)
        throw Error("Kernel selector occupied");
    }
    return submit(installs, valid);
  };
  const removals = selectors.map((id) => ({
    to: wallet,
    data: encodeFunctionData({
      abi,
      functionName: "uninstallModule",
      args: [3n, module, id],
    }),
  }));
  expect((await installFrames(false)).status).toBe("reverted");
  expect((await config()).target).toBe(zeroAddress);
  await assertUnchanged();
  expect((await installFrames()).success).toBe(true);
  for (const id of selectors)
    expect(await config(id)).toEqual({
      hook,
      target: getAddress(module),
      callType: "0xff",
    });
  await assertUnchanged();
  return {
    ...fork,
    assertUnchanged,
    config,
    installs,
    installFrames,
    removals,
    module,
    request,
    root,
  };
}

export const nexusAbi = parseAbi([
  "function installModule(uint256,address,bytes)",
  "function uninstallModule(uint256,address,bytes)",
  "function isModuleInstalled(uint256,address,bytes) view returns (bool)",
  "function getFallbackHandlerBySelector(bytes4) view returns (bytes1,address)",
  "function transferOwnership(address)",
  "function onUninstall(bytes)",
  "function setRegistry(address,address[],uint8)",
  "function getRegistry() view returns (address)",
]);

export async function installNexus(
  fork: ReturnType<typeof nativeFork>,
  module: Address,
  implementation: Address,
  selectors: readonly Hex[] = walletSelectors,
) {
  const abi = nexusAbi;

  const { account, check, client, submit, wallet } = fork;
  const request = async (
    actions = transfers(),
    signer: { address: Address } = fixtureOwner,
  ): Promise<ProofFrameRequest> =>
    paymentRequest(
      fork,
      signer,
      encodeFunctionData({
        abi: verifyAbi,
        functionName: "verify",
        args: ["0x"],
      }),
      actions.map(({ to, value }, i) => ({
        mode: 2 as const,
        flags: i === actions.length - 1 ? 0 : 4,
        target: to,
        valueWei: value,
        data: "0x" as const,
        limits: { execution: 100000n, state: 500000n },
      })),
    );
  const handler = (id = verifySelector) =>
    client.readContract({
      address: wallet,
      abi,
      functionName: "getFallbackHandlerBySelector",
      args: [id],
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
  expect(getAddress(original)).toBe(getAddress(implementation));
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
  const fallbacks = selectors.map((id) =>
    moduleAction(3n, concatHex([id, "0xfe"])),
  );
  const actions = [moduleAction(2n, "0x"), ...fallbacks];
  const installFrames = async (valid = true) => {
    for (const id of selectors)
      if ((await handler(id))[1] !== zeroAddress)
        throw Error("Nexus selector occupied");
    if (await executor()) throw Error("Nexus executor already installed");
    return submit(actions, valid);
  };
  expect((await installFrames(false)).status).toBe("reverted");
  // A failed last install must roll back both earlier selectors and the executor.
  expect(
    (
      await submit([
        ...actions.slice(0, -1),
        moduleAction(3n, concatHex([selectors.at(-1)!, "0xff"])),
      ])
    ).success,
  ).toBe(false);
  expect(await executor()).toBe(false);
  for (const id of selectors) expect((await handler(id))[1]).toBe(zeroAddress);
  await assertUnchanged();
  expect((await installFrames()).success).toBe(true);
  for (const id of selectors)
    expect(await handler(id)).toEqual(["0xfe", getAddress(module)]);
  expect(await executor()).toBe(true);
  await assertUnchanged();
  return {
    ...fork,
    request,
    handler,
    module,
    executor,
    moduleAction,
    installFrames,
    assertUnchanged,
  };
}

export async function setupFrames7579(node: LocalNode) {
  const transport = http(node.url);
  const client = createPublicClient({ transport, pollingInterval: 10 });
  const owner = createWalletClient({ transport, account: fixtureOwner });
  const anvil = createTestClient({ transport, mode: "anvil" });
  // Reject 13 wei, otherwise log CALLER as the sole topic.
  for (const address of [first, second])
    await anvil.setCode({
      address,
      bytecode: "0x34600d1415600b575f5ffd5b335f5fa100",
    });

  const k = await deploySmartAccountFactory(client, owner, "kernel");
  const kernel = await k.create(padHex("0x01"), false);
  const n = await deploySmartAccountFactory(
    client,
    owner,
    "nexus",
    k.entryPoint,
  );
  const nexus = await n.create(padHex("0x01"), false);
  const hash = await owner.deployContract({
    ...compileFrames7579(),
    chain: null,
    args: [k.implementation, k.validator, n.implementation, n.validator],
  });
  const module = (await client.waitForTransactionReceipt({ hash }))
    .contractAddress!;
  // Include deployment-specific immutables in the replay pins.
  const codeHash = async (address: Address) =>
    keccak256((await client.getCode({ address }))!);
  expect(
    await Promise.all(
      [
        kernel.address,
        k.implementation,
        k.validator,
        nexus.address,
        n.implementation,
        n.validator,
        module,
      ].map(codeHash),
    ),
  ).toEqual([
    "0xaaa52c8cc8a0e3fd27ce756cc6b4e70c51423e9b597b11f32d3e49f8b1fc890d",
    "0x7770bd5335267c24607101b49c3f10efd2a9f282cab5fd426648687d85f49a90",
    "0x9e654c05abcc5e6580469aaf7245ca54ce0f0ac9f6fe77f1d9ad782ca10e4b19",
    "0x37f47513090b87acd09e20f11f5536ac41e0a4403b6d782f4073e3cebfb263ab",
    "0x33b00d8d5054d8ab43bf892ce95fbf6e4a498254fa3e1698948e18ee677e00dc",
    "0x92e1a56640488abb13c1f7476453bed4dfb2e898a73c6e53d8640900b8e6fcfe",
    "0xa4dacd5500e1b8f3a6b8340c8276a5a8bfbf75e7a35f257a1131bfc38c03bb1e",
  ]);
  const initialized = (account: Address) =>
    client.readContract({
      address: module,
      abi: parseAbi(["function isInitialized(address) view returns (bool)"]),
      functionName: "isInitialized",
      args: [account],
    });
  const pair = async (ka: typeof kernel, na: typeof nexus) => {
    expect(await initialized(ka.address)).toBe(false);
    expect(await initialized(na.address)).toBe(false);
    return {
      kernel: await installKernel(
        nativeFork(node, ka),
        module,
        k.implementation,
      ),
      nexus: await installNexus(nativeFork(node, na), module, n.implementation),
    };
  };
  return {
    ...(await pair(kernel, nexus)),
    module,
    initialized,
    additionalPair: async () =>
      pair(
        await k.create(padHex("0x02"), false),
        await n.create(padHex("0x02"), false),
      ),
  };
}
