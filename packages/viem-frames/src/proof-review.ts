import type { Hex } from "viem";
import {
  decodeProofFrameTransaction,
  hashProofFrameTransaction,
  type ProofFrameRequest,
  proofFrameSigningInput,
} from "./proof-frames";
import {
  checkDeployment,
  leanSphincs,
  type ProofFrameDeployment,
  type ProofFrameRpc,
  pinDeployment,
  proofFrameCandidate,
} from "./proof-profile";

const reviews = new WeakSet<ProofFrameReview>();

const modes = ["DEFAULT", "VERIFY", "SENDER", "PROOF"] as const;

type Frozen<T> = T extends object
  ? { readonly [K in keyof T]: Frozen<T[K]> }
  : T;

export function freeze<T>(value: T): Frozen<T> {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value as Frozen<T>;
}

/** Snapshot a complete request before showing it or asking for proofs. */
export function reviewProofFrameTransaction(input: ProofFrameRequest) {
  const request = structuredClone(input);
  const signing = proofFrameSigningInput(request);
  const operations = request.frames.map((frame, i) => ({
    flags: frame.flags,
    target: frame.target ?? request.sender,
    executionGas: frame.limits.execution,
    stateGas: frame.limits.state,
    valueWei: frame.valueWei,
    ...(frame.mode === 3
      ? {
          operation: modes[frame.mode],
          proofBytes: frame.proofLength,
          resolvedClaim: signing.proofs[i]!.resolvedClaim,
        }
      : { operation: modes[frame.mode], data: frame.data }),
  }));
  const review = freeze({
    profileId: proofFrameCandidate.id,
    request,
    operations,
    ...signing,
  } as const);
  reviews.add(review);
  return review;
}
export type ProofFrameReview = ReturnType<typeof reviewProofFrameTransaction>;

function requireReview(review: ProofFrameReview) {
  if (!reviews.has(review))
    throw new Error("Use the review returned by reviewProofFrameTransaction");
}

// The host sender and receipt decoder support one self-paid account profile.
export function requireSelfPaidReview(review: ProofFrameReview) {
  requireReview(review);
  const [proof, verify, ...body] = review.request.frames;
  const identity = canonicalProof(proof);
  if (
    !identity ||
    verify?.mode !== 1 ||
    verify.flags !== 3 ||
    !body.length ||
    body.some(
      (f) => (f.mode !== 0 && f.mode !== 2) || (f.flags !== 0 && f.flags !== 4),
    )
  )
    throw new Error("Unsupported self-paid proof frame review");
  return identity;
}

export function canonicalProof(
  proof: ProofFrameReview["request"]["frames"][number],
) {
  if (proof?.mode !== 3 || !/^0x0{64}$/.test(proof.message)) return undefined;
  const { key, target, limits, proofLength } = proof;
  if (
    target?.toLowerCase() === leanSphincs.verifier &&
    limits.execution >= leanSphincs.executionGas &&
    key.length === 2 + leanSphincs.publicKeyBytes * 2 &&
    proofLength === leanSphincs.signatureBytes
  )
    return { key, scheme: "leanSPHINCS" } as const;
  if (
    target?.toLowerCase() ===
      proofFrameCandidate.provisionalVerifiers.secp256k1 &&
    limits.execution >= 3100n &&
    /^0x0{24}[0-9a-fA-F]{40}$/.test(key) &&
    proofLength === 65
  )
    return { key, scheme: "secp256k1" } as const;
  return undefined;
}

export function attachProofs(
  {
    request,
    proofs,
  }: Pick<ProofFrameReview, "request"> & { proofs: readonly unknown[] },
  answer: readonly Hex[],
) {
  if (!Array.isArray(answer) || answer.length !== proofs.length)
    throw new Error("Proof count differs from the review");
  return {
    ...request,
    frames: request.frames.map((frame, i) => {
      if (frame.mode !== 3) return frame;
      const { proofLength, ...fields } = frame;
      const proof: Hex = answer[i];
      if (
        typeof proof !== "string" ||
        proof.length !== 2 + 2 * proofLength ||
        !/^0x[0-9a-fA-F]*$/.test(proof)
      )
        throw new Error(`Invalid proof bytes or length at frame ${i}`);
      return { ...fields, proof };
    }),
  };
}

/** Check the full signing preimage. This says nothing about proof validity. */
export function finalizeProofFrameTransaction(
  review: ProofFrameReview,
  answer: Hex | readonly Hex[],
) {
  requireReview(review);
  const tx =
    typeof answer === "string"
      ? decodeProofFrameTransaction(answer)
      : attachProofs(review, answer);
  const result = hashProofFrameTransaction(tx);
  if (result.signingPreimage !== review.signingPreimage)
    throw new Error("The returned transaction differs from the review");
  return result;
}

/** Gate a host-supplied prover on a pinned deployment. Never sends a transaction. */
export async function requestProofFrameTransaction(
  review: ProofFrameReview,
  deployment: ProofFrameDeployment,
  request: ProofFrameRpc,
  provider: (review: ProofFrameReview) => Promise<Hex | readonly Hex[]>,
) {
  requireReview(review);
  const pin = pinDeployment(review, deployment);
  await checkDeployment(pin, request);
  const result = finalizeProofFrameTransaction(review, await provider(review));
  await checkDeployment(pin, request);
  return result;
}
