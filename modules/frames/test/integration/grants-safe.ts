import { expect } from "bun:test";
import type { LocalNode } from "@evmcrispr/test-utils";
import {
  type Address,
  concatHex,
  encodeFunctionData,
  getAddress,
  getContractAddress,
  type Hex,
  keccak256,
  padHex,
  parseAbi,
  toFunctionSelector,
  zeroAddress,
  zeroHash,
} from "viem";
import { entryPoint07Abi } from "viem/account-abstraction";
import { deploySafe7579 } from "../../../../packages/test-utils/src/onchain/safe7579";
import { compileGrant } from "../../scripts/compile-grants";
import {
  generationSlot,
  grantAbi,
  grantKit,
  grantPins,
  managerAbi,
  revisionSlot,
} from "./grants";
import { operationResult } from "./native-fork";
import { safeClients, safeEnvironment } from "./safe-fork";
import { installProtection } from "./safe-protected-policy";

export async function grantSafes(node: LocalNode) {
  const { client, owner } = safeClients(node);
  expect(await client.getChainId()).toBe(31337);
  const { bind, deploy } = await safeEnvironment(node, client, owner);
  const shared = await deploySafe7579(client, owner);
  // Profiles 2, 3 and 4 share only the original singleton, adapter and K1.
  const proxies = [
    await deploySafe7579(client, owner, { shared, missing: "plain" }),
    shared,
    await deploySafe7579(client, owner, { shared }),
  ];
  const codeHash = async (address: Address) =>
    keccak256((await client.getCode({ address }))!);
  const nonce = BigInt(
    await client.getTransactionCount({ address: owner.account!.address }),
  );
  // Deploy all three extensions first, then their respective managers.
  const predicted = proxies.map((_, i) =>
    getContractAddress({
      from: owner.account!.address,
      nonce: nonce + BigInt(proxies.length + i),
    }),
  );
  const extensions: Address[] = [];
  for (const [i, safe] of proxies.entries()) {
    extensions.push(
      await deploy(compileGrant("GrantSafeFrames", true), [
        safe.singleton,
        i === 0 ? zeroAddress : safe.adapter,
        i === 0 ? zeroAddress : safe.validator,
        i === 2 ? 1 : 0,
        predicted[i],
      ]),
    );
  }

  for (const [i, extension] of extensions.entries()) {
    const deployed = await deploy(compileGrant("FrameGrantManager"), [
      i + 2,
      shared.singleton,
      zeroAddress,
      extension,
      zeroAddress,
    ]);
    expect(getAddress(deployed)).toBe(predicted[i]);
  }
  const fixtures = [];
  for (const [i, safe] of proxies.entries()) {
    const helper = await deploy(compileGrant("GrantSafeMigration"), [
      safe.address,
      safe.singleton,
      extensions[i],
    ]);
    const f = await bind(safe, helper, extensions[i], i === 0, 2);
    const manager = predicted[i];
    const pins = await grantPins(
      client,
      extensions[i],
      safe.singleton,
      manager,
    );
    const managerHash = pins.helperHash;
    const helperHash = await codeHash(helper);

    const grants = grantKit(
      client,
      f.wallet,
      i + 2,
      manager,
      safe.owners.slice(0, 2),
      pins,
    );
    const version = () =>
      client.readContract({
        address: f.wallet,
        abi: grantAbi,
        functionName: "frameConfigVersion",
      });
    // Supported transitions sign and verify a reset even with no getter.
    // The raw helpers remain available to exercise out-of-band restoration.
    const counter = async (slot: Hex) =>
      BigInt(
        (await client.getStorageAt({ address: f.wallet, slot })) ?? zeroHash,
      );
    const reset = async () => {
      const revision = await counter(revisionSlot);
      const generation = await counter(generationSlot);
      await safe.native(
        await grants.action("reset", zeroAddress, { revision }),
      );
      expect(await counter(revisionSlot)).toBe(revision + 1n);
      expect(await counter(generationSlot)).toBe(generation + 1n);
    };
    fixtures.push({
      ...f,
      helperHash,
      manager,
      managerHash,
      grants,
      version,
      deactivate: async () => {
        await reset();
        await f.restore();
      },
      reactivate: async () => {
        await reset();
        await f.activate();
      },
    });
  }
  const [plain, adapted, protectedSafe] = fixtures;
  expect(
    await Promise.all([...extensions, ...predicted].map(codeHash)),
  ).toEqual([
    "0x4103b579f1c484d24d3fda6a3cd5f54355a09d3f95a9c2f04624ba7fd4676231",
    "0x1b829214be3ab3450545bf4a6a1eb5ff2ac469674ede3127e6f04b577a42c22e",
    "0x348ac8de2251ebdf6d5312f063e5fa6ec8eecc8710fcfa72da1beb02b556d447",
    "0x7f52e61b8af331d7d2c6b290dbf016674f8b7b27ece1992fba13b59e4fe12119",
    "0xa03d1ae33cf662ee53a35e37b09ba44f0d9ba7a67351dff182b84a615c6075f8",
    "0xb7686fb9d6ea90e86d234f69eb7de933ea50fc84c80a125ad7495b0e9687abc3",
  ]);
  expect(fixtures.map((f) => f.helperHash)).toEqual([
    "0x3762661605bfb727afad83b05892ecc5cc7fac29f5bd336d80456a55e00c52ee",
    "0xcdd6d6825ffd6b19320d718c3ba11979da887fe2ee5014066896c116c778c31f",
    "0xd5ac599e83c414ca5cbac76dc487e1e74e2f17abf94278c3e2e339e0f46839c9",
  ]);
  const protect = () =>
    installProtection(node, protectedSafe, {
      extraRules: async (guard) => {
        const { manager, wallet, managerHash } = protectedSafe;
        const policy = await deploy(compileGrant("GrantPolicy"), [
          guard,
          wallet,
          manager,
          managerHash,
        ]);
        return [
          {
            target: manager,
            selector: toFunctionSelector(managerAbi[0]),
            operation: 1,
            policy,
            data: "0x",
          },
        ];
      },
    });
  const validator = await deploy(compileGrant("GrantValidator"), []);
  return {
    plain,
    adapted,
    protectedSafe,
    profiles: fixtures,
    protect,
    client: {
      call: client.call,
      getTransactionCount: client.getTransactionCount,
      getStorageAt: client.getStorageAt,
      getCode: client.getCode,
      readContract: client.readContract,
      getBlock: client.getBlock,
      transport: client.transport,
    },
    validator,
    secondValidator: await deploy(compileGrant("GrantValidator"), []),
  };
}

// Construct this one local UserOperation explicitly. The SDK's ordinary
// execution encoder continues to refuse delegatecall.
export async function k1Delegate(
  f: Awaited<ReturnType<typeof grantSafes>>["adapted"],
  action: { to: Address; data: Hex },
) {
  const { safe, client, wallet } = f;
  const [{ op }] = await safe.sign([[{ to: action.to }]], "validator");
  op.callData = encodeFunctionData({
    abi: parseAbi(["function execute(bytes32,bytes)"]),
    functionName: "execute",
    args: [
      padHex("0xff", { dir: "right" }),
      concatHex([action.to, action.data]),
    ],
  });
  const userOpHash = await client.readContract({
    address: safe.entryPoint,
    abi: entryPoint07Abi,
    functionName: "getUserOpHash",
    args: [op],
  });
  op.signature = await safe.validatorSigner.signMessage({
    message: { raw: userOpHash },
  });
  const receipt = await safe.handleOps([{ op, userOpHash }]);
  expect(receipt.status).toBe("success");
  const result = operationResult(receipt, safe.entryPoint, wallet, userOpHash);
  expect(result.success).toBe(false);
  return receipt;
}
