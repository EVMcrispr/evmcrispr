import {
  chainLabel,
  ErrorException,
  type Module,
  simulatedTransfer,
} from "@evmcrispr/sdk";
import type { Hex } from "viem";
import { ADAPTERS } from "../adapters/registry";
import type { BridgeAdapter } from "../adapters/types";
import type { SourceEvents } from "./receipts";

/** The events a transfer of the adapter logs on its source chain. */
export const transferEvents = (adapter: BridgeAdapter, srcChainId: number) =>
  adapter.relayHandler?.sourceEvents(srcChainId) ?? [];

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
  Object.values(ADAPTERS).find((adapter) => adapter.relayHandler?.id === id);

/** A fork has no upstream receipt for its own transfers. Match the
 * requested source and bridge against the relay that actually saw it. */
export function simulatedAdapter(
  module: Module,
  hash: Hex,
  fromChain?: number,
  using?: string,
) {
  const handler = using
    ? ADAPTERS[using.toLowerCase()]?.relayHandler?.id
    : undefined;
  // A named bridge may have delivered its transfer while a different
  // bridge from the same transaction is still waiting for a claim.
  const transfer =
    simulatedTransfer(module, hash, handler) ??
    (handler ? simulatedTransfer(module, hash) : undefined);
  if (!transfer) return;
  const src = { chainId: transfer.srcChainId, logs: transfer.txLogs ?? [] };
  const adapter = using
    ? adapterOfRelay(transfer.handlerId)
    : (detectAdapter(src) ?? adapterOfRelay(transfer.handlerId));
  if (!adapter)
    throw new ErrorException("the transaction is not a bridge transfer");
  if (fromChain !== undefined && fromChain !== transfer.srcChainId)
    throw new ErrorException(
      `the transfer originated on ${chainLabel(transfer.srcChainId)}, not ${chainLabel(fromChain)}`,
    );
  if (using && using.toLowerCase() !== adapter.name.toLowerCase())
    throw new ErrorException(
      `the transfer was made with ${adapter.name}, not ${using}`,
    );
  // Another relay (e.g. an order fill) can share the same source hash.
  const selected =
    adapter.relayHandler?.id === transfer.handlerId
      ? transfer
      : simulatedTransfer(module, hash, adapter.relayHandler?.id);
  if (!selected)
    throw new ErrorException("no simulated transfer for this bridge");
  return { adapter, transfer: selected, src };
}
