/**
 * What a module asks of, and offers to, the simulation its commands run in.
 * The `sim` module is found among the loaded ones, so that no module depends
 * on it.
 */
import type { Address, Hex, PublicClient } from "viem";
import type { Module } from "../Module";
import type { Action, Report } from "../types";

const simOf = (module: Module) =>
  module.context.modules.find((m) => m.name === "sim") as
    | (Module & {
        mode?: string | null;
        registerRelayHandler?(handler: RelayHandler): void;
        transferOf?:
          | ((txHash: Hex, handlerId?: string) => SimulatedTransfer | undefined)
          | null;
      })
    | undefined;

/** What the `sim:fork` around the command runs on ("revm", "anvil"…), or
 *  null outside a simulation. */
export const activeSimMode = (module: Module): string | null =>
  simOf(module)?.mode ?? null;

/** Deliver what the command sends to another chain, or leaves to an off-chain
 *  service, when a simulation is running. Does nothing outside one. */
export function registerRelayHandler(
  module: Module,
  handler: RelayHandler,
): void {
  if (activeSimMode(module)) simOf(module)?.registerRelayHandler?.(handler);
}

/** A transfer a transaction of the running simulation sent. */
export interface SimulatedTransfer {
  /** The {@link RelayHandler} that carries it. */
  handlerId: string;
  /** All the source transaction’s logs, including transfers sharing its hash. */
  txLogs?: ReceiptLog[];
  srcChainId: number;
  dstChainId: number;
  /** `pending`: delivered when the script switches to its destination;
   *  `claimable`: waits for the script to claim it; `done`: arrived. */
  state: "pending" | "claimable" | "done";
  /** Prepare the claim on its destination fork. A collected claim must
   *  execute as part of the batch or proposal that carries it. */
  claim(report: Report, options: { collected: boolean }): Promise<Action[]>;
}

/** The transfer that `txHash` sent inside the running simulation, or
 *  undefined when it was not sent there. */
export const simulatedTransfer = (
  module: Module,
  txHash: Hex,
  handlerId?: string,
): SimulatedTransfer | undefined =>
  simOf(module)?.transferOf?.(txHash, handlerId);

/**
 * Log shape shared by real receipts (viem) and the synthetic receipts the
 * ethereumjs backend produces — the subset the relay engine needs.
 */
export interface ReceiptLog {
  address: Address;
  topics: Hex[];
  data: Hex;
}

/** A source-chain event a relay handler watches for. */
export interface RelaySourceEvent {
  /** topic0 (keccak256 of the event signature). */
  topic: Hex;
  /** Optional emitter filter; omit to match any address. */
  address?: Address;
}

/**
 * What carries a transfer to its destination on the forks of `sim:fork`,
 * given with {@link registerRelayHandler}.
 *
 * Delivery actions may be transaction actions with an arbitrary `from`
 * (executed impersonated on the destination fork), rpc actions using the
 * active mode's admin prefix (`anvil_setBalance`, …), or the two virtual
 * methods the fork's delivery executor implements: `sim_dealToken`
 * [token, to, amountHex] and `sim_addNativeBalance` [address, amountHex].
 */
export interface RelayHandler {
  /** Stable identifier, e.g. "cctp-v2" — used to dedupe registrations. */
  id: string;
  /** What it is called in a sentence ("CCTP"); its id when not said. */
  name?: string;
  /** Events to watch while a fork of `srcChainId` is active. */
  sourceEvents(srcChainId: number): RelaySourceEvent[];
  /**
   * Decode a matched log into its destination chain. Runs while the SOURCE
   * fork is still active (reads through `module.getClient()` see source
   * state). Return null to ignore the log. A destination equal to the
   * source is delivered right after the transaction that emitted the log
   * (what happens off-chain on the same chain, such as a solver's fill).
   * With `claim`, it is not delivered by itself: it waits for the script to
   * claim it, as the real one does ({@link simulatedTransfer}).
   */
  parse(
    log: ReceiptLog,
    ctx: { srcChainId: number; txLogs: ReceiptLog[] },
  ): Promise<{ dstChainId: number; note?: string; claim?: boolean } | null>;
  /**
   * Build the destination-leg actions. Runs while the DESTINATION fork is
   * active (`module.getClient()` reads destination state). For a transfer
   * that is claimed, the last transaction is the claim itself, which the
   * script sends; the simulation does what is before and after it.
   */
  buildDelivery(
    module: Module,
    log: ReceiptLog,
    ctx: {
      srcChainId: number;
      dstChainId: number;
      txLogs: ReceiptLog[];
      /** A claim may be inside a batch or proposal. Match its destination
       * event to confirm execution even when the outer call changes. */
      claim?: {
        /** Stable across retries of this transfer, unique within a run. */
        sequence: number;
        /** A batch or proposal will send this claim. */
        collected?: boolean;
        /** Temporary contracts during execution. With a shadow, park the
         *  original code there so the replacement can delegate to it. */
        standIn?(
          ...contracts: {
            address: Address;
            code: Hex;
            shadow?: Address;
            balance?: bigint;
          }[]
        ): void;
        confirmedBy(matches: (log: ReceiptLog) => boolean): void;
      };
      /** Where the handler says what it leaves out. */
      report: Report;
    },
  ): Promise<Action[]>;
}

/**
 * Fork composers: what a cross-chain protocol's off-chain operator does
 * before a transaction lands, done on the forks of `sim:fork`.
 *
 * A loaded module offers one as its `forkComposer` property. Before sending
 * a transaction on an anvil or hardhat fork, sim asks each composer; a
 * composer that recognises the transaction does its work on the other forks
 * and returns the transactions that must land before it in the same block.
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
