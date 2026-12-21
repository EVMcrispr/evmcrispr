import {
  type ProofFrameRequest,
  proofFrameCandidate,
} from "@evmcrispr/viem-frames";
import {
  type Address,
  encodeAbiParameters,
  encodeFunctionData,
  type Hex,
  padHex,
  parseAbi,
  parseAbiParameters,
  zeroAddress,
  zeroHash,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";

import type { Accounts } from "./transition";

export type { Accounts } from "./transition";
export type Seed = {
  profile: "kernel" | "nexus" | "plain" | "safe7579" | "protected";
  genesisHash: Hex;
  account: Address;
  entryPoint: Address;
  owners: Address[];
  threshold: number;
  validator?: Address;
  validatorSigner?: Address;
  alloc: Accounts;
};
export type ProofSigner = Pick<
  ReturnType<typeof mnemonicToAccount>,
  "address" | "sign"
>;

// Anvil 1.7.1, genesis timestamp 1800000000, one second per block.
// Bind the entire installed state (all code, storage, balances and nonces)
// and public authority descriptor. A fixture change requires requalification.
const pins: Record<Seed["profile"], string> = {
  kernel: "76c49207fea03f00587e9d4b8d105d4ecff8afe9525a9d9ae65091f4abfd7551",
  nexus: "ead25399bb759b9a0476215c99fbf810c61a53ee6d092a484067623d9b8af4fe",
  plain: "bd5cf0d7342dce885cad31f7cd549cf414155a18998d3d153f8f726cf992edde",
  safe7579: "9244cae4534b59b88d3b2cf82e5a30ca548f1b19219390e13bb071e9bbe41bff",
  protected: "b1cbe12e524f51d8dec3b62863896915834af3a104625e4af84df23ac21a93a3",
};
export function assertSeed(seed: Seed) {
  const serialized = JSON.stringify(seed, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
  if (Bun.SHA256.hash(serialized, "hex") !== pins[seed.profile])
    throw Error("Unexpected native wallet fixture");
}

export function fixtureSigners(seed: Seed): ProofSigner[] {
  assertSeed(seed);
  const addresses = [
    ...seed.owners,
    ...(seed.validatorSigner ? [seed.validatorSigner] : []),
  ];
  return addresses.map((expected, addressIndex) => {
    const { address, sign } = mnemonicToAccount(
      "test test test test test test test test test test test junk",
      { addressIndex },
    );
    if (address !== expected) throw Error("Unknown fixture signer");
    return { address, sign };
  });
}

const abi = parseAbi([
  "function verifyKernel((address target,uint256 value)[] payments)",
  "function verifyNexus()",
  "function verifySafe(address validator,address[] signers)",
  "function execute(bytes32,bytes)",
]);
export function walletRequest(
  seed: Seed,
  nonce: bigint,
  calls: { to: Address; value: bigint }[],
  maxFeeWei: bigint,
  signers: Address[],
  validator?: Address,
): ProofFrameRequest {
  assertSeed(seed);
  const { profile, account: sender } = seed;
  const payments = calls.map(({ to: target, value }) => ({ target, value }));
  const data =
    profile === "kernel"
      ? encodeFunctionData({
          abi,
          functionName: "verifyKernel",
          args: [payments],
        })
      : profile === "nexus"
        ? encodeFunctionData({ abi, functionName: "verifyNexus" })
        : encodeFunctionData({
            abi,
            functionName: "verifySafe",
            args: [validator ?? zeroAddress, signers],
          });
  const batch = profile === "kernel" || profile === "protected";
  return {
    chainId: 31337n,
    nonce,
    nonceKeys: [],
    sender,
    fees: { maxFeeWei, maxPriorityFeePerGasWei: 1n },
    blobVersionedHashes: [],
    frames: [
      ...signers.map((address) => ({
        mode: 3 as const,
        flags: 0,
        target: proofFrameCandidate.provisionalVerifiers.secp256k1,
        key: padHex(address),
        message: zeroHash,
        proofLength: 65,
        valueWei: 0n,
        limits: { execution: 3100n, state: 0n },
      })),
      {
        mode: 1,
        flags: 3,
        target: sender,
        valueWei: 0n,
        limits: {
          execution: 100000n - 3100n * BigInt(signers.length),
          state: 0n,
        },
        data,
      },
      ...(batch
        ? [
            {
              mode: 2 as const,
              flags: 0,
              target: sender,
              valueWei: 0n,
              limits: {
                execution: profile === "kernel" ? 1000000n : 2000000n,
                state: 500000n,
              },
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
          ]
        : calls.map(({ to, value }, i) => ({
            mode: 2 as const,
            flags: i === calls.length - 1 ? 0 : 4,
            target: to,
            valueWei: value,
            data: "0x" as const,
            limits: { execution: 100000n, state: 500000n },
          }))),
    ],
  };
}
