import {
  type CommandExpressionNode,
  ErrorException,
  type IModuleConstructor,
  type Module,
  type ModuleContext,
  type Report,
  type RootSimulation,
  type SimulationProvider,
  type SimulationScope,
} from "@evmcrispr/sdk";
import type { EntryRegistry } from "./entries";
import { createReport } from "./report";

/** A scope where nothing ran. */
export const emptyScope = (): SimulationScope => ({
  success: false,
  actions: [],
  chains: {},
  pendingTasks: [],
  forks: [],
});

/** How a host simulates a whole script. */
export interface RootSimulationOptions {
  using?: string;
  blockNumber?: number;
  authToken?: string;
  base?(chainId: number): Promise<number>;
  established?: boolean;
}

/** Opens the simulation a whole script runs in. The `sim` module supplies
 *  it, whether or not the script loads that module for itself. */
export async function openRootSimulation(input: {
  context: ModuleContext;
  load: (() => Promise<{ default: IModuleConstructor }>) | undefined;
  entries: EntryRegistry;
  body: CommandExpressionNode[];
  options: RootSimulationOptions;
}): Promise<RootSimulation> {
  const { context, load, entries, body, options } = input;
  const loaded = await load?.();
  const sim = loaded && new loaded.default(context);
  const open = (sim as Partial<SimulationProvider> | undefined)?.openSimulation;
  if (!sim || !open)
    throw new ErrorException("the sim module registered cannot run a script");
  const report: Report = createReport({
    entries,
    module: sim as Module,
    busy: () => {},
  });
  return open.call(sim, {
    ...options,
    body,
    report: {
      ...report,
      entry: (entry) =>
        entries.open({ ...entry, simulated: true, realRun: () => false }),
    },
  });
}
