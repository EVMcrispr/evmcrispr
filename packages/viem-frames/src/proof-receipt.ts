import { type Address, type Hex, numberToHex, padHex } from "viem";
import { ATOMIC_BATCH_FLAG } from "./proof-frames";
import { proofFrameCandidate } from "./proof-profile";
import { type ProofFrameReview, requireSelfPaidReview } from "./proof-review";

type Entry = {
  status: 0 | 1 | 2;
  gasUsed: { execution: bigint; state: bigint };
  logs: readonly { address: Address; topics: readonly Hex[]; data: Hex }[];
};

/** A host-normalized view of the draft receipt. No RPC dialect is assumed. */
export interface ProofFrameReceipt {
  transactionHash: Hex;
  payer: Address;
  frames: readonly Entry[];
}

export type ProofFrameOutcome = Entry & {
  index: number;
  outcome: "committed" | "rolled-back" | "reverted" | "skipped";
};

function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid proof frame receipt");
}

function fields(value: object, ...keys: string[]) {
  requireValid(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length === keys.length &&
      keys.every((k) => Object.hasOwn(value, k)),
  );
}

function validBytes(value: unknown, length?: number) {
  return (
    typeof value === "string" &&
    (length === undefined || value.length === 2 + length * 2) &&
    /^0x[0-9a-fA-F]*$/.test(value) &&
    value.length % 2 === 0
  );
}

/** Public inputs needed to interpret an accepted receipt. No signing authority. */
export interface ProofReceiptContext {
  txHash: Hex;
  payer: Address;
  operations: readonly Pick<
    ProofFrameReview["operations"][number],
    "operation" | "flags" | "executionGas" | "stateGas" | "target" | "valueWei"
  >[];
}

function checkEntry(
  entry: Entry,
  operation: ProofReceiptContext["operations"][number],
) {
  fields(entry, "status", "gasUsed", "logs");
  const { status, gasUsed, logs } = entry;
  fields(gasUsed, "execution", "state");
  const { execution, state } = gasUsed;
  requireValid(
    (status === 0 || status === 1 || status === 2) &&
      typeof execution === "bigint" &&
      execution >= 0n &&
      execution <= operation.executionGas &&
      typeof state === "bigint" &&
      state >= 0n &&
      state <= operation.stateGas &&
      Array.isArray(logs),
  );
  if (operation.operation === "PROOF")
    requireValid(execution === operation.executionGas);
  else if (
    Object.values(proofFrameCandidate.provisionalVerifiers).some(
      (target) => target === operation.target.toLowerCase(),
    )
  ) {
    requireValid(status !== 1);
    // A transfer can fail its balance check before the exceptional halt.
    if (status === 0 && operation.valueWei === 0n)
      requireValid(execution === operation.executionGas);
  }
  if (operation.operation === "PROOF" || operation.operation === "VERIFY")
    requireValid(status === 1 && logs.length === 0);
  if (status === 2) requireValid(execution === 0n);
  // Entry costs at least a warm access, unless it exhausts a smaller budget.
  else
    requireValid(
      execution >= 100n ||
        (status === 0 && execution === operation.executionGas),
    );
  for (const log of logs) {
    fields(log, "address", "topics", "data");
    requireValid(
      validBytes(log.address, 20) &&
        validBytes(log.data) &&
        Array.isArray(log.topics) &&
        log.topics.length <= 4,
    );
    for (const topic of log.topics) requireValid(validBytes(topic, 32));
  }
}

// EIP-7708 emits the frame's ETH transfer before executing the callee.
function checkTransfer(review: ProofReceiptContext, frame: ProofFrameOutcome) {
  const { target, valueWei } = review.operations[frame.index];
  const sender = review.payer.toLowerCase();
  if (valueWei === 0n || target.toLowerCase() === sender) return;
  const event = frame.logs[0];
  requireValid(
    event?.address.toLowerCase() ===
      "0xfffffffffffffffffffffffffffffffffffffffe" &&
      event.topics.length === 3 &&
      event.topics[0].toLowerCase() ===
        "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef" &&
      event.topics[1].toLowerCase() === padHex(review.payer).toLowerCase() &&
      event.topics[2].toLowerCase() === padHex(target).toLowerCase() &&
      event.data.toLowerCase() === numberToHex(valueWei, { size: 32 }),
  );
}

/** Bind to the original review and distinguish executed successes from durable effects. */
export function decodeProofFrameReceipt(
  review: ProofFrameReview,
  input: unknown,
) {
  requireSelfPaidReview(review);
  return decodeAcceptedProofReceipt(
    {
      payer: review.request.sender,
      txHash: review.txHash,
      operations: review.operations,
    },
    input,
  );
}

/** For read-only status lookup. The caller must supply the original public
 * context. This cannot authenticate a review or authorize a transaction. */
export function decodeAcceptedProofReceipt(
  review: ProofReceiptContext,
  input: unknown,
) {
  let receipt: ProofFrameReceipt;
  try {
    receipt = structuredClone(input) as ProofFrameReceipt;
  } catch {
    throw new Error("Invalid proof frame receipt");
  }
  fields(receipt, "transactionHash", "payer", "frames");
  const { transactionHash, payer, frames } = receipt;
  requireValid(
    validBytes(transactionHash, 32) &&
      transactionHash.toLowerCase() === review.txHash.toLowerCase() &&
      validBytes(payer, 20) &&
      payer.toLowerCase() === review.payer.toLowerCase() &&
      Array.isArray(frames) &&
      frames.length === review.operations.length,
  );

  const outcomes: ProofFrameOutcome[] = [];
  let start = 0;
  let failed = false;
  for (const [index, operation] of review.operations.entries()) {
    const entry: Entry = frames[index];
    checkEntry(entry, operation);
    requireValid((entry.status === 2) === failed);
    if (entry.status === 0) failed = true;
    outcomes.push({
      ...entry,
      index,
      outcome:
        entry.status === 2
          ? "skipped"
          : entry.status === 0
            ? "reverted"
            : "committed",
    });
    // A clear flag closes the current group, including this member.
    if (operation.flags & ATOMIC_BATCH_FLAG) continue;
    if (failed) {
      for (let i = start; i <= index; i++) {
        const frame = outcomes[i];
        requireValid(frame.gasUsed.state === 0n && frame.logs.length === 0);
        if (frame.status === 1) frame.outcome = "rolled-back";
      }
    }
    start = index + 1;
    failed = false;
  }
  for (const frame of outcomes)
    if (frame.outcome === "committed") checkTransfer(review, frame);
  return { txHash: review.txHash, payer, frames: outcomes };
}
