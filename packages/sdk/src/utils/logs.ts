import type { Address, Hex } from "viem";
import { ErrorException } from "../errors";
import type { TransactionAction } from "../types";

type TopicFilter = Hex | readonly Hex[] | null | undefined;

/**
 * The logs an `eth_getLogs` search asked for, among those the RPC
 * returned. The node applies the search's filters, and some nodes (load
 * balancers among them) return logs outside them: another contract's, or
 * another event's. viem re-checks an `event`'s topic and its indexed
 * `args` itself, but never the address, and nothing when the search gives
 * raw `topics`. So a search whose result decides something passes its
 * address, and its topics when it gives them raw, through here.
 */
export function matchingLogs<
  T extends { address: string; topics: readonly (Hex | null)[] },
>(
  logs: readonly T[],
  filter: {
    address?: Address | readonly Address[];
    topics?: readonly TopicFilter[];
  },
): T[] {
  const addresses =
    filter.address === undefined
      ? undefined
      : (Array.isArray(filter.address)
          ? filter.address
          : [filter.address as Address]
        ).map((a) => a.toLowerCase());
  return logs.filter((log) => {
    if (addresses && !addresses.includes(log.address.toLowerCase()))
      return false;
    return (filter.topics ?? []).every((wanted, i) => {
      if (wanted === null || wanted === undefined) return true;
      const topic = log.topics[i]?.toLowerCase();
      const options = Array.isArray(wanted) ? wanted : [wanted as Hex];
      return options.some((option) => option.toLowerCase() === topic);
    });
  });
}

type ReceiptLog = { address: Address; topics: Hex[]; data?: Hex };

/** The logs of a receipt, which a wallet gives in a shape of its own. */
export const receiptLogs = (receipt: unknown): ReceiptLog[] =>
  (receipt as { logs?: ReceiptLog[] } | undefined)?.logs ?? [];

/** When a command encodes its inner actions as calldata and executes them
 * immediately, the outer receipt must prove their outcomes too. Proposing
 * or scheduling the calls does not execute them. */
export function withReceiptChecks(
  action: TransactionAction,
  inner: readonly TransactionAction[],
): TransactionAction {
  const checks = inner.flatMap((call) => call.receiptCheck ?? []);
  if (!checks.length) return action;
  const first = action.receiptCheck ?? checks.shift()!;
  return {
    ...action,
    receiptCheck: checks.length
      ? { ...first, also: [...(first.also ?? []), ...checks] }
      : first,
  };
}

/** A successful transaction can still contain a failed inner call. Fork
 *  relays and wallet sends require the same evidence of its outcome. */
export function checkReceiptEvents(
  check: NonNullable<TransactionAction["receiptCheck"]>,
  receipt: unknown,
): void {
  const events = (receipt as { logs?: unknown } | undefined)?.logs;
  if (!Array.isArray(events))
    throw new Error(
      `Transaction receipt is missing the logs required by ${check.address}`,
    );
  const logs = matchingLogs(events, {
    address: check.address,
    topics: [[check.successTopic, check.failureTopic]],
  }).filter((log) => {
    checkLogOrigin(receipt, log);
    return (
      !check.eventIdentifier ||
      (log.topics[1] ?? log.data?.slice(0, 66))?.toLowerCase() ===
        check.eventIdentifier.toLowerCase()
    );
  });
  if (
    logs.some(
      (log) =>
        log.topics[0]?.toLowerCase() === check.failureTopic.toLowerCase(),
    )
  )
    throw new Error(
      `Inner transaction failed at ${check.address} (${check.failureEvent ?? "ExecutionFailure"})`,
    );
  if (
    !logs.some(
      (log) =>
        log.topics[0]?.toLowerCase() === check.successTopic.toLowerCase(),
    )
  )
    throw new Error(
      `Transaction receipt is missing the expected success event from ${check.address}`,
    );
  for (const other of check.also ?? []) checkReceiptEvents(other, receipt);
}

// Wallets may mix JSON-RPC quantities with viem's numbers and bigints.
function samePosition(a: unknown, b: unknown): boolean {
  if (a == null || b == null) return true;
  const quantity = (n: unknown) =>
    (typeof n === "number" && Number.isSafeInteger(n) && n >= 0) ||
    (typeof n === "bigint" && n >= 0n) ||
    (typeof n === "string" && /^(?:0x[0-9a-f]+|[0-9]+)$/i.test(n))
      ? BigInt(n)
      : undefined;
  const value = quantity(a);
  return value !== undefined && value === quantity(b);
}

type Position = { blockNumber?: unknown; transactionIndex?: unknown };

/** A wallet can include full RPC logs or just the event fields. Any
 *  identifying metadata it does supply must agree with the receipt. */
export function checkLogOrigin(receipt: unknown, event: unknown) {
  const mined = receipt as
    | (Position & {
        transactionHash?: Hex;
        transactionHashes?: Hex[];
        blockHash?: Hex;
      })
    | undefined;
  const log = event as Position & {
    removed?: boolean;
    transactionHash?: Hex;
    blockHash?: Hex;
  };
  if (
    !log ||
    log.removed ||
    // Combined logs belong to individual receipts, not the last block.
    (!mined?.transactionHashes &&
      (!samePosition(mined?.blockNumber, log.blockNumber) ||
        !samePosition(mined?.transactionIndex, log.transactionIndex))) ||
    (log.transactionHash &&
      (mined?.transactionHashes
        ? !mined.transactionHashes.some(
            (hash) => hash.toLowerCase() === log.transactionHash?.toLowerCase(),
          )
        : mined?.transactionHash &&
          log.transactionHash.toLowerCase() !==
            mined.transactionHash.toLowerCase())) ||
    (log.blockHash &&
      mined?.blockHash &&
      log.blockHash.toLowerCase() !== mined.blockHash.toLowerCase())
  )
    throw new ErrorException(
      "Transaction receipt contains inconsistent event evidence",
    );
}
