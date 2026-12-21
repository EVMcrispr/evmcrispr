import { type Hex, padHex, recoverAddress, sliceHex } from "viem";
import { decodeProofFrameTransaction } from "./proof-frames";
import {
  checkDeployment,
  leanSphincs,
  type ProofFrameDeployment,
  type ProofFrameRpc,
  pinDeployment,
} from "./proof-profile";
import {
  decodeProofFrameReceipt,
  type ProofFrameReceipt,
} from "./proof-receipt";
import {
  canonicalProof,
  finalizeProofFrameTransaction,
  type ProofFrameReview,
  requestProofFrameTransaction,
  requireSelfPaidReview,
} from "./proof-review";

export interface ProofFrameHost {
  deployment: ProofFrameDeployment;
  request: ProofFrameRpc;
  rehearse: (review: ProofFrameReview) => Promise<boolean>;
  provider: (
    review: ProofFrameReview,
    signal?: AbortSignal,
  ) => Promise<Hex | readonly Hex[]>;
  /** Required for leanSPHINCS. Verify locally over the extended 36-byte message. */
  verifyLeanSphincs?: LeanSphincsSigner["verify"];
  /** Throw if account, nonce, or any other host-side assumption has changed. */
  revalidate?: (
    review: ProofFrameReview,
    stage: "sign" | "send",
  ) => Promise<void>;
  preflight?: (raw: Hex, review: ProofFrameReview) => Promise<boolean>;
  send: (raw: Hex, review: ProofFrameReview) => Promise<Hex>;
  onSent?: (txHash: Hex) => void;
  wait: (txHash: Hex) => Promise<ProofFrameReceipt | "dropped">;
  signal?: AbortSignal;
  /** Additional attempts after an explicit drop. Defaults to zero, at most three. */
  maxRetries?: number;
}

export type ProofFrameResult = ReturnType<typeof decodeProofFrameReceipt> & {
  preflight: "unavailable" | "passed";
};

const ORDER =
  0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

export async function verifySecp256k1(proof: Hex, hash: Hex, key: Hex) {
  const yParity = Number(sliceHex(proof, 0, 1));
  const r = sliceHex(proof, 1, 33);
  const s = sliceHex(proof, 33);
  if (
    yParity > 1 ||
    BigInt(r) === 0n ||
    BigInt(r) >= ORDER ||
    BigInt(s) === 0n ||
    BigInt(s) > ORDER / 2n
  )
    throw new Error("Noncanonical secp256k1 proof");
  const signer = await recoverAddress({ hash, signature: { yParity, r, s } });
  if (padHex(signer).toLowerCase() !== key.toLowerCase())
    throw new Error("Proof signer differs from the review");
}

function cancelled() {
  return new DOMException("Proof frame request cancelled", "AbortError");
}

// Callback errors can include credentials, full request bodies and endpoints.
export async function invoke<T>(
  signal: AbortSignal | undefined,
  stage: string,
  fn: () => Promise<T> | T,
): Promise<T> {
  if (signal?.aborted) throw cancelled();
  try {
    const answer = await fn();
    if (signal?.aborted) throw cancelled();
    return answer;
  } catch (error) {
    if (
      signal?.aborted ||
      (error instanceof Error && error.name === "AbortError")
    )
      throw cancelled();
    throw new Error(`Proof frame ${stage} failed`);
  }
}

/** Host-side signer. Private material stays within the implementation. */
export interface LeanSphincsSigner {
  readonly publicKey: Hex;
  sign(message: Hex, signal?: AbortSignal): Promise<Hex>;
  verify(
    publicKey: Hex,
    message: Hex,
    signature: Hex,
    signal?: AbortSignal,
  ): Promise<boolean>;
}

function leanMessage(review: ProofFrameReview): Hex {
  return `${review.sigHash}00000000`;
}

function exactHex(value: unknown, length: number): value is Hex {
  return (
    typeof value === "string" &&
    value.length === 2 + 2 * length &&
    /^0x[0-9a-fA-F]+$/.test(value)
  );
}

/** Pin the signer's public identity and methods before accepting a review. */
export function leanSphincsProvider(signer: LeanSphincsSigner) {
  const { publicKey, sign, verify } = signer;
  if (
    !exactHex(publicKey, leanSphincs.publicKeyBytes) ||
    /^0x0+$/.test(publicKey)
  )
    throw new Error("Invalid leanSPHINCS public key");
  if (typeof sign !== "function" || typeof verify !== "function")
    throw new Error("Invalid leanSPHINCS signer");
  const matches = (key: Hex) =>
    key.toLowerCase() === publicKey.toLowerCase() &&
    signer.publicKey.toLowerCase() === publicKey.toLowerCase();
  return {
    /** Check the pinned public identity without asking for a signature. */
    leanSphincsPublicKey() {
      if (!matches(publicKey)) throw new Error("Signer key changed");
      return publicKey;
    },
    async provider(review: ProofFrameReview, signal?: AbortSignal) {
      const { key, scheme } = requireSelfPaidReview(review);
      if (scheme !== "leanSPHINCS")
        throw new Error("Expected a leanSPHINCS review");
      const signature = await invoke(signal, "signing", () => {
        if (!matches(key)) throw new Error("Signer key changed");
        return sign.call(signer, leanMessage(review), signal);
      });
      if (!exactHex(signature, leanSphincs.signatureBytes))
        throw new Error("Invalid leanSPHINCS signature");
      return [signature];
    },
    async verifyLeanSphincs(
      key: Hex,
      message: Hex,
      signature: Hex,
      signal?: AbortSignal,
    ) {
      return invoke(
        signal,
        "verification",
        async () =>
          exactHex(message, 36) &&
          message.endsWith("00000000") &&
          exactHex(signature, leanSphincs.signatureBytes) &&
          matches(key) &&
          (await verify.call(signer, key, message, signature, signal)) === true,
      );
    },
  };
}

/** Offline proof check only. The account must still authorize this claim. */
export async function verifyProofFrameSignature(
  review: ProofFrameReview,
  rawTransaction: Hex,
  {
    verifyLeanSphincs,
    signal,
  }: Pick<ProofFrameHost, "verifyLeanSphincs" | "signal"> = {},
) {
  if (signal?.aborted) throw cancelled();
  requireSelfPaidReview(review);
  if (typeof rawTransaction !== "string")
    throw new Error("Missing raw transaction");
  await verifyProofFrameSignatures(review, rawTransaction, {
    verifyLeanSphincs,
    signal,
  });
}

/** Check all protocol proofs over the canonical digest. No account or payment checks. */
export async function verifyProofFrameSignatures(
  review: ProofFrameReview,
  answer: Hex | readonly Hex[],
  {
    verifyLeanSphincs,
    signal,
  }: Pick<ProofFrameHost, "verifyLeanSphincs" | "signal"> = {},
) {
  if (signal?.aborted) throw cancelled();
  const result = finalizeProofFrameTransaction(review, answer);
  if (!review.proofs.length) throw new Error("Expected proof frames");
  const { frames } = decodeProofFrameTransaction(result.rawTransaction);
  for (let i = 0; i < review.proofs.length; i++) {
    const identity = canonicalProof(review.request.frames[i]);
    if (!identity) throw new Error("Unsupported proof frame claim");
    const { key, scheme } = identity;
    const frame = frames[i];
    if (frame.mode !== 3) throw new Error("Missing proof");
    if (scheme === "leanSPHINCS") {
      if (
        !verifyLeanSphincs ||
        (await invoke(signal, "verification", () =>
          verifyLeanSphincs(key, leanMessage(review), frame.proof, signal),
        )) !== true
      )
        throw new Error("Invalid leanSPHINCS proof");
    } else await verifySecp256k1(frame.proof, review.sigHash, key);
    if (signal?.aborted) throw cancelled();
  }
  return result;
}

/** Send only over a separately verified host transport, with no RPC defaults. */
export async function sendProofFrameTransaction(
  review: ProofFrameReview,
  host: ProofFrameHost,
): Promise<ProofFrameResult> {
  const { scheme } = requireSelfPaidReview(review);
  const {
    deployment,
    request,
    rehearse,
    provider,
    verifyLeanSphincs,
    revalidate,
    preflight,
    send,
    wait,
    onSent,
    signal,
    maxRetries = 0,
  } = host;
  const pin = pinDeployment(review, deployment);
  if (
    (scheme === "leanSPHINCS" && typeof verifyLeanSphincs !== "function") ||
    ![request, rehearse, provider, send, wait].every(
      (fn) => typeof fn === "function",
    ) ||
    [revalidate, preflight, onSent].some(
      (fn) => fn !== undefined && typeof fn !== "function",
    ) ||
    !Number.isInteger(maxRetries) ||
    maxRetries < 0 ||
    maxRetries > 3
  )
    throw new Error("Invalid proof frame host");

  const read: ProofFrameRpc = (q) => invoke(signal, "RPC", () => request(q));
  await checkDeployment(pin, read);
  if ((await invoke(signal, "rehearsal", () => rehearse(review))) !== true)
    throw new Error("Proof frame rehearsal refused");
  if (revalidate)
    await invoke(signal, "revalidation", () => revalidate(review, "sign"));
  const { rawTransaction } = await requestProofFrameTransaction(
    review,
    pin,
    read,
    (r) =>
      invoke(signal, "provider", () =>
        scheme === "leanSPHINCS" ? provider(r, signal) : provider(r),
      ),
  );
  const { txHash } = review;
  await verifyProofFrameSignature(review, rawTransaction, {
    verifyLeanSphincs,
    signal,
  });
  for (let retries = 0; ; retries++) {
    if (preflight && (scheme === "leanSPHINCS" || retries > 0))
      await checkDeployment(pin, read);
    if (
      preflight &&
      (await invoke(signal, "preflight", () =>
        preflight(rawTransaction, review),
      )) !== true
    )
      throw new Error("Signed proof frame preflight refused");
    if (revalidate)
      await invoke(signal, "revalidation", () => revalidate(review, "send"));
    await checkDeployment(pin, read);
    const hash = await invoke(signal, "submission", () =>
      send(rawTransaction, review),
    );
    if (typeof hash !== "string" || hash.toLowerCase() !== txHash.toLowerCase())
      throw new Error("Proof frame transaction hash mismatch");
    if (onSent) await invoke(signal, "notification", () => onSent(txHash));
    const receipt = await invoke(signal, "receipt", () => wait(txHash));
    if (receipt !== "dropped")
      return {
        ...decodeProofFrameReceipt(review, receipt),
        preflight: preflight ? "passed" : "unavailable",
      };
    if (retries >= maxRetries)
      throw new Error("Proof frame transaction dropped");
  }
}
