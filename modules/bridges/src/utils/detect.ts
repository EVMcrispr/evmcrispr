import { ADAPTERS } from "../adapters/registry";
import type { BridgeAdapter } from "../adapters/types";
import type { SourceTx } from "./receipts";

/** The events a transfer of the adapter logs on its source chain. */
export const transferEvents = (adapter: BridgeAdapter, srcChainId: number) =>
  adapter.relayHandler?.sourceEvents(srcChainId) ?? [];

/** The bridge a source transaction used, told by what it logged. */
export function detectAdapter(src: SourceTx): BridgeAdapter | undefined {
  return Object.values(ADAPTERS).find((adapter) =>
    transferEvents(adapter, src.chainId).some((event) =>
      src.logs.some(
        (log) =>
          log.topics?.[0]?.toLowerCase() === event.topic.toLowerCase() &&
          (!event.address ||
            log.address.toLowerCase() === event.address.toLowerCase()),
      ),
    ),
  );
}

/** The bridge whose transfers the relay handler `id` carries. */
export const adapterOfRelay = (id: string): BridgeAdapter | undefined =>
  Object.values(ADAPTERS).find((adapter) => adapter.relayHandler?.id === id);
