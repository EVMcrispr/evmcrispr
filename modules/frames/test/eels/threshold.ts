// Raw negative controls intentionally bypass offline policy checks. Public test keys only.
import {
  finalizeProofFrameTransaction,
  type LeanSphincsSigner,
  leanSphincs,
  proofFrameCandidate,
  reviewProofFrameTransaction,
} from "@evmcrispr/viem-frames";
import {
  type Address,
  encodeAbiParameters,
  type Hex,
  padHex,
  parseAbiParameters,
  zeroAddress,
  zeroHash,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { thresholdFrameValidatorBytecode } from "../../src/contracts/artifacts";
import type { Builders, Call, Case } from "./run";
import { leanSphincsTestSigner } from "./signer";

const alice = privateKeyToAccount(padHex("0x01"));
const bob = privateKeyToAccount(padHex("0x02"));
const other = privateKeyToAccount(padHex("0x03"));
export type Identity = typeof alice | LeanSphincsSigner;
export function signProofs(signers: Identity[], hash: Hex) {
  return Promise.all(
    signers.map(async (signer): Promise<Hex> => {
      if (!("address" in signer)) return signer.sign(`${hash}00000000`);
      const sig = await signer.sign({ hash });
      return `0x${sig.endsWith("1b") ? "00" : "01"}${sig.slice(2, -2)}`;
    }),
  );
}

const secp = proofFrameCandidate.provisionalVerifiers.secp256k1;

export async function thresholdFixture({
  account,
  deploy,
  verify,
  profile,
  receiver,
}: Builders) {
  const validator = await deploy(thresholdFrameValidatorBytecode);
  const maxFee = profile.fees.maxFeeWei;
  const install = (
    threshold: number,
    keys: Hex[],
    sponsoredSender: Address = zeroAddress,
    cap = maxFee,
  ) =>
    account(
      0,
      validator,
      encodeAbiParameters(
        parseAbiParameters(
          "uint8, bytes[], address[], uint256, uint256, address",
        ),
        [threshold, keys, [receiver], 19n, cap, sponsoredSender],
      ),
    );
  const select = (flags = 3, target: Address | null = null): Call => ({
    ...verify(validator, flags),
    target,
    limits: { execution: 500000n, state: 0n },
  });
  async function sign(
    sender: Address,
    nonce: bigint,
    signers: Identity[],
    calls: Call[],
    fee = maxFee,
    wrongVerifier = false,
  ) {
    const proofs = signers.map((signer) => {
      const pq = !("address" in signer);
      return {
        mode: 3 as const,
        flags: 0,
        valueWei: 0n,
        limits: { execution: pq ? leanSphincs.executionGas : 3100n, state: 0n },
        target: pq && !wrongVerifier ? leanSphincs.verifier : secp,
        key: pq ? signer.publicKey : padHex(signer.address),
        message: zeroHash,
        proofLength: pq ? leanSphincs.signatureBytes : 65,
      };
    });
    const review = reviewProofFrameTransaction({
      ...profile,
      sender,
      nonce,
      fees: { ...profile.fees, maxFeeWei: fee },
      frames: [...proofs, ...calls],
    });
    const signatures = await signProofs(signers, review.sigHash);
    const { rawTransaction: raw, txHash: hash } = finalizeProofFrameTransaction(
      review,
      signatures,
    );
    return { raw, hash };
  }
  return { validator, install, select, sign, maxFee };
}

export async function thresholdCases(builders: Builders, tests: Case[]) {
  const { rejected, send } = builders;
  const { install, select, sign, maxFee } = await thresholdFixture(builders);
  const pq = await leanSphincsTestSigner();
  const keys = [alice.address, bob.address];
  const sender = await install(2, keys);
  const either = await install(1, keys);
  const mixed = [...keys, pq.publicKey];
  const flexible = await install(2, mixed);
  const overlap = await install(1, [alice.address, other.address], sender);
  const payer = await install(1, [other.address], sender);
  const pair = [alice, bob];
  const calls = [select(), send(7n), send(12n)];

  for (const [label, signers] of [
    ["one short", [alice]],
    ["duplicate proof", [alice, alice]],
    ["unknown signer", [alice, other]],
  ] as const) {
    tests.push({
      label,
      ...(await sign(sender, 2n, [...signers], calls)),
      ...rejected,
      claimKeys: keys,
    });
  }
  for (const [label, frames] of [
    ["aggregate overspend", [select(), send(7n), send(13n)]],
    [
      "late denied target",
      [select(), send(7n), { ...send(12n), target: other.address }],
    ],
    ["late calldata", [select(), send(7n), { ...send(12n), data: "0x01" }]],
    ["self transfer", [select(), { ...send(7n), target: null }]],
    ["zero transfer", [select(), send(0n)]],
    ["DEFAULT tail", [...calls, { ...send(0n), mode: 0 }]],
    ["extra approval", [select(), select(1), send(7n)]],
    ["payment to sender", [select(2), select(1), send(7n)]],
    ["no transfers", [select()]],
    [
      "too many transfers",
      [select(), ...Array.from({ length: 17 }, () => send(1n))],
    ],
    ["transfer approval scope", [select(), { ...send(7n), flags: 1 }]],
    [
      "different payer module",
      [
        select(2),
        { ...builders.verify(builders.validator, 1), target: payer },
        send(7n),
      ],
    ],
  ] satisfies [string, Call[]][]) {
    tests.push({
      label,
      ...(await sign(sender, 2n, pair, frames)),
      ...rejected,
    });
  }
  // The sender approves execution, then the payer must independently authorize payment.
  for (const [label, target, signers, claimKeys] of [
    ["overlapping policies", overlap, [...pair, other], keys],
    ["missing payer claim", payer, pair, [...keys, other.address]],
  ] as const) {
    tests.push({
      label,
      ...(await sign(
        sender,
        2n,
        [...signers],
        [select(2), select(1, target), send(7n)],
      )),
      ...rejected,
      approvals: [2],
      claimKeys,
    });
  }
  const success = { approvals: [3], status: [1, 1, 1, 1, 1], transferred: 19 };
  tests.push(
    {
      label: "fee above cap",
      ...(await sign(sender, 2n, pair, calls, maxFee + 1n)),
      ...rejected,
    },
    {
      label: "1 of 2 secp",
      ...(await sign(either, 2n, [bob], calls)),
      ...success,
      status: [1, 1, 1, 1],
      claimKeys: keys,
    },
    {
      label: "2 of 2 secp",
      ...(await sign(sender, 2n, pair, calls)),
      ...success,
      claimKeys: keys,
    },
    {
      label: "wrong verifier",
      ...(await sign(flexible, 2n, [alice, pq], calls, maxFee, true)),
      reject: "proof frame claim does not hold",
      approvals: [],
      claims: 0,
    },
    {
      label: "2 of 3 mixed",
      ...(await sign(flexible, 2n, [alice, pq], calls)),
      ...success,
      claimKeys: mixed,
    },
  );
}
