import type { ReceiptLog, RelaySourceEvent } from "@evmcrispr/sdk";

/** An in-flight cross-chain transfer awaiting its destination leg. */
export interface PendingDelivery {
  handlerId: string;
  srcChainId: number;
  dstChainId: number;
  log: ReceiptLog;
  txLogs: ReceiptLog[];
  /** Monotonic per-fork-block sequence; deliveries drain in source order. */
  seq: number;
  note?: string;
  /** The transaction that sent it. */
  txHash?: string;
  /** Waits for the script to claim it. */
  claim?: boolean;
}

export function matchesSourceEvent(
  log: ReceiptLog,
  event: RelaySourceEvent,
): boolean {
  const topic0 = log.topics[0];
  if (!topic0 || topic0.toLowerCase() !== event.topic.toLowerCase()) {
    return false;
  }
  if (
    event.address &&
    event.address.toLowerCase() !== log.address.toLowerCase()
  ) {
    return false;
  }
  return true;
}
