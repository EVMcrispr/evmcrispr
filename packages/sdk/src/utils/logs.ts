import type { Address, Hex } from "viem";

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

/** The logs of a receipt, which a wallet gives in a shape of its own. */
export const receiptLogs = (
  receipt: unknown,
): { address: Address; topics: Hex[] }[] =>
  (receipt as { logs?: { address: Address; topics: Hex[] }[] } | undefined)
    ?.logs ?? [];
