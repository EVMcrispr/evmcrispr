import type { RelayHandler, SimulatedTransfer } from "@evmcrispr/sdk";
import { defineModule } from "@evmcrispr/sdk";
import type { Hex } from "viem";
import { commands } from "./_generated";
import { type SIMULATION_MODES, types } from "./argTypes";
import type { PendingDelivery } from "./lib/relay";

export type SimMode = (typeof SIMULATION_MODES)[number];

export type { PendingDelivery } from "./lib/relay";

/**
 * Fetches the code a fork run loads on first use: the `fork` command, the
 * backend (`revm` by default, or `ethereumjs` or `rpc`) and what
 * suggests checks. In a browser each is a chunk fetched one after another
 * when a run first needs it; a page that expects a run can call this
 * ahead of it so the run starts with them in hand. Never throws: a chunk
 * that fails to load here is simply loaded (and reported) by the run.
 */
export async function preloadSimulation(
  backend: "ethereumjs" | "revm" | "rpc" = "revm",
): Promise<void> {
  await Promise.allSettled([
    import("./commands/fork"),
    backend === "revm"
      ? import("./lib/revm-backend")
      : backend === "rpc"
        ? import("./lib/rpc-backend")
        : import("./lib/ethereumjs-backend"),
    import("./lib/suggest"),
  ]);
}

export default class Sim extends defineModule({
  name: "sim",
  commands,
  types,
}) {
  #mode: SimMode | null = null;

  get mode(): SimMode | null {
    return this.#mode;
  }

  set mode(value: SimMode | null) {
    this.#mode = value;
  }

  /** Chain id of the fork currently receiving actions; null outside forks. */
  activeChainId: number | null = null;

  /**
   * Cross-chain relay handlers, registered by bridge modules
   * (`registerRelayHandler`). Instance state — reset on every interpreter run.
   */
  readonly relayHandlers: RelayHandler[] = [];

  /** In-flight cross-chain transfers awaiting their destination leg. */
  readonly pendingDeliveries: PendingDelivery[] = [];

  /** The transfer a transaction of the fork sent, for `simulatedTransfer`.
   *  Null outside forks. */
  transferOf:
    | ((txHash: Hex, handlerId?: string) => SimulatedTransfer | undefined)
    | null = null;

  /**
   * Does something on the fork of another chain, then comes back: what a
   * module that reads a chain other than the script's uses inside
   * `sim:fork` (found structurally, as `forkComposer` is). The client
   * points at that fork while `fn` runs; putting the caller's back is the
   * caller's part. A chain the simulation has not been to is as it is
   * upstream, so `fn` runs with the client it has. Null outside forks.
   *
   * One visit at a time (a visit inside another is fine): the forks of
   * anvil and hardhat share one node, which goes from chain to chain.
   */
  visitFork: (<T>(chainId: number, fn: () => Promise<T>) => Promise<T>) | null =
    null;

  registerRelayHandler(handler: RelayHandler): void {
    if (!this.relayHandlers.some((h) => h.id === handler.id)) {
      this.relayHandlers.push(handler);
    }
  }
}
