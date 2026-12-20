import { type Hex, padHex, recoverAddress, sliceHex } from "viem";
import { decodeProofFrameTransaction } from "./proof-frames";
import {
  checkDeployment,
  type ProofFrameDeployment,
  type ProofFrameRpc,
  pinDeployment,
} from "./proof-profile";
import {
  decodeProofFrameReceipt,
  type ProofFrameReceipt,
} from "./proof-receipt";
import {
  type ProofFrameReview,
  requestProofFrameTransaction,
  requireSelfPaidReview,
} from "./proof-review";

export interface ProofFrameHost {
  deployment: ProofFrameDeployment;
  request: ProofFrameRpc;
  rehearse: (review: ProofFrameReview) => Promise<boolean>;
  provider: (review: ProofFrameReview) => Promise<Hex | readonly Hex[]>;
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

async function verifySigner(raw: Hex, hash: Hex, key: Hex) {
  const frame = decodeProofFrameTransaction(raw).frames[0];
  if (frame.mode !== 3) throw new Error("Missing secp256k1 proof");
  const yParity = Number(sliceHex(frame.proof, 0, 1));
  const r = sliceHex(frame.proof, 1, 33);
  const s = sliceHex(frame.proof, 33);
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

/** Send only over a separately verified host transport, with no RPC defaults. */
export async function sendProofFrameTransaction(
  review: ProofFrameReview,
  host: ProofFrameHost,
): Promise<ProofFrameResult> {
  const key = requireSelfPaidReview(review);
  const {
    deployment,
    request,
    rehearse,
    provider,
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

  // Callback errors can include credentials, full request bodies and endpoints.
  async function invoke<T>(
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
  const read: ProofFrameRpc = (q) => invoke("RPC", () => request(q));
  await checkDeployment(pin, read);
  if ((await invoke("rehearsal", () => rehearse(review))) !== true)
    throw new Error("Proof frame rehearsal refused");
  if (revalidate)
    await invoke("revalidation", () => revalidate(review, "sign"));
  const { rawTransaction } = await requestProofFrameTransaction(
    review,
    pin,
    read,
    (r) => invoke("provider", () => provider(r)),
  );
  const { txHash } = review;
  await verifySigner(rawTransaction, review.sigHash, key);
  for (let retries = 0; ; retries++) {
    if (retries > 0 && preflight) await checkDeployment(pin, read);
    if (
      preflight &&
      (await invoke("preflight", () => preflight(rawTransaction, review))) !==
        true
    )
      throw new Error("Signed proof frame preflight refused");
    if (revalidate)
      await invoke("revalidation", () => revalidate(review, "send"));
    await checkDeployment(pin, read);
    const hash = await invoke("submission", () => send(rawTransaction, review));
    if (typeof hash !== "string" || hash.toLowerCase() !== txHash.toLowerCase())
      throw new Error("Proof frame transaction hash mismatch");
    if (onSent) await invoke("notification", () => onSent(txHash));
    const receipt = await invoke("receipt", () => wait(txHash));
    if (receipt !== "dropped")
      return {
        ...decodeProofFrameReceipt(review, receipt),
        preflight: preflight ? "passed" : "unavailable",
      };
    if (retries >= maxRetries)
      throw new Error("Proof frame transaction dropped");
  }
}
