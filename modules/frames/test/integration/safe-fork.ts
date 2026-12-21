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
  encodeFunctionData,
  getAddress,
  type Hex,
  http,
  keccak256,
  padHex,
  parseAbi,
  stringToHex,
  toFunctionSelector,
  zeroAddress,
  zeroHash,
} from "viem";
import { deploySafe7579 } from "../../../../packages/test-utils/src/onchain/safe7579";
import { fixtureOwner } from "../../../../packages/test-utils/src/onchain/smart-account";
import { compileSafeFrames } from "../../scripts/compile-treasury";
import {
  first,
  maxFeeWei,
  nativeVerification,
  second,
  transfers,
} from "./native-fork";
import { installSafePolicies } from "./safe-policies";
import { context, type ProofSigner, signers } from "./treasury-fork";

export const abi = parseAbi([
  "function installModule(uint256,address,bytes)",
  "function uninstallModule(uint256,address,bytes)",
  "function setGuard(address)",
  "function setModuleGuard(address)",
  "function getActiveHook() view returns (address)",
  "function getPrevalidationHook(uint256) view returns (address)",
  "function changeThreshold(uint256)",
  "function swapOwner(address,address,address)",
  "function setFallbackHandler(address)",
  "function disableModule(address,address)",
  "function enableModule(address)",
  "function transferOwnership(address)",
  "function isValidSignature(bytes32,bytes) view returns (bytes4)",
  "function activate()",
  "function restore()",
  "function masterCopy() view returns (address)",
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
  "function isModuleEnabled(address) view returns (bool)",
  "function isModuleInstalled(uint256,address,bytes) view returns (bool)",
  "function getFallbackHandlerBySelector(bytes4) view returns (bytes1,address)",
  "function verifySafe(address validator,address[] signers)",
  "function execTransactionFromModuleReturnData(address,uint256,bytes,uint8) returns (bool,bytes)",
  "function simulateAndRevert(address,bytes)",
]);
export const selector = toFunctionSelector("verifySafe(address,address[])");
export type Route = "owners" | "validator";
export async function setupSafe(node: LocalNode) {
  const transport = http(node.url);
  const client = createPublicClient({ transport, pollingInterval: 10 });
  const owner = createWalletClient({ transport, account: fixtureOwner });
  const anvil = createTestClient({ transport, mode: "anvil" });
  for (const address of [first, second])
    await anvil.setCode({
      address,
      bytecode: "0x34600d1415600b575f5ffd5b335f5fa100",
    });
  const { verifier, migration } = compileSafeFrames();
  const deploy = async (contract: typeof verifier, args: Address[]) => {
    const hash = await owner.deployContract({
      ...contract,
      account: fixtureOwner,
      chain: null,
      args,
    });
    const receipt = await client.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw Error("Deployment reverted");
    return receipt.contractAddress!;
  };

  const shared = await deploySafe7579(client, owner);
  const adapted = await deploy(verifier, [
    shared.singleton,
    shared.adapter,
    shared.validator,
  ]);
  const single = { shared, ownerIndices: [0], threshold: 1, validatorIndex: 4 };
  const allKeys: ProofSigner[] = [...signers];
  const bind = async (
    safe: typeof shared,
    replacement: Address,
    plain: boolean,
    threshold: number,
  ) => {
    allKeys.push(...safe.owners, safe.validatorSigner);
    const helper = await deploy(migration, [
      safe.address,
      safe.singleton,
      replacement,
      plain ? zeroAddress : safe.adapter,
    ]);
    const {
      address: wallet,
      owners,
      adapter,
      validator,
      validatorSigner,
    } = safe;
    const check = nativeVerification(node, wallet, allKeys);
    const request = async (
      route: Route,
      actions = transfers(),
      keys: ProofSigner[] = route === "owners"
        ? owners.slice(0, threshold)
        : [validatorSigner],
    ): Promise<ProofFrameRequest> => ({
      chainId: 31337n,
      nonce: BigInt(await client.getTransactionCount({ address: wallet })),
      nonceKeys: [],
      sender: wallet,
      fees: { maxFeeWei, maxPriorityFeePerGasWei: 1n },
      blobVersionedHashes: [],
      frames: [
        ...keys.map((k) => ({
          mode: 3 as const,
          flags: 0,
          target: proofFrameCandidate.provisionalVerifiers.secp256k1,
          key: padHex(k.address),
          message: zeroHash,
          proofLength: 65,
          valueWei: 0n,
          limits: { execution: 3100n, state: 0n },
        })),
        {
          mode: 1,
          flags: 3,
          target: wallet,
          valueWei: 0n,
          limits: {
            execution: 100000n - 3100n * BigInt(keys.length),
            state: 0n,
          },
          data: encodeFunctionData({
            abi,
            functionName: "verifySafe",
            args: [
              route === "owners" ? zeroAddress : validator,
              keys.map((k) => k.address),
            ],
          }),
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
    const target = { address: wallet, abi } as const;
    const singleton = () =>
      client.readContract({ ...target, functionName: "masterCopy" });
    const profile = async () => {
      expect(
        await client.readContract({ ...target, functionName: "getThreshold" }),
      ).toBe(BigInt(threshold));
      expect(
        await client.readContract({ ...target, functionName: "getOwners" }),
      ).toEqual(owners.map((k) => k.address));
      expect(
        await client.readContract({
          ...target,
          functionName: "isModuleEnabled",
          args: [adapter],
        }),
      ).toBe(!plain);
      expect(
        await client.getStorageAt({
          address: wallet,
          slot: keccak256(stringToHex("fallback_manager.handler.address")),
        }),
      ).toBe(padHex(plain ? zeroAddress : adapter).toLowerCase() as Hex);
      if (!plain)
        expect(
          await client.readContract({
            ...target,
            functionName: "isModuleInstalled",
            args: [1n, validator, "0x"],
          }),
        ).toBe(true);
    };
    await profile();
    expect(await singleton()).toBe(getAddress(safe.singleton));
    if (!plain)
      expect(
        (
          await client.readContract({
            ...target,
            functionName: "getFallbackHandlerBySelector",
            args: [selector],
          })
        )[1],
      ).toBe(zeroAddress);
    const swap = (functionName: "activate" | "restore") => ({
      to: helper,
      operation: 1 as const,
      data: encodeFunctionData({ abi, functionName }),
    });
    const activate = async () => {
      // Safe returns the inner success word and output length via REVERT.
      // Rehearse the same helper and exact calldata before requesting signatures.
      const activation = swap("activate");
      const sim = await context(wallet, node.url);
      const result = await sim.call({
        caller: fixtureOwner.address,
        to: wallet,
        value: 0n,
        gas: 500000n,
        isStatic: false,
        data: encodeFunctionData({
          abi,
          functionName: "simulateAndRevert",
          args: [helper, activation.data],
        }),
      });
      if (
        result.success ||
        result.returnData !== concatHex([padHex("0x01"), zeroHash])
      )
        throw Error("Incompatible Safe profile");
      await safe.native(activation);
      expect(await singleton()).toBe(getAddress(replacement));
    };
    const restore = async () => {
      await safe.native(swap("restore"));
      expect(await singleton()).toBe(getAddress(safe.singleton));
    };
    return {
      profile,
      safe,
      wallet,
      client: {
        readContract: client.readContract,
        getBalance: client.getBalance,
        transport: client.transport,
      },
      installPolicies: () => installSafePolicies(client, owner, safe, first),
      anvil: {
        snapshot: anvil.snapshot,
        revert: anvil.revert,
        setCode: anvil.setCode,
      },
      request,
      check,
      target,
      singleton,
      replacement,
      helper,
      swap,
      activate,
      restore,
    };
  };

  const primary = await bind(shared, adapted, false, 2);
  const plainSingleton = await deploy(verifier, [
    shared.singleton,
    zeroAddress,
    zeroAddress,
  ]);
  const plain = await bind(
    await deploySafe7579(client, owner, { shared, missing: "plain" }),
    plainSingleton,
    true,
    2,
  );
  const plainPeer = await bind(
    await deploySafe7579(client, owner, { ...single, missing: "plain" }),
    plainSingleton,
    true,
    1,
  );
  const adaptedPeer = await bind(
    await deploySafe7579(client, owner, single),
    adapted,
    false,
    1,
  );
  const codeHash = async (address: Address) =>
    keccak256((await client.getCode({ address }))!);
  // Include deployment-specific immutable values in the pinned runtimes.
  expect(
    await Promise.all(
      [
        shared.address,
        shared.singleton,
        shared.adapter,
        shared.validator,
        adapted,
        primary.helper,
        plainSingleton,
        plain.helper,
        plainPeer.helper,
        adaptedPeer.helper,
      ].map(codeHash),
    ),
  ).toEqual([
    "0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f",
    "0xdda019cbd7c867a533a2a86e5c53434fdc50b13122b5a5ddb4a8df61b31c20f2",
    "0x2d8eab0dd28a7be859edd6f78d0f055a1d1fcaa43fad41ca47b4be588bbf3114",
    "0x92e1a56640488abb13c1f7476453bed4dfb2e898a73c6e53d8640900b8e6fcfe",
    "0xe95f4e44e50ab5d6015033b21743e198bcf7944d4c8f04223c2436e96c7da4f7",
    "0x33d4f9075aceec5a341d7c9022d8b2c82cc6893ba63366f7a916dfdc66dd4a6c",
    "0x924e310b38c81ed56e00de941a5a125b5a8f1fe11bfa52677f2dc00cd40118d0",
    "0xf1a61fd4451310c4e0698be56f653f3bfd6fee1988ca45003e981153f8dee124",
    "0x0f2bd88b5b5b2cc471475026e3af53437e4de7bdf209de953fc6c7221d1421a6",
    "0x68f5bd5987531f0659ba0a9c928c9db10f34e7b475cd657f54db60cb137715d7",
  ]);

  return {
    ...primary,
    plain,
    plainPeer,
    adaptedPeer,
    deploy,
    migration,
    verifier,
  };
}
