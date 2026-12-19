import type { AbiEvent, Address, PublicClient } from "viem";
import { ErrorException } from "../errors";
import { matchingLogs } from "./logs";

/** Blocks asked for at a time, until the RPC refuses that many. */
const WIDEST = 5_000_000n;
const NARROWEST = 1_000n;

export interface EventLog {
  eventName: string;
  args: Record<string, unknown>;
  blockNumber: bigint;
  logIndex: number;
}

export interface EventLogSearch {
  address: Address;
  events: readonly AbiEvent[];
  /** Indexed arguments every one of `events` has. */
  args?: Record<string, unknown>;
  fromBlock: bigint;
  toBlock: bigint;
  /** Refuse a search that takes more requests per event than this. */
  maxRanges?: number;
  onProgress?: (done: number, total: number) => void;
}

/** No connection at all, which fewer blocks do not help with. */
const isUnreachable = (error: unknown): boolean => {
  const { name, status } = error as { name?: string; status?: number };
  return (
    name === "HttpRequestError" &&
    (status === undefined || [401, 403, 429].includes(status))
  );
};

/**
 * The logs of a contract's events over any number of blocks, in the order
 * they happened. RPCs cap how many blocks one request may cover, from
 * millions down to a thousand, and say so in as many ways: a range that
 * fails is asked for again in smaller pieces.
 */
export async function fetchEventLogs(
  client: PublicClient,
  search: EventLogSearch,
): Promise<EventLog[]> {
  const { address, events, args, fromBlock, toBlock } = search;
  const logs: EventLog[] = [];
  let width = WIDEST;
  let from = fromBlock;
  while (from <= toBlock) {
    search.onProgress?.(
      Number(from - fromBlock),
      Number(toBlock - fromBlock + 1n),
    );
    const last = from + width - 1n;
    const to = last > toBlock ? toBlock : last;
    let found: any[];
    try {
      // `args` filters only work with a single event.
      const perEvent = await Promise.all(
        events.map((event) =>
          client.getLogs({
            address,
            event,
            args,
            fromBlock: from,
            toBlock: to,
          } as any),
        ),
      );
      found = perEvent.flat();
    } catch (error) {
      if (width === NARROWEST || isUnreachable(error)) throw error;
      width = width / 10n < NARROWEST ? NARROWEST : width / 10n;
      const ranges = (toBlock - from) / width + 1n;
      if (search.maxRanges !== undefined && ranges > BigInt(search.maxRanges))
        throw new ErrorException(
          `this chain's RPC did not return the events of ${to - from + 1n} blocks at once, and ${toBlock - from + 1n} blocks have to be read: use an RPC that allows wider searches`,
        );
      continue;
    }
    logs.push(
      ...(matchingLogs(found, { address }) as unknown as EventLog[]).sort(
        (a, b) =>
          a.blockNumber === b.blockNumber
            ? a.logIndex - b.logIndex
            : a.blockNumber < b.blockNumber
              ? -1
              : 1,
      ),
    );
    from = to + 1n;
  }
  return logs;
}
