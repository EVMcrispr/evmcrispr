/** Authenticated, normally deployed account fixtures. Never used by production execution. */

import type { TransactionAction } from "@evmcrispr/sdk";
import { COMPOSABLE_EXECUTOR_ADDRESS } from "@evmcrispr/sdk/onchain";
import { encodeErc7579Execution } from "@evmcrispr/sdk/onchain/compiler";
import {
  type Abi,
  type Address,
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  type Hex,
  type PublicClient,
  parseAbi,
  toHex,
  type WalletClient,
  zeroAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import kernel from "./fixtures/kernel.json";
import nexus from "./fixtures/nexus.json";

// Anvil's publicly documented test key; isolated local chains only.
export const fixtureOwner = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const defaultSalt = toHex(1n, { size: 32 });
const moduleAbi = parseAbi(["function installModule(uint256,address,bytes)"]);

export { encodeErc7579Execution as accountExecution };

export function fixtureOperation(
  address: Address,
  calls: readonly TransactionAction[],
  nonce: bigint,
) {
  const callData = encodeErc7579Execution(calls);
  return {
    sender: address,
    nonce,
    initCode: "0x" as Hex,
    callData,
    accountGasLimits: encodePacked(
      ["uint128", "uint128"],
      [2_000_000n, 10_000_000n],
    ),
    preVerificationGas: 100_000n,
    gasFees: encodePacked(
      ["uint128", "uint128"],
      [1_000_000_000n, 2_000_000_000n],
    ),
    paymasterAndData: "0x" as Hex,
    signature: "0x" as Hex,
  };
}

export async function deploySmartAccount(
  client: PublicClient,
  wallet: WalletClient,
  kind: "nexus" | "kernel",
  installed = true,
  entryPointOverride?: Address,
) {
  const factory = await deploySmartAccountFactory(
    client,
    wallet,
    kind,
    entryPointOverride,
  );
  return factory.create(defaultSalt, installed);
}

/** Deploy the shared contracts once, then create one proxy per salt. */
export async function deploySmartAccountFactory(
  client: PublicClient,
  wallet: WalletClient,
  kind: "nexus" | "kernel",
  entryPointOverride?: Address,
) {
  const deploy = async (
    artifact: { abi: unknown; bytecode: string },
    args: unknown[] = [],
  ) => {
    const hash = await wallet.deployContract({
      account: fixtureOwner,
      chain: null,
      abi: artifact.abi as Abi,
      bytecode: artifact.bytecode as Hex,
      args,
      gas: 15_000_000n,
    });
    const receipt = await client.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success" || !receipt.contractAddress)
      throw new Error("fixture deployment reverted");
    return receipt.contractAddress;
  };
  const write = async (
    address: Address,
    abi: unknown,
    functionName: string,
    args: unknown[],
  ) => {
    const hash = await wallet.writeContract({
      account: fixtureOwner,
      chain: null,
      address,
      abi: abi as Abi,
      functionName,
      args,
      gas: 15_000_000n,
    });
    const receipt = await client.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success")
      throw new Error(`fixture ${functionName} reverted`);
    return hash;
  };
  const entryPoint =
    entryPointOverride ?? (await deploy(nexus.contracts.EntryPoint));
  let validator: Address;
  let implementation: Address;
  let createProxy: (salt: Hex, installed: boolean) => Promise<Address>;
  if (kind === "kernel") {
    validator = await deploy(kernel.contracts.ECDSAValidator);
    implementation = await deploy(kernel.contracts.Kernel, [entryPoint]);
    const factory = await deploy(kernel.contracts.KernelFactory, [
      implementation,
    ]);
    const initData = encodeFunctionData({
      abi: kernel.contracts.Kernel.abi as Abi,
      functionName: "initialize",
      args: [
        encodePacked(["bytes1", "address"], ["0x01", validator]),
        zeroAddress,
        fixtureOwner.address,
        "0x",
        [],
      ],
    });
    createProxy = async (salt, installed) => {
      const address = (await client.readContract({
        address: factory,
        abi: kernel.contracts.KernelFactory.abi as Abi,
        functionName: "getAddress",
        args: [initData, salt],
      })) as Address;
      await write(
        factory,
        kernel.contracts.KernelFactory.abi,
        "createAccount",
        [initData, salt],
      );
      if (installed) {
        const init = encodePacked(
          ["address", "bytes"],
          [
            zeroAddress,
            encodeAbiParameters(
              [{ type: "bytes" }, { type: "bytes" }],
              ["0x", "0x"],
            ),
          ],
        );
        await write(address, moduleAbi, "installModule", [
          2n,
          COMPOSABLE_EXECUTOR_ADDRESS,
          init,
        ]);
      }
      return address;
    };
  } else {
    validator = await deploy(nexus.contracts.K1Validator);
    implementation = await deploy(nexus.contracts.Nexus, [
      entryPoint,
      validator,
      fixtureOwner.address,
    ]);
    const bootstrap = await deploy(nexus.contracts.NexusBootstrap, [
      validator,
      fixtureOwner.address,
    ]);
    const factory = await deploy(nexus.contracts.NexusAccountFactory, [
      implementation,
      fixtureOwner.address,
    ]);
    createProxy = async (salt, installed) => {
      const bootstrapData = encodeFunctionData({
        abi: nexus.contracts.NexusBootstrap.abi as Abi,
        functionName: "initNexusWithDefaultValidatorAndOtherModulesNoRegistry",
        args: [
          fixtureOwner.address,
          [],
          installed
            ? [{ module: COMPOSABLE_EXECUTOR_ADDRESS, data: "0x" }]
            : [],
          { module: zeroAddress, data: "0x" },
          [],
          [],
        ],
      });
      const initData = encodeAbiParameters(
        [{ type: "address" }, { type: "bytes" }],
        [bootstrap, bootstrapData],
      );
      const address = (await client.readContract({
        address: factory,
        abi: nexus.contracts.NexusAccountFactory.abi as Abi,
        functionName: "computeAccountAddress",
        args: [initData, salt],
      })) as Address;
      await write(
        factory,
        nexus.contracts.NexusAccountFactory.abi,
        "createAccount",
        [initData, salt],
      );
      return address;
    };
  }
  const create = async (salt: Hex, installed = true) => {
    const address = await createProxy(salt, installed);
    return fundSmartAccount(
      client,
      wallet,
      kind,
      entryPoint,
      validator,
      address,
    );
  };
  return { implementation, validator, entryPoint, create };
}

async function fundSmartAccount(
  client: PublicClient,
  wallet: WalletClient,
  kind: "nexus" | "kernel",
  entryPoint: Address,
  validator: Address,
  address: Address,
) {
  await client.waitForTransactionReceipt({
    hash: await wallet.sendTransaction({
      account: fixtureOwner,
      chain: null,
      to: address,
      value: 10n ** 18n,
    }),
  });
  const abi = nexus.contracts.EntryPoint.abi as Abi;
  const signOperation = async (
    calls: readonly TransactionAction[],
    nonce: bigint,
    validSignature: boolean,
  ) => {
    const op = fixtureOperation(address, calls, nonce);
    const userOpHash = (await client.readContract({
      address: entryPoint,
      abi,
      functionName: "getUserOpHash",
      args: [op],
    })) as Hex;
    op.signature = await fixtureOwner.signMessage({
      message: { raw: validSignature ? userOpHash : defaultSalt },
    });
    return { op, userOpHash };
  };
  const submitUserOperations = async (
    operations: readonly (readonly TransactionAction[])[],
    validSignature = true,
  ) => {
    const nonce = (await client.readContract({
      address: entryPoint,
      abi,
      functionName: "getNonce",
      args: [address, 0n],
    })) as bigint;
    const signed = await Promise.all(
      operations.map((calls, index) =>
        signOperation(calls, nonce + BigInt(index), validSignature),
      ),
    );
    const transactionHash = await wallet.writeContract({
      account: fixtureOwner,
      chain: null,
      address: entryPoint,
      abi,
      functionName: "handleOps",
      args: [signed.map(({ op }) => op), fixtureOwner.address],
      gas: 15_000_000n,
    });
    return {
      transactionHash,
      userOpHashes: signed.map(({ userOpHash }) => userOpHash),
    };
  };
  const submitUserOperation = async (
    calls: readonly TransactionAction[],
    validSignature = true,
  ) => {
    const { transactionHash, userOpHashes } = await submitUserOperations(
      [calls],
      validSignature,
    );
    return { transactionHash, userOpHash: userOpHashes[0] };
  };
  const submit = async (
    calls: readonly TransactionAction[],
    validSignature = true,
  ) => {
    if (kind === "nexus")
      return (await submitUserOperation(calls, validSignature)).transactionHash;
    return wallet.sendTransaction({
      account: fixtureOwner,
      chain: null,
      to: address,
      data: encodeErc7579Execution(calls),
      gas: 15_000_000n,
    });
  };
  const owner = async () =>
    kind === "nexus"
      ? client.readContract({
          address: validator,
          abi: nexus.contracts.K1Validator.abi as Abi,
          functionName: "getOwner",
          args: [address],
        })
      : client.readContract({
          address: validator,
          abi: kernel.contracts.ECDSAValidator.abi as Abi,
          functionName: "ecdsaValidatorStorage",
          args: [address],
        });
  return {
    address,
    entryPoint,
    validator,
    submit,
    submitUserOperation,
    submitUserOperations,
    owner,
  };
}
