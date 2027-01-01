/** Local Anvil only. Enable and initialize the adapter with native Safe signatures. */
import {
  buildSafeTx,
  encodeExecTransaction,
  signableHashes,
  transactionSignable,
} from "@evmcrispr/module-safe/transactions";
import type { TransactionAction } from "@evmcrispr/sdk";
import { ERC7579_SMART_ABI } from "@evmcrispr/sdk/onchain/compiler";
import {
  type Abi,
  type Address,
  concatHex,
  encodeFunctionData,
  encodePacked,
  type Hex,
  keccak256,
  type PublicClient,
  parseAbi,
  type WalletClient,
  zeroAddress,
} from "viem";
import { entryPoint07Abi, entryPoint07Address } from "viem/account-abstraction";
import { mnemonicToAccount } from "viem/accounts";
import nexus from "./fixtures/nexus.json";
import fixture from "./fixtures/safe7579.json";
import { fixtureOperation, fixtureOwner } from "./smart-account";

const { contracts } = fixture;
const safeAbi = parseAbi([
  "function setup(address[],uint256,address,bytes,address,address,uint256,address)",
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
  "function nonce() view returns (uint256)",
  "function enableModule(address)",
  "function disableModule(address,address)",
  "function setFallbackHandler(address)",
]);
const adapterAbi = contracts.Safe7579.abi as Abi;
const from = { account: fixtureOwner, chain: null, gas: 15_000_000n };
async function mined(client: PublicClient, hash: Hex) {
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success")
    throw new Error(`Fixture transaction reverted: ${hash}`);
  return receipt;
}

// The adapter hardcodes v0.7. Reproduce the upstream deployment with Anvil's
// deterministic deployment proxy so the constructor creates SenderCreator.
export async function deployEntryPoint07(
  client: PublicClient,
  wallet: WalletClient,
) {
  if (!(await client.getCode({ address: entryPoint07Address }))) {
    const salt =
      "0x90d8084deab30c2a37c45e8d47f49f2f7965183cb6990a98943ef94940681de3";
    await mined(
      client,
      await wallet.sendTransaction({
        ...from,
        to: "0x4e59b44847b379578588920cA78FbF26c0B4956C",
        data: concatHex([salt, contracts.EntryPoint.bytecode as Hex]),
      }),
    );
    if (!(await client.getCode({ address: entryPoint07Address })))
      throw new Error("Missing canonical EntryPoint deployment");
  }
  return entryPoint07Address;
}

export async function deploySafe7579(
  client: PublicClient,
  wallet: WalletClient,
  {
    missing,
    validator: installValidator = true,
    shared,
    ownerIndices = [0, 1, 2],
    threshold = 2,
    validatorIndex = 3,
  }: {
    missing?: "module" | "handler" | "initialization" | "plain";
    validator?: boolean;
    shared?: { singleton: Address; adapter: Address; validator: Address };
    ownerIndices?: readonly number[];
    threshold?: number;
    validatorIndex?: number;
  } = {},
) {
  const deploy = async (artifact: { bytecode: string }, args: Hex = "0x") => {
    const { contractAddress } = await mined(
      client,
      await wallet.sendTransaction({
        ...from,
        data: concatHex([artifact.bytecode as Hex, args]),
      }),
    );
    if (!contractAddress) throw new Error("Missing fixture deployment address");
    return contractAddress;
  };
  const entryPoint = await deployEntryPoint07(client, wallet);
  const chainId = await client.getChainId();
  const singleton = shared?.singleton ?? (await deploy(contracts.Safe));
  const adapter = shared?.adapter ?? (await deploy(contracts.Safe7579));
  const validator =
    shared?.validator ?? (await deploy(nexus.contracts.K1Validator));
  const address = await deploy(
    contracts.SafeProxy,
    encodePacked(["uint256"], [BigInt(singleton)]),
  );
  const signer = (addressIndex: number) =>
    mnemonicToAccount(
      "test test test test test test test test test test test junk",
      { addressIndex },
    );
  const owners = ownerIndices.map(signer);
  const validatorSigner = signer(validatorIndex);
  const signatures = async (hash: Hex, enough = true) => {
    const required = Number(
      await client.readContract({
        address,
        abi: safeAbi,
        functionName: "getThreshold",
      }),
    );
    const current = await client.readContract({
      address,
      abi: safeAbi,
      functionName: "getOwners",
    });
    const available = owners.filter((key) => current.includes(key.address));
    if (available.length < required)
      throw Error("Insufficient current fixture keys");
    return concatHex(
      await Promise.all(
        available
          .slice(0, enough ? required : required - 1)
          .sort((a, b) => (BigInt(a.address) < BigInt(b.address) ? -1 : 1))
          .map((owner) => owner.sign({ hash })),
      ),
    );
  };
  const send = async (data: Hex, value = 0n) =>
    mined(
      client,
      await wallet.sendTransaction({ ...from, to: address, data, value }),
    );
  await send(
    encodeFunctionData({
      abi: safeAbi,
      functionName: "setup",
      args: [
        owners.map((o) => o.address),
        BigInt(threshold),
        zeroAddress,
        "0x",
        missing === "plain" ? zeroAddress : adapter,
        zeroAddress,
        0n,
        zeroAddress,
      ],
    }),
  );
  await send("0x", 10n ** 18n);
  async function native(action: TransactionAction, enough = true) {
    const nonce = await client.readContract({
      address,
      abi: safeAbi,
      functionName: "nonce",
    });
    const tx = buildSafeTx([action], nonce);
    const { finalHash } = signableHashes(
      transactionSignable(chainId, address, tx),
    );
    const { data } = encodeExecTransaction(
      address,
      tx,
      await signatures(finalHash, enough),
    );
    return send(data!);
  }
  if (missing !== "plain")
    await native({
      to: address,
      data: encodeFunctionData({
        abi: safeAbi,
        functionName: "enableModule",
        args: [adapter],
      }),
    });
  if (missing !== "plain" && missing !== "initialization")
    await native({
      to: address,
      data: encodeFunctionData({
        abi: adapterAbi,
        functionName: "initializeAccount",
        args: [
          installValidator
            ? [
                {
                  module: validator,
                  moduleType: 1n,
                  initData: validatorSigner.address,
                },
              ]
            : [],
          { registry: zeroAddress, attesters: [], threshold: 0 },
        ],
      }),
    });
  // Remove exactly one role after successful initialization, so each
  // negative case keeps the other role and validator configuration intact.
  if (missing === "module")
    await native({
      to: address,
      data: encodeFunctionData({
        abi: safeAbi,
        functionName: "disableModule",
        args: ["0x0000000000000000000000000000000000000001", adapter],
      }),
    });
  if (missing === "handler")
    await native({
      to: address,
      data: encodeFunctionData({
        abi: safeAbi,
        functionName: "setFallbackHandler",
        args: [zeroAddress],
      }),
    });
  const endpoint = { address: entryPoint, abi: entryPoint07Abi };
  async function sign(
    operations: readonly (readonly TransactionAction[])[],
    authority: "owners" | "validator",
    valid = true,
  ) {
    const selected = authority === "validator";
    if (
      selected &&
      !(await client.readContract({
        address,
        abi: ERC7579_SMART_ABI,
        functionName: "isModuleInstalled",
        args: [1n, validator, "0x"],
      }))
    )
      throw new Error("Selected validator is not installed");
    const key = selected ? BigInt(validator) << 32n : 0n;
    const nonce = await client.readContract({
      ...endpoint,
      functionName: "getNonce",
      args: [address, key],
    });
    return Promise.all(
      operations.map(async (calls, index) => {
        const op = fixtureOperation(address, calls, nonce + BigInt(index));
        const userOpHash = await client.readContract({
          ...endpoint,
          functionName: "getUserOpHash",
          args: [op],
        });
        if (selected) {
          op.signature = await (valid
            ? validatorSigner
            : signer(validatorIndex === 0 ? 1 : 0)
          ).signMessage({
            message: { raw: userOpHash },
          });
        } else {
          op.signature = encodePacked(["uint48", "uint48"], [0, 0]);
          const [data] = (await client.readContract({
            address: adapter,
            abi: adapterAbi,
            functionName: "getSafeOp",
            args: [op, entryPoint],
          })) as [Hex, number, number, Hex];
          op.signature = concatHex([
            op.signature,
            await signatures(keccak256(data), valid),
          ]);
        }
        return { op, userOpHash };
      }),
    );
  }
  async function handleOps(signed: Awaited<ReturnType<typeof sign>>) {
    const hash = await wallet.writeContract({
      ...from,
      ...endpoint,
      functionName: "handleOps",
      args: [signed.map((s) => s.op), fixtureOwner.address],
    });
    return client.waitForTransactionReceipt({ hash });
  }
  return {
    address,
    entryPoint,
    singleton,
    adapter,
    validator,
    validatorSigner,
    owners,
    native,
    sign,
    handleOps,
  };
}
