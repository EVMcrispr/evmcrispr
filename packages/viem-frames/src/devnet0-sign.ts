import {
  type Address,
  concatHex,
  type Hex,
  isAddress,
  keccak256,
  padHex,
  size,
  sliceHex,
  zeroHash,
} from "viem";
import {
  type Devnet0Review,
  decodeDevnet0Transaction,
  finalizeDevnet0Transaction,
  hashDevnet0Transaction,
  requireDevnet0Review,
} from "./devnet0";
import type { ProofFrameRequest, ProofFrameTransaction } from "./proof-frames";
import {
  checkDeployment,
  jointDevnet0,
  leanSphincs,
  type ProofFrameRpc,
  proofFrameCandidate,
} from "./proof-profile";
import { invoke, type LeanSphincsSigner, verifySecp256k1 } from "./proof-send";

const pq = leanSphincs.verifier;
const secp = proofFrameCandidate.provisionalVerifiers.secp256k1;
const pqLength = leanSphincs.publicKeyBytes + leanSphincs.signatureBytes;

function identity(
  f:
    | ProofFrameRequest["frames"][number]
    | ProofFrameTransaction["frames"][number],
) {
  if (f?.mode !== 3) throw Error("Missing Devnet 0 proof");
  const length = "proofLength" in f ? f.proofLength : size(f.proof);
  if (
    f.target?.toLowerCase() === pq &&
    length === pqLength &&
    f.limits.execution >= leanSphincs.executionGas
  )
    return pq;
  if (
    f.target?.toLowerCase() === secp &&
    length === 65 &&
    f.limits.execution >= 3100n &&
    /^0x0{24}[0-9a-f]{40}$/i.test(f.key)
  )
    return secp;
  throw Error("Unsupported Devnet 0 protocol proof");
}

const extended = (hash: Hex) => concatHex([hash, "0x00000000"]);

/** Check the frozen Devnet 0 chain, genesis and fork with uncached reads. */
export function verifyDevnet0Network(request: ProofFrameRpc) {
  return checkDeployment(jointDevnet0, request);
}

/** Verify protocol signatures only. This does not establish account authorization. */
export async function verifyDevnet0Signatures(
  transaction: ProofFrameTransaction,
  verify?: LeanSphincsSigner["verify"],
  signal?: AbortSignal,
) {
  const tx = structuredClone(transaction);
  const { sigHash, proofs } = hashDevnet0Transaction(tx);
  if (tx.chainId !== jointDevnet0.chainId || !proofs.length)
    throw Error("Expected signed Devnet 0 frames");
  for (const frame of tx.frames) {
    if (frame.mode !== 3) break;
    const hash = frame.message === zeroHash ? sigHash : frame.message;
    if (identity(frame) === secp) {
      await invoke(signal, "verification", () =>
        verifySecp256k1(frame.proof, hash, frame.key),
      );
    } else {
      const pk = sliceHex(frame.proof, 0, leanSphincs.publicKeyBytes);
      const signature = sliceHex(frame.proof, leanSphincs.publicKeyBytes);
      if (
        keccak256(pk) !== frame.key.toLowerCase() ||
        !verify ||
        (await invoke(signal, "verification", () =>
          verify(pk, extended(hash), signature, signal),
        )) !== true
      )
        throw Error("Invalid Devnet 0 leanSPHINCS proof");
    }
  }
}

export type Devnet0Signer =
  | LeanSphincsSigner
  | {
      address: Address;
      /** Return yParity (0 or 1), r and s in that order. */
      sign(hash: Hex, signal?: AbortSignal): Promise<Hex>;
    };

/** Sign an explicitly approved self-paid request. The operator owns rehearsal,
 * account checks and transport. No bytes are submitted by this function. */
export async function signDevnet0Transaction(
  review: Devnet0Review,
  {
    request,
    signer,
    signal,
  }: { request: ProofFrameRpc; signer: Devnet0Signer; signal?: AbortSignal },
) {
  requireDevnet0Review(review);
  const [first, approval, ...calls] = review.request.frames;
  if (
    first?.mode !== 3 ||
    first.message !== zeroHash ||
    approval?.mode !== 1 ||
    approval.flags !== 3 ||
    !calls.length ||
    calls.some(
      (f) => (f.mode !== 0 && f.mode !== 2) || (f.flags !== 0 && f.flags !== 4),
    )
  )
    throw Error("Expected a self-paid Devnet 0 review");
  const verifier = identity(first);
  const read: ProofFrameRpc = (q) => invoke(signal, "RPC", () => request(q));
  const key = first.key.toLowerCase();
  const sign = signer.sign.bind(signer);
  let verify: LeanSphincsSigner["verify"] | undefined;
  let pk: Hex | undefined;
  if ("publicKey" in signer) {
    pk = signer.publicKey;
    if (
      verifier !== pq ||
      !/^0x[0-9a-f]{72}$/i.test(pk) ||
      /^0x0+$/.test(pk) ||
      keccak256(pk) !== key
    )
      throw Error("Devnet 0 signer mismatch");
    verify = signer.verify.bind(signer);
  } else if (
    verifier !== secp ||
    !isAddress(signer.address) ||
    padHex(signer.address).toLowerCase() !== key
  )
    throw Error("Devnet 0 signer mismatch");
  await verifyDevnet0Network(read);
  const signature = await invoke(signal, "signing", () => {
    if (
      "publicKey" in signer
        ? signer.publicKey !== pk
        : padHex(signer.address).toLowerCase() !== key
    )
      throw Error("Signer changed");
    return sign(pk ? extended(review.sigHash) : review.sigHash, signal);
  });
  if (
    typeof signature !== "string" ||
    !/^0x[0-9a-f]+$/i.test(signature) ||
    signature.length !== 2 + 2 * (pk ? leanSphincs.signatureBytes : 65)
  )
    throw Error("Invalid Devnet 0 signature");
  const result = finalizeDevnet0Transaction(review, [
    pk ? concatHex([pk, signature]) : signature,
  ]);
  await verifyDevnet0Signatures(
    decodeDevnet0Transaction(result.serialized),
    verify,
    signal,
  );
  await verifyDevnet0Network(read);
  return result;
}
