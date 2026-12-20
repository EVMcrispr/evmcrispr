import {
  type LeanSphincsSigner,
  leanSphincs,
  type ProofFrameRequest,
  proofFrameBudget,
  proofFrameCandidate,
  reviewProofFrameTransaction,
  verifyProofFrameSignatures,
} from "@evmcrispr/viem-frames";
import {
  type Address,
  encodeAbiParameters,
  encodeFunctionData,
  type Hex,
  padHex,
  parseAbiParameters,
  zeroAddress,
  zeroHash,
} from "viem";
import { frameAccount8286Abi } from "./contracts/artifacts";
import {
  address,
  checkedAccount,
  fields,
  keyBytes,
  list,
  type ThresholdAccount,
} from "./policy-config";

/** Interpret with this exact sender and chain. Only plain native sends are accepted. */
export interface ThresholdIntent {
  chainId: number;
  sender: Address;
  payer: Address;
  senderKeys: readonly Hex[];
  payerKeys: readonly Hex[];
  nonce: bigint;
  fees: ProofFrameRequest["fees"];
  actions: readonly unknown[];
}

export interface ThresholdDeployment {
  sender: ThresholdAccount;
  /** null only when payer equals sender and payerKeys is empty. */
  payer: ThresholdAccount | null;
}

function transfersOf(
  actions: readonly unknown[],
  sender: Address,
  chainId: number,
) {
  return list(actions, 1, 16).map((action) => {
    fields(action, ["to", "value", "from", "chainId"]);
    const { value } = action;
    if (
      ("from" in action && address(action.from) !== sender) ||
      ("chainId" in action && action.chainId !== chainId) ||
      typeof value !== "bigint" ||
      value <= 0n
    )
      throw Error("Expected native send from reviewed account on chain 31337");
    return { to: address(action.to), value };
  });
}

function authority(
  pin: ThresholdAccount,
  keys: readonly Hex[],
  scope: "execution" | "payment" | "execution and payment",
) {
  const { threshold } = pin.policy;
  const selected = list(keys, threshold, threshold).map(keyBytes);
  if (
    new Set(selected).size !== threshold ||
    selected.some((key) => !pin.policy.keys.includes(key))
  )
    throw Error("Expected distinct authorized policy keys");
  return {
    ...pin,
    scope,
    threshold,
    selected: selected.map((key) => {
      const scheme = key.length === 42 ? "secp256k1" : "leanSPHINCS";
      return {
        key,
        scheme,
        verifier: proofFrameCandidate.provisionalVerifiers[scheme],
      } as const;
    }),
  };
}

function proof({
  key,
  scheme,
  verifier,
}: ReturnType<typeof authority>["selected"][number]) {
  const pq = scheme === "leanSPHINCS";
  return {
    mode: 3 as const,
    flags: 0,
    target: verifier,
    valueWei: 0n,
    limits: { execution: pq ? leanSphincs.executionGas : 3100n, state: 0n },
    key: pq ? key : padHex(key),
    message: zeroHash,
    proofLength: pq ? leanSphincs.signatureBytes : 65,
  };
}

function verify({ account, validator, scope }: ReturnType<typeof authority>) {
  const selection = encodeAbiParameters(parseAbiParameters("address,bytes"), [
    validator,
    "0x",
  ]);
  return {
    mode: 1 as const,
    flags: scope === "payment" ? 1 : scope === "execution" ? 2 : 3,
    target: scope === "payment" ? account : null,
    valueWei: 0n,
    limits: { execution: 500000n, state: 0n },
    data: encodeFunctionData({
      abi: frameAccount8286Abi,
      functionName: "verify",
      args: [selection],
    }),
  };
}

type Frozen<T> = T extends () => unknown
  ? T
  : T extends object
    ? { readonly [K in keyof T]: Frozen<T[K]> }
    : T;
function freeze<T>(value: T): Frozen<T> {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value as Frozen<T>;
}

type Verification = { verifyLeanSphincs?: LeanSphincsSigner["verify"] };
const reviews = new WeakMap<object, Verification>();

/** Local transition only. Pins are trusted host expectations, independent of EVML.
 * The signature binds transaction bytes. Account code and configuration remain
 * external assumptions that the host must verify before relying on approvals.
 *
 * Pass only actions interpreted with the trusted account and chain. Discard
 * the originals. Request exactly the threshold of keys in each role, sender
 * first. JSON.stringify(review) shows the proposed effects in decimal wei.
 * worstCaseFeeWei is the signed ceiling. maxCost uses the candidate codec's
 * gas schedule at the fixture base fee and can differ from either client.
 * A recipient contract can run its receive or fallback function. */
export function reviewThresholdTransaction(
  input: ThresholdIntent,
  deployment: ThresholdDeployment,
  verification: Verification = {},
) {
  fields(verification, ["verifyLeanSphincs"]);
  const { verifyLeanSphincs } = verification;
  if (
    verifyLeanSphincs !== undefined &&
    typeof verifyLeanSphincs !== "function"
  )
    throw Error("Invalid leanSPHINCS verifier");
  fields(input, [
    "chainId",
    "sender",
    "payer",
    "senderKeys",
    "payerKeys",
    "nonce",
    "fees",
    "actions",
  ]);
  fields(input.fees, ["maxFeeWei", "maxPriorityFeePerGasWei"]);
  fields(deployment, ["sender", "payer"]);
  const { chainId, nonce } = input;
  if (chainId !== 31337)
    throw Error("Threshold policies require local chain 31337");
  const fees = { ...input.fees };
  const sender = address(input.sender),
    payer = address(input.payer);
  const self = sender === payer;
  const execution = checkedAccount(deployment.sender, sender, zeroAddress);
  const authorities = [
    authority(
      execution,
      input.senderKeys,
      self ? "execution and payment" : "execution",
    ),
  ];
  if (self) {
    if (deployment.payer !== null) throw Error("Unexpected payment account");
    list(input.payerKeys, 0, 0);
  } else {
    if (!deployment.payer) throw Error("Missing payment account");
    const payment = checkedAccount(deployment.payer, payer, sender);
    if (
      payment.validator !== execution.validator ||
      payment.policy.keys.some((key) => execution.policy.keys.includes(key))
    )
      throw Error("Expected same validator and disjoint policy keys");
    authorities.push(authority(payment, input.payerKeys, "payment"));
  }
  const selected = authorities.flatMap((a) => a.selected);
  if (
    selected.some((s) => s.scheme === "leanSPHINCS") &&
    typeof verifyLeanSphincs !== "function"
  )
    throw Error("Missing trusted leanSPHINCS verifier");
  const transfers = transfersOf(input.actions, sender, chainId);
  const totalWei = transfers.reduce((sum, t) => sum + t.value, 0n);
  for (const { policy } of authorities) {
    if (
      totalWei > policy.maxSpend ||
      fees.maxFeeWei > policy.maxFee ||
      transfers.some((t) => !policy.targets.includes(t.to))
    )
      throw Error("Policy denies amount, fee or transfer target");
  }
  const request: ProofFrameRequest = {
    sender,
    nonce,
    fees,
    chainId: BigInt(chainId),
    nonceKeys: [],
    blobVersionedHashes: [],
    frames: [
      ...selected.map(proof),
      ...authorities.map(verify),
      ...transfers.map((t) => ({
        mode: 2 as const,
        flags: 0,
        target: t.to,
        valueWei: t.value,
        data: "0x" as const,
        limits: { execution: 95000n, state: 200000n },
      })),
    ],
  };
  const transaction = reviewProofFrameTransaction(request);
  const baseFeeWei = 1n;
  const { maxCost, validationExecution: work } = proofFrameBudget(
    request,
    baseFeeWei,
  );
  // Pinned Nethermind cd4c64c FrameTxVerifyGasFilter counts all execution
  // limits up to and including payment approval on this exact layout.
  const limit = 300000n;
  if (work <= limit) throw Error("Untested relay policy");
  const relay = { work, limit, expected: "FrameTxVerifyGasTooHigh" as const };
  const summary = {
    chainId,
    sender,
    payer,
    nonce,
    fees,
    worstCaseFeeWei: fees.maxFeeWei,
    budgetModel: "proofFrameBudget",
    baseFeeWei,
    maxCost,
    authorities,
    transfers,
    totalWei,
    relay,
    sigHash: transaction.sigHash,
    route: "local transition only",
    approvals: "unobserved",
    proofs: "requested",
  } as const;
  const review = freeze({
    ...summary,
    transaction,
    toJSON: (): Record<string, unknown> =>
      JSON.parse(
        JSON.stringify(summary, (_, v) =>
          typeof v === "bigint" ? String(v) : v,
        ),
      ),
  });
  reviews.set(review, { verifyLeanSphincs });
  return review;
}
export type ThresholdReview = ReturnType<typeof reviewThresholdTransaction>;

/** Accept raw bytes or one proof per selected key in order. Sign the review
 * digest with secp256k1 (parity, r, s) or append four zero bytes to the
 * digest for leanSPHINCS. Only client execution can establish approvals. */
export async function finalizeThresholdTransaction(
  review: ThresholdReview,
  answer: Hex | readonly Hex[],
  signal?: AbortSignal,
) {
  const verification = reviews.get(review);
  if (!verification) throw Error("Expected original threshold review");
  try {
    if (typeof answer !== "string")
      list(
        answer,
        review.transaction.proofs.length,
        review.transaction.proofs.length,
      );
    const { rawTransaction, txHash } = await verifyProofFrameSignatures(
      review.transaction,
      answer,
      { ...verification, signal },
    );
    if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
    const verifiedKeys = review.authorities.flatMap((a) =>
      a.selected.map((s) => s.key),
    );
    return freeze({ rawTransaction, txHash, verifiedKeys });
  } catch (error) {
    if (
      signal?.aborted ||
      (error instanceof Error && error.name === "AbortError")
    )
      throw new DOMException("Threshold verification cancelled", "AbortError");
    throw Error("Threshold proof verification failed");
  }
}
