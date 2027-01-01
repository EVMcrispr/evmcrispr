import { type Hex, size, sliceHex, zeroHash } from "viem";
import {
  devnet0Budget,
  devnet0Request,
  hashDevnet0Transaction,
} from "./devnet0";
import type { ProofFrameTransaction } from "./proof-frames";
import { jointDevnet0 } from "./proof-profile";
import { decodeAcceptedProofReceipt } from "./proof-receipt";

function check(valid: unknown): asserts valid {
  if (!valid) throw Error("Invalid Devnet 0 RPC response");
}

function record(value: unknown): Record<string, unknown> {
  check(value !== null && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function list(value: unknown): unknown[] {
  check(Array.isArray(value));
  return value;
}

function quantity(value: unknown) {
  check(
    typeof value === "string" &&
      /^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,63})$/.test(value),
  );
  return BigInt(value);
}

function bytes(value: unknown, length?: number): Hex {
  check(
    typeof value === "string" &&
      /^0x(?:[0-9a-fA-F]{2})*$/.test(value) &&
      (length === undefined || value.length === 2 + length * 2),
  );
  return value.toLowerCase() as Hex;
}

function frame(value: unknown): ProofFrameTransaction["frames"][number] {
  const f = record(value);
  const fields = {
    flags: Number(quantity(f.flags)),
    target: f.target === null ? null : bytes(f.target, 20),
    limits: {
      execution: quantity(f.executionGas),
      state: quantity(f.stateGas),
    },
    valueWei: quantity(f.value),
  };
  const mode = Number(quantity(f.mode));
  const data = bytes(f.data);
  if (mode === 3) {
    check(size(data) >= 64);
    return {
      ...fields,
      mode,
      key: sliceHex(data, 0, 32),
      message: sliceHex(data, 32, 64),
      proof: size(data) === 64 ? "0x" : sliceHex(data, 64),
    };
  }
  check(mode === 0 || mode === 1 || mode === 2);
  return { ...fields, mode, data };
}

/** Import eth_getTransactionByHash as returned by the public Devnet 0 RPC.
 * A matching ID binds the proof bytes but doesn't establish proof validity. */
export function parseDevnet0Transaction(value: unknown): ProofFrameTransaction {
  const rpc = record(structuredClone(value));
  const sender = bytes(rpc.from, 20);
  check(
    quantity(rpc.type) === 6n &&
      quantity(rpc.chainId) === jointDevnet0.chainId &&
      (rpc.sender === undefined || bytes(rpc.sender, 20) === sender) &&
      list(rpc.nonceKeys).length === 0,
  );
  const tx: ProofFrameTransaction = {
    chainId: jointDevnet0.chainId,
    sender,
    nonceKeys: [],
    nonce: quantity(rpc.nonce),
    frames: list(rpc.frames).map(frame),
    fees: {
      maxFeeWei: quantity(rpc.maxFee),
      maxPriorityFeePerGasWei: quantity(rpc.maxPriorityFeePerGas),
    },
    // The RPC omits an empty blob list.
    blobVersionedHashes:
      rpc.blobVersionedHashes === undefined
        ? []
        : list(rpc.blobVersionedHashes).map((h) => bytes(h, 32)),
  };
  check(hashDevnet0Transaction(tx).txHash === bytes(rpc.hash, 32));
  return tx;
}

const modes = ["DEFAULT", "VERIFY", "SENDER", "PROOF"] as const;

/** Decode an included, self-paid Devnet 0 receipt. Only the frame statuses
 * determine which effects survived. An aggregate RPC status is insufficient. */
export function decodeDevnet0Receipt(
  transaction: ProofFrameTransaction,
  receipt: unknown,
) {
  const tx = structuredClone(transaction);
  const { txHash } = hashDevnet0Transaction(tx);
  const rpc = record(structuredClone(receipt));
  const blockHash = bytes(rpc.blockHash, 32);
  const blockNumber = quantity(rpc.blockNumber);
  const gasUsed = quantity(rpc.gasUsed);
  const transactionIndex = quantity(rpc.transactionIndex);
  check(
    tx.chainId === jointDevnet0.chainId &&
      quantity(rpc.type) === 6n &&
      bytes(rpc.from, 20) === tx.sender.toLowerCase() &&
      bytes(rpc.transactionHash, 32) === txHash &&
      blockNumber > 0n &&
      blockHash !== zeroHash &&
      blockHash !== jointDevnet0.genesisHash &&
      gasUsed > 0n,
  );
  function log(value: unknown) {
    const l = record(value);
    check(
      l.removed === false &&
        bytes(l.transactionHash, 32) === txHash &&
        bytes(l.blockHash, 32) === blockHash &&
        quantity(l.blockNumber) === blockNumber &&
        quantity(l.transactionIndex) === transactionIndex,
    );
    return {
      address: bytes(l.address, 20),
      topics: list(l.topics).map((t) => bytes(t, 32)),
      data: bytes(l.data),
    };
  }
  const frames = list(rpc.frameReceipts).map((value) => {
    const f = record(value);
    const execution = quantity(f.executionGasUsed),
      state = quantity(f.stateGasUsed);
    check(quantity(f.gasUsed) === execution + state);
    return {
      status: Number(quantity(f.status)),
      gasUsed: { execution, state },
      logs: list(f.logs).map(log),
    };
  });
  const result = decodeAcceptedProofReceipt(
    {
      txHash,
      payer: tx.sender,
      operations: tx.frames.map((f) => ({
        operation: modes[f.mode],
        target: f.target ?? tx.sender,
        flags: f.flags,
        executionGas: f.limits.execution,
        stateGas: f.limits.state,
        valueWei: f.valueWei,
      })),
    },
    { transactionHash: txHash, payer: bytes(rpc.payer, 20), frames },
  );
  // The actual APPROVE calls aren't recorded. At least one successful
  // frame must have allowed the sender to pay after authorizing execution.
  let executionAllowed = false;
  let selfPaid = false;
  for (const [index, f] of tx.frames.entries()) {
    const { status } = frames[index];
    if (f.mode === 2 && status !== 2) check(executionAllowed);
    if (status !== 1 || (f.target ?? tx.sender).toLowerCase() !== result.payer)
      continue;
    if (f.flags & 2) executionAllowed = true;
    if (executionAllowed && f.flags & 1) selfPaid = true;
  }
  check(selfPaid);
  check(
    JSON.stringify(list(rpc.logs).map(log)) ===
      JSON.stringify(frames.flatMap((f) => f.logs)),
  );
  // The RPC has no refund counter. Bound the total between the two
  // possible extremes, including the floor and any durable state gas.
  const budget = devnet0Budget(devnet0Request(tx), 0n, 0n);
  const usage = frames.map((f) => f.gasUsed);
  check(
    gasUsed <= budget.settle(usage).gasUsed &&
      gasUsed >= budget.settle(usage, budget.maxGas).gasUsed,
  );
  return { ...result, blockHash, blockNumber, gasUsed };
}
