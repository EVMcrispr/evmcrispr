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

/** Whether the RPC refuses us, not the range: asking for less, which takes
 *  more requests, does not help. */
function isTurnedAway(error: unknown): boolean {
  for (
    let link = error as Record<string, unknown> | undefined;
    link;
    link = link.cause as Record<string, unknown> | undefined
  ) {
    const { name, status, code, details, message } = link;
    if (name === "HttpRequestError" && status === undefined) return true;
    if ([401, 403, 429].includes(Number(status ?? code))) return true;
    if (
      /too many request|rate limit|request limit|per second|unauthori[sz]ed|forbidden/i.test(
        String(details || message),
      )
    )
      return true;
  }
  return false;
}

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
      const asked = to - from + 1n;
      if (asked <= NARROWEST || isTurnedAway(error)) throw error;
      width = asked / 10n < NARROWEST ? NARROWEST : asked / 10n;
      const ranges = (toBlock - from) / width + 1n;
      if (search.maxRanges !== undefined && ranges > BigInt(search.maxRanges))
        throw new ErrorException(
          `this chain's RPC did not return the events of ${asked} blocks at once, and ${toBlock - from + 1n} blocks have to be read: use an RPC that allows wider searches`,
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
