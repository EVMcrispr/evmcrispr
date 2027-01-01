import { ErrorException } from "@evmcrispr/sdk";

/** Thrown by `trial` and `onFork` on a fork that cannot run them: the
 *  in-process forks with one transaction in each block (all but revm), and
 *  Tenderly. Anvil also replays some Arbitrum forks without mining. */
export class ComposeUnsupported extends ErrorException {
  constructor(mode: string) {
    super(
      mode === "anvil"
        ? "Anvil replays this Arbitrum fork through eth_simulateV1 to override ArbSys. Same-block composition requires a fork that mines transactions."
        : `a fork run --using ${mode} cannot prepare a cross-chain transaction: use --using revm, --using anvil or --using hardhat`,
    );
    // Composers live in other packages: they tell it by name.
    Object.defineProperty(this, "name", { value: "ComposeUnsupported" });
  }
}
