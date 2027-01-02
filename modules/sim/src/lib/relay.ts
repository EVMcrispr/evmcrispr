import type {
  Module,
  ReceiptLog,
  Relay,
  RelaySourceEvent,
} from "@evmcrispr/sdk";

type Relays = { relay: Relay; module: Module }[];

/** What each module class stands in with, fetched once. */
const fetched = new WeakMap<object, Promise<readonly Relay[]>>();

/** The relays of the loaded modules, each once, with the module it is of. */
export async function relaysOf(module: Module): Promise<Relays> {
  const found: Relays = [];
  for (const of of module.context.modules) {
    const { relays } = of.constructor as {
      relays?: () => Promise<readonly Relay[]>;
    };
    if (!relays) continue;
    let own = fetched.get(relays);
    if (!own) fetched.set(relays, (own = relays()));
    for (const relay of await own)
      if (!found.some((f) => f.relay.id === relay.id))
        found.push({ relay, module: of });
  }
  return found;
}

/** An in-flight cross-chain transfer awaiting its destination leg. */
export interface PendingDelivery {
  relay: Relay;
  /** The module the relay is of. */
  module: Module;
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
