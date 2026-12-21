import {
  type Devnet0Review,
  decodeAcceptedProofReceipt,
  leanSphincs,
  type ProofFrameReceipt,
  type ProofReceiptContext,
} from "@evmcrispr/viem-frames";
import { type Address, type Hex, isAddress, isAddressEqual } from "viem";
import type { LocalFrameStatus } from "./local-status";

type Operations = ProofReceiptContext["operations"];
export interface Devnet0FixtureContext {
  format: "devnet0-local";
  chainId: 705632405;
  genesisHash: Hex;
  payer: Address;
  txHash: Hex;
}

export type FixtureStatus = Omit<LocalFrameStatus, "context"> & {
  context: Devnet0FixtureContext;
};

// Keep operation metadata beside the receipt in the trusted fixture. Neither
// a CLI context file nor browser history gets to choose the atomic grouping.
export function fixtureOperations(review: Devnet0Review): Operations {
  return review.request.frames.map((f) => ({
    operation: (["DEFAULT", "VERIFY", "SENDER", "PROOF"] as const)[f.mode],
    flags: f.flags,
    target: f.target ?? review.request.sender,
    executionGas: f.limits.execution,
    stateGas: f.limits.state,
    valueWei: f.valueWei,
  }));
}

export interface FixtureTransport {
  maxRetries?: number;
  send(raw: Hex, review: Devnet0Review, signal?: AbortSignal): Promise<Hex>;
  wait(
    hash: Hex,
    signal?: AbortSignal,
  ): Promise<
    | "pending"
    | "dropped"
    | { receipt: ProofFrameReceipt; operations: Operations }
  >;
}

function validLayout(operations: Operations, payer: Address) {
  // Recovery omits calldata. Bound execution by the mandatory intrinsic
  // costs from the frozen Devnet 0 format, even if every data byte is zero.
  const proofBytes = leanSphincs.publicKeyBytes + leanSphincs.signatureBytes;
  let minimumGas = 12000n + 16n * BigInt(proofBytes) + 4n * (64n + 164n);
  let total = 0n;
  const uint = (value: bigint, bits: bigint) =>
    typeof value === "bigint" && value >= 0n && value < 1n << bits;
  return (
    Array.isArray(operations) &&
    operations.length >= 3 &&
    operations.length <= 64 &&
    operations.every((op, i) => {
      const { operation, target, executionGas, stateGas, valueWei, flags } = op;
      if (
        !isAddress(target) ||
        !uint(executionGas, 64n) ||
        !uint(stateGas, 64n) ||
        !uint(valueWei, 256n)
      )
        return false;
      minimumGas += 475n + executionGas;
      if (valueWei > 0n && !isAddressEqual(target, payer)) minimumGas += 6000n;
      total += executionGas + stateGas;
      if (minimumGas > 1n << 24n || total >= 1n << 64n) return false;
      if (i === 0)
        return (
          operation === "PROOF" &&
          flags === 0 &&
          isAddressEqual(target, leanSphincs.verifier) &&
          executionGas === leanSphincs.executionGas &&
          stateGas === 0n &&
          valueWei === 0n
        );
      if (i === 1)
        return (
          operation === "VERIFY" &&
          flags === 3 &&
          isAddressEqual(target, payer) &&
          executionGas > 0n &&
          executionGas + leanSphincs.executionGas <= 100000n &&
          stateGas === 0n &&
          valueWei === 0n
        );
      return (
        operation === "SENDER" &&
        (flags === 0 || (flags === 4 && i < operations.length - 1))
      );
    })
  );
}

export async function lookupFixture(
  transport: Pick<FixtureTransport, "wait">,
  context: Devnet0FixtureContext,
  signal?: AbortSignal,
  expected?: Operations,
) {
  signal?.throwIfAborted();
  const result = await transport
    .wait(context.txHash, signal)
    .catch((error: unknown) => {
      if (error instanceof SyntaxError)
        throw Error("Invalid local receipt data");
      return "pending" as const;
    });
  signal?.throwIfAborted();
  if (result === "pending" || result === "dropped") return result;
  const { operations, receipt } = result;
  if (!validLayout(operations, context.payer))
    throw Error("Invalid local receipt operations");
  if (
    expected &&
    (expected.length !== operations.length ||
      expected.some(
        (op, i) =>
          op.flags !== operations[i].flags ||
          op.operation !== operations[i].operation ||
          op.executionGas !== operations[i].executionGas ||
          op.stateGas !== operations[i].stateGas ||
          op.valueWei !== operations[i].valueWei ||
          op.target !== operations[i].target,
      ))
  )
    throw Error("Conflicting fixture receipt");
  return decodeAcceptedProofReceipt({ ...context, operations }, receipt);
}

export async function deliverFixture(
  transport: FixtureTransport,
  context: Devnet0FixtureContext,
  review: Devnet0Review,
  raw: Hex,
  {
    beforeSend,
    signal,
    notify,
    onSent,
  }: {
    beforeSend: () => Promise<void>;
    signal?: AbortSignal;
    notify?: (status: FixtureStatus) => void;
    onSent?: (hash: Hex) => void;
  },
) {
  const maxRetries = transport.maxRetries === 1 ? 1 : 0;
  function report(
    state: FixtureStatus["state"],
    frames?: FixtureStatus["frames"],
  ) {
    notify?.(structuredClone({ context, state, frames }));
  }
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    await beforeSend();
    signal?.throwIfAborted();
    report("submitting");
    signal?.throwIfAborted();
    const id = await transport.send(raw, review, signal);
    if (id.toLowerCase() !== context.txHash)
      throw Error("Unexpected local transaction ID");
    report("accepted");
    if (!attempt) onSent?.(context.txHash);
    const result = await lookupFixture(
      transport,
      context,
      signal,
      fixtureOperations(review),
    );
    if (typeof result !== "string") {
      report("included", result.frames);
      return result;
    }
    report(result);
    if (result !== "dropped" || attempt >= maxRetries)
      throw Error("No simulated inclusion");
  }
}
