import type { ForkComposer, Module } from "@evmcrispr/sdk";
import { ErrorException } from "@evmcrispr/sdk";

/** Thrown by `trial` and `onFork` on a fork that cannot run them: the
 *  in-process forks, which keep no blocks of their own to fill, and
 *  Tenderly. Anvil also replays some Arbitrum forks without mining. */
export class ComposeUnsupported extends ErrorException {
  constructor(mode: string) {
    super(
      mode === "anvil"
        ? "Anvil replays this Arbitrum fork through eth_simulateV1 to override ArbSys. Same-block composition requires a fork that mines transactions."
        : `a fork run --using ${mode} cannot prepare a cross-chain transaction: use --using anvil or --using hardhat`,
    );
    // Composers live in other packages: they tell it by name.
    Object.defineProperty(this, "name", { value: "ComposeUnsupported" });
  }
}

/** The composers offered by the loaded modules. */
export function composersOf(module: Module): ForkComposer[] {
  const found: ForkComposer[] = [];
  for (const m of module.context.modules) {
    const composer = (m as { forkComposer?: unknown }).forkComposer;
    if (
      composer &&
      typeof (composer as ForkComposer).compose === "function" &&
      !found.some((c) => c.id === (composer as ForkComposer).id)
    )
      found.push(composer as ForkComposer);
  }
  return found;
}
