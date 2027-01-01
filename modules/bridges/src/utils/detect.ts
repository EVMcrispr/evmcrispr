import {
  chainLabel,
  ErrorException,
  type Module,
  type ReceiptLog,
  type SimulatedTransfer,
  simulatedTransfers,
} from "@evmcrispr/sdk";
import type { Hex } from "viem";
import { ADAPTERS } from "../adapters/registry";
import type { BridgeAdapter } from "../adapters/types";
import type { SourceEvents } from "./receipts";

/** The events a transfer of the adapter logs on its source chain. */
export const transferEvents = (adapter: BridgeAdapter, srcChainId: number) =>
  adapter.relay.events(srcChainId);

/** Match both the event and its emitter, just as the fork relay does. */
export function transferLogs(adapter: BridgeAdapter, src: SourceEvents) {
  const events = transferEvents(adapter, src.chainId);
  return src.logs.filter((log) =>
    events.some(
      (event) =>
        log.topics?.[0]?.toLowerCase() === event.topic.toLowerCase() &&
        (!event.address ||
          log.address.toLowerCase() === event.address.toLowerCase()),
    ),
  );
}

/** The bridge a source transaction used, told by what it logged. */
export function detectAdapter(src: SourceEvents): BridgeAdapter | undefined {
  const matches = Object.values(ADAPTERS).filter(
    (adapter) => transferLogs(adapter, src).length > 0,
  );
  if (matches.length > 1)
    throw new ErrorException(
      "This transaction used several bridges. Specify the adapter.",
    );
  return matches[0];
}

/** The bridge whose transfers the relay handler `id` carries. */
export const adapterOfRelay = (id: string): BridgeAdapter | undefined =>
  Object.values(ADAPTERS).find((adapter) => adapter.relay.id === id);

/** Whether its transaction holds several that only an index tells apart. Only
 *  an adapter that can account for the entire group resolves them by the
 *  transaction hash. */
export function ambiguousTransfer(
  adapter: BridgeAdapter,
  src: SourceEvents,
): boolean {
  const transfers = transferLogs(adapter, src);
  return transfers.length > 1 && !adapter.groupsTransfers?.(src, transfers);
}

/** The log of the transfer with that index among the adapter's in its
 *  transaction, counted from zero as the receipt has them. */
export function transferAt(
  adapter: BridgeAdapter,
  src: SourceEvents,
  index: number,
): ReceiptLog {
  const logs = transferLogs(adapter, src);
  const log = logs[index];
  if (!log)
    throw new ErrorException(
      `the transaction holds ${logs.length} ${adapter.name} transfer${logs.length === 1 ? "" : "s"}, counted from 0: there is none with index ${index}`,
    );
  return log;
}

/** Its transaction, with no other transfer of the adapter than that one. */
export function onlyTransfer<S extends SourceEvents>(
  adapter: BridgeAdapter,
  src: S,
  index: number | undefined,
): S {
  if (index === undefined) return src;
  const own = transferAt(adapter, src, index);
  const others = new Set<unknown>(
    transferLogs(adapter, src).filter((log) => log !== own),
  );
  return {
    ...src,
    logs: (src.logs as unknown[]).filter((log) => !others.has(log)),
  } as S;
}

/** The transfers of a fork's own transaction: it has no upstream receipt.
 *  Match the requested source, bridge and index against what the relays saw. */
export function simulatedAdapter(
  module: Module,
  hash: Hex,
  fromChain?: number,
  using?: string,
  index?: number,
) {
  const sent = simulatedTransfers(module, hash);
  const [first] = sent;
  if (!first) return;
  const src = { chainId: first.srcChainId, logs: first.txLogs };
  const named = using ? ADAPTERS[using.toLowerCase()] : undefined;
  const made = (adapter: BridgeAdapter) =>
    sent.filter((transfer) => transfer.handlerId === adapter.relay.id);
  // A named bridge is told from others of the same transaction.
  const adapter =
    named && made(named).length
      ? named
      : ((using ? undefined : detectAdapter(src)) ??
        adapterOfRelay(first.handlerId));
  if (!adapter)
    throw new ErrorException("the transaction is not a bridge transfer");
  if (fromChain !== undefined && fromChain !== first.srcChainId)
    throw new ErrorException(
      `the transfer originated on ${chainLabel(first.srcChainId)}, not ${chainLabel(fromChain)}`,
    );
  if (using && using.toLowerCase() !== adapter.name.toLowerCase())
    throw new ErrorException(
      `the transfer was made with ${adapter.name}, not ${using}`,
    );
  const own = index === undefined ? undefined : transferAt(adapter, src, index);
  const transfers = own
    ? made(adapter).filter((transfer) => transfer.log === own)
    : made(adapter);
  if (!transfers.length)
    throw new ErrorException("no simulated transfer for this bridge");
  return {
    adapter,
    src,
    transfers,
    ambiguous: !own && ambiguousTransfer(adapter, src),
  };
}

/** Where transfers that are followed together stand: as the one that is
 *  furthest behind. */
export const stateOfAll = (
  transfers: SimulatedTransfer[],
): SimulatedTransfer["state"] =>
  (["pending", "claimable"] as const).find((state) =>
    transfers.some((transfer) => transfer.state === state),
  ) ?? "done";
