import type { RootSimulation, SimulationProvider } from "@evmcrispr/sdk";
import { defineModule } from "@evmcrispr/sdk";
import { commands } from "./_generated";
import { type SIMULATION_MODES, types } from "./argTypes";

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
    import("./lib/session"),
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
  /** What the simulation running now runs on; null outside one. */
  get mode(): SimMode | null {
    return (this.context.simulation?.mode as SimMode | undefined) ?? null;
  }

  /** Runs a whole script in a simulation: what `simulate()` is made of. */
  async openSimulation(
    options: Parameters<SimulationProvider["openSimulation"]>[0],
  ): Promise<RootSimulation> {
    const [{ openScope }, { scopeOptions }] = await Promise.all([
      import("./lib/session"),
      import("./lib/options"),
    ]);
    const { using, authToken, ...rest } = options;
    return openScope(
      this,
      { ...rest, ...scopeOptions(using, authToken) },
      { lazy: true },
    );
  }
}
