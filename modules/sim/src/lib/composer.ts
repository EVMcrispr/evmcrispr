import type { Module } from "@evmcrispr/sdk";
import { ErrorException } from "@evmcrispr/sdk";
import type { Address, Hex, PublicClient } from "viem";

/**
 * Fork composers: what a cross-chain protocol's off-chain operator does
 * before a transaction lands, done on the forks of `sim:fork`.
 *
 * A loaded module offers one as its `forkComposer` property; sim finds it
 * through `module.context.modules`, so neither package depends on the other
 * (as with relay handlers). Before sending a transaction on an anvil or
 * hardhat fork, sim asks each composer; a composer that recognises the
 * transaction does its work on the other forks and returns the transactions
 * that must land before it in the same block.
 */

/** A transaction, sent from any account (impersonated on the fork). */
export interface ComposeTx {
  from: Address;
  to?: Address;
  data?: Hex;
  value?: bigint;
  gas?: bigint;
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
}

/** One frame of a call trace (`callTracer`), with its sub-calls. */
export interface CallFrame {
  type: string;
  from: Address;
  to?: Address;
  input: Hex;
  output?: Hex;
  value?: Hex;
  error?: string;
  calls?: CallFrame[];
}

/** A fork other than the one the transaction is sent on. */
export interface ComposeFork {
  chainId: number;
  publicClient: PublicClient;
  /** Any JSON-RPC method on this fork. Admin methods are written with the
   *  `anvil_` prefix; on hardhat they become `hardhat_`. */
  rpc(method: string, params: unknown[]): Promise<unknown>;
  /** Send a transaction from any account and wait for it. Its receipt's
   *  status, `"success"` or `"reverted"`. */
  send(tx: ComposeTx): Promise<{ status: string; hash: Hex }>;
}

export interface ComposeCtx extends ComposeFork {
  /** Whether this fork can compose (anvil, hardhat): when false, `trial`
   *  and `onFork` throw ComposeUnsupported. */
  supported: boolean;
  /** Whether `debug_traceCall` sees this fork. An in-process one has no
   *  node of its own: the chain's would trace the chain as it is. */
  traces: boolean;
  /** Run `before`, then `tx`, in one block, and undo all of it. The trace
   *  of `tx`, whose `error` says whether it failed. */
  trial(before: ComposeTx[], tx: ComposeTx): Promise<CallFrame>;
  /** Do something on the fork of `chainId`, then come back. */
  onFork<T>(chainId: number, fn: (fork: ComposeFork) => Promise<T>): Promise<T>;
}

export interface ForkComposer {
  id: string;
  /**
   * The transactions `tx` needs before it in its block, or undefined when
   * this composer has nothing to do with it.
   */
  compose(tx: ComposeTx, ctx: ComposeCtx): Promise<ComposeTx[] | undefined>;
  /**
   * What to say when a transaction it did not compose, because the fork
   * traces nothing, reverts with `revertData`: undefined when the revert has
   * nothing to do with this composer.
   */
  explain?(revertData: Hex, chainId: number): string | undefined;
}

/** Thrown by `trial` and `onFork` on a fork that cannot run them: the
 *  in-process forks, which keep no blocks of their own to fill, and
 *  Tenderly. */
export class ComposeUnsupported extends ErrorException {
  constructor(mode: string) {
    super(
      `a fork run --using ${mode} cannot prepare a cross-chain transaction: use --using anvil or --using hardhat`,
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
