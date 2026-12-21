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
  kernel: "6d662e54581886f4e9934c4fe1dab2fd88c95d81874c201a6025a517affa16e6",
  nexus: "263911e00813251c0549c11c5352e58d8c48e1220844759760508a399e7a0d3e",
  plain: "52967f05854cca1467cbc62f103d4db119215f3281b72e334978339a6ff63451",
  safe7579: "a0f6d393d1263667d798c9e4e6160e7357f70028eafe3344bede8bcf5e414f4c",
  protected: "8ead91cd5468717c49b50634235d19ac2ee7ce4733918d43c4b0f7cffe0ac83b",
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
  "function verify(bytes) view returns (uint8)",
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
  const payload =
    profile === "kernel"
      ? encodeAbiParameters(
          parseAbiParameters("(address target,uint256 value)[]"),
          [payments],
        )
      : profile === "nexus"
        ? "0x"
        : encodeAbiParameters(parseAbiParameters("address,address[]"), [
            validator ?? zeroAddress,
            signers,
          ]);
  const data = encodeFunctionData({
    abi,
    functionName: "verify",
    args: [payload],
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
