// EIP-8141 @ 2a8d5a46. On Devnet 0 proof bytes affect transaction IDs.
import {
  concatHex,
  type Hex,
  keccak256,
  size,
  sliceHex,
  toRlp,
  zeroHash,
} from "viem";
import {
  decodeTransaction,
  encode,
  frameBudget,
  type ProofFrameRequest,
  type ProofFrameTransaction,
  validate,
  wire,
} from "./proof-frames";
import { jointDevnet0 } from "./proof-profile";
import { attachProofs, freeze } from "./proof-review";

export function encodeDevnet0Transaction(transaction: ProofFrameTransaction) {
  const tx = wire(transaction, false, "devnet0");
  validate(tx, false, "devnet0");
  return encode(tx);
}

export function decodeDevnet0Transaction(raw: Hex) {
  return decodeTransaction(raw, "devnet0");
}

export function devnet0Request(
  transaction: ProofFrameTransaction,
): ProofFrameRequest {
  const tx = structuredClone(transaction);
  validate(wire(tx, false, "devnet0"), false, "devnet0");
  return {
    ...tx,
    frames: tx.frames.map((f) => {
      if (f.mode !== 3) return f;
      const { proof, ...fields } = f;
      return { ...fields, proofLength: size(proof) };
    }),
  };
}

function signingInput(tx: ReturnType<typeof wire>) {
  const { claims } = validate(tx, false, "devnet0");
  const signingPreimage = encode(tx, claims);
  const sigHash = keccak256(signingPreimage);
  const proofs = claims.map(
    ({ key, message, claim, proofLength, verifier }) => ({
      key,
      message,
      claim,
      proofLength,
      verifier,
      resolvedClaim: message === zeroHash ? concatHex([key, sigHash]) : claim,
    }),
  );
  return { signingPreimage, sigHash, proofs };
}

/** Offline hash projection, including the specification's chain-1 examples. */
export function devnet0SigningInput(request: ProofFrameRequest) {
  return signingInput(wire(request, true, "devnet0"));
}

export function hashDevnet0Transaction(transaction: ProofFrameTransaction) {
  const tx = wire(transaction, false, "devnet0");
  const input = signingInput(tx);
  const proofDigests = input.proofs.map(({ proofLength }, i) =>
    keccak256(proofLength === 0 ? "0x" : sliceHex(tx.frames[i].data, 64)),
  );
  const witnessHash = keccak256(concatHex(proofDigests));
  const txHash = keccak256(
    concatHex(["0x06", toRlp([input.sigHash, witnessHash])]),
  );
  return {
    ...input,
    proofDigests,
    witnessHash,
    txHash,
    serialized: encode(tx),
  };
}

export function devnet0Budget(
  request: ProofFrameRequest,
  baseFee: bigint,
  blobBaseFee?: bigint,
) {
  return frameBudget("devnet0", request, baseFee, blobBaseFee);
}

const reviews = new WeakSet<Devnet0Review>();

/** This revision has no transaction ID until all proofs have been supplied. */
export function reviewDevnet0Transaction(input: ProofFrameRequest) {
  const request = structuredClone(input);
  if (request.chainId !== jointDevnet0.chainId)
    throw Error("Expected Hegotá Devnet 0 chain ID");
  const review = freeze({
    profileId: jointDevnet0.id,
    request,
    ...devnet0SigningInput(request),
  } as const);
  reviews.add(review);
  return review;
}

export type Devnet0Review = ReturnType<typeof reviewDevnet0Transaction>;

/** Match all fields to the original review. Proof validity is checked separately. */
export function finalizeDevnet0Transaction(
  review: Devnet0Review,
  answer: Hex | readonly Hex[],
) {
  requireDevnet0Review(review);
  const tx =
    typeof answer === "string"
      ? decodeDevnet0Transaction(answer)
      : attachProofs(review, answer);
  const result = hashDevnet0Transaction(tx);
  if (result.signingPreimage !== review.signingPreimage)
    throw Error("Transaction differs from Devnet 0 review");
  return result;
}

export function requireDevnet0Review(review: Devnet0Review) {
  if (!reviews.has(review)) throw Error("Expected original Devnet 0 review");
}
