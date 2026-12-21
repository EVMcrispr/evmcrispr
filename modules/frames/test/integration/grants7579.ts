import { expect } from "bun:test";
import type { LocalNode } from "@evmcrispr/test-utils";
import {
  type Address,
  concatHex,
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  getContractAddress,
  type Hex,
  http,
  keccak256,
  padHex,
  parseAbiParameters,
  parseEventLogs,
  sliceHex,
  zeroAddress,
  zeroHash,
} from "viem";
import { entryPoint07Abi } from "viem/account-abstraction";
import {
  fixtureOperation,
  fixtureOwner,
} from "../../../../packages/test-utils/src/onchain/smart-account";
import { compileGrant } from "../../scripts/compile-grants";
import {
  hook,
  installKernel,
  installNexus,
  kernelAbi,
  setupFrames7579,
  walletSelectors,
} from "./frames7579";
import {
  generationSlot,
  grantAbi,
  grantKit,
  grantPins,
  grantSelectors,
  managerAbi,
  revisionSlot,
} from "./grants";
import { nativeFork, operationResult } from "./native-fork";

export const selectors = [...walletSelectors, ...grantSelectors];
export const implementationSlot =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

type Kernel = Awaited<ReturnType<typeof installKernel>>;
type Nexus = Awaited<ReturnType<typeof installNexus>>;
export const removeExecutor = (w: Nexus) =>
  w.moduleAction(
    2n,
    encodeAbiParameters(parseAbiParameters("address,bytes"), [hook, "0x"]),
    true,
  );
export async function teardown(
  w: Kernel | Nexus,
  ids: readonly Hex[] = selectors,
) {
  const actions =
    "config" in w
      ? w.removals
      : [...ids.map((id) => w.moduleAction(3n, id, true)), removeExecutor(w)];
  expect((await w.submit(actions)).success).toBe(true);
  await checkRemoved(w, ids);
}
async function checkRemoved(w: Kernel | Nexus, ids: readonly Hex[]) {
  for (const id of ids)
    expect(
      "config" in w ? (await w.config(id)).target : (await w.handler(id))[1],
    ).toBe(zeroAddress);
  if ("executor" in w) expect(await w.executor()).toBe(false);
  await w.assertUnchanged();
}

export async function setupGrants7579(node: LocalNode) {
  const transport = http(node.url);
  const client = createPublicClient({ transport, pollingInterval: 10 });
  const owner = createWalletClient({ transport, account: fixtureOwner });
  expect(await client.getChainId()).toBe(31337);
  const previous = await setupFrames7579(node);
  const version = (address: Address) =>
    client.readContract({
      address,
      abi: grantAbi,
      functionName: "frameConfigVersion",
    });
  for (const w of [previous.kernel, previous.nexus]) {
    await expect(version(w.wallet)).rejects.toThrow();
    await teardown(w, walletSelectors);
  }
  const deploy = async (name: string, args: unknown[] = []) => {
    const hash = await owner.deployContract({
      ...compileGrant(name, name === "GrantFrames7579"),
      chain: null,
      args,
    });
    const receipt = await client.waitForTransactionReceipt({ hash });
    expect(receipt.status).toBe("success");
    return getAddress(receipt.contractAddress!);
  };
  const implementation = async (address: Address) =>
    sliceHex(
      (await client.getStorageAt({ address, slot: implementationSlot }))!,
      12,
    );
  const k = previous.kernel.account,
    n = previous.nexus.account;
  const ki = await implementation(k.address),
    ni = await implementation(n.address);
  const nonce = await client.getTransactionCount({
    address: fixtureOwner.address,
  });
  const predicted = (delta: number) =>
    getContractAddress({
      from: fixtureOwner.address,
      nonce: BigInt(nonce + delta),
    });
  const module = await deploy("GrantFrames7579", [
    ki,
    k.validator,
    ni,
    n.validator,
    predicted(1),
    predicted(2),
  ]);
  const managers = [
    await deploy("FrameGrantManager", [
      0,
      ki,
      k.validator,
      module,
      k.entryPoint,
    ]),
    await deploy("FrameGrantManager", [
      1,
      ni,
      n.validator,
      module,
      n.entryPoint,
    ]),
  ];
  expect(managers).toEqual([predicted(1), predicted(2)]);
  const codeHash = async (address: Address) =>
    keccak256((await client.getCode({ address }))!);
  // Runtime hashes include the fixture-specific implementation, validator,
  // extension and predicted helper addresses. Keep 12.7 pins independent.
  expect(await Promise.all([module, ...managers].map(codeHash))).toEqual([
    "0x59f8000ae2652cd2f88ca842aed6fb28ca0545dc7bf593746932a9168067f959",
    "0x66bee8d4a633ba06f53587a102fd4bc48c8ec9765e4f387dc78f59cb44a1a0fb",
    "0x2aa3ed6c6630022bf4665015694fcd9747874a2de37fafb1a89510ff131133d9",
  ]);
  const kernel = await installKernel(
    nativeFork(node, k),
    module,
    ki,
    selectors,
  );
  const nexus = await installNexus(nativeFork(node, n), module, ni, selectors);

  // The SDK refuses delegatecalls. Construct this one fixture-only mode with
  // a fixed target before hashing and signing the complete UserOperation.
  const pins = await Promise.all(
    managers.map((helper, i) =>
      grantPins(client, module, i === 0 ? ki : ni, helper),
    ),
  );
  const attach = <T extends Kernel | Nexus>(w: T, profile: 0 | 1) => {
    const helper = managers[profile];
    const kit = grantKit(
      client,
      w.wallet,
      profile,
      helper,
      [fixtureOwner],
      pins[profile],
    );
    const manage = async (
      change: Awaited<ReturnType<typeof kit.action>>,
      expected: boolean | "validation failure" = true,
      signer = fixtureOwner,
    ) => {
      const valid = expected !== "validation failure";
      expect(change.to).toBe(helper);
      expect(change.operation).toBe(1);
      const ep = { address: w.account.entryPoint, abi: entryPoint07Abi };
      const nonce = await client.readContract({
        ...ep,
        functionName: "getNonce",
        args: [w.wallet, 0n],
      });
      const op = fixtureOperation(w.wallet, [{ to: helper }], nonce);
      op.callData = encodeFunctionData({
        abi: kernelAbi,
        functionName: "execute",
        args: [
          padHex("0xff", { dir: "right" }),
          concatHex([helper, change.data]),
        ],
      });
      const userOpHash = await client.readContract({
        ...ep,
        functionName: "getUserOpHash",
        args: [op],
      });
      op.signature = await signer.signMessage({ message: { raw: userOpHash } });
      const hash = await owner.writeContract({
        ...ep,
        chain: null,
        functionName: "handleOps",
        args: [[op], fixtureOwner.address],
        gas: 15000000n,
      });
      const receipt = await client.waitForTransactionReceipt({ hash });
      expect(receipt.status).toBe(valid ? "success" : "reverted");
      const outcome = operationResult(
        receipt,
        ep.address,
        w.wallet,
        userOpHash,
        valid,
      );
      if (expected === true && !outcome.success)
        throw Error("Grant operation failed");
      if (valid) expect(outcome.success).toBe(expected);
      else expect(outcome.success).toBeUndefined();
      return outcome;
    };
    // Recovery can run without any selectors. Confirm the wallet's event
    // and both storage counters before sending the separate role change.
    const reset = async (approver: typeof fixtureOwner) => {
      const read = async (slot: Hex) =>
        BigInt(
          (await client.getStorageAt({ address: w.wallet, slot })) ?? zeroHash,
        );
      const revision = await read(revisionSlot),
        generation = await read(generationSlot);
      const receipt = await manage(
        await kit.action("reset", zeroAddress, {
          revision,
          signers: [approver],
        }),
      );
      const events = parseEventLogs({
        abi: managerAbi,
        eventName: "GrantsReset",
        logs: receipt.logs,
      });
      if (
        events.length !== 1 ||
        getAddress(events[0].address) !== getAddress(w.wallet) ||
        events[0].args.revision !== revision + 1n ||
        events[0].args.generation !== generation + 1n ||
        (await read(revisionSlot)) !== revision + 1n ||
        (await read(generationSlot)) !== generation + 1n
      )
        throw Error("Unverified grant reset");
    };
    const removeFrames = async (approver = fixtureOwner) => {
      expect(await version(w.wallet)).toBe(1n);
      await reset(approver);
      await teardown(w);
    };
    const reactivateFrames = async (approver = fixtureOwner) => {
      await checkRemoved(w, selectors);
      await reset(approver);
      expect((await w.installFrames()).success).toBe(true);
      expect(await version(w.wallet)).toBe(1n);
    };
    return {
      ...w,
      ...kit,
      manage,
      removeFrames,
      reactivateFrames,
      profile,
      helper,
      version: () => version(w.wallet),
    };
  };
  const a = await deploy("GrantValidator"),
    b = await deploy("GrantValidator");
  return {
    kernel: attach(kernel, 0),
    nexus: attach(nexus, 1),
    client: {
      call: client.call,
      getCode: client.getCode,
      getStorageAt: client.getStorageAt,
      readContract: client.readContract,
      getTransactionCount: client.getTransactionCount,
    },
    module,
    codeHash,
    previous: previous.module,
    a,
    b,
  };
}
