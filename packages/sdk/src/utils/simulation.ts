/**
 * What a module asks of, and offers to, the simulation its commands run in:
 * `module.context.simulation`, which the `sim` module supplies.
 */
import type { Address, Hex, PublicClient } from "viem";
import type { Module } from "../Module";
import type {
  Action,
  CommandExpressionNode,
  Report,
  TransactionAction,
} from "../types";
import type { CommandReport } from "../types/report";
import type { Suggestion } from "./suggestions";

/** What one transaction of a simulation cost. */
export interface SimulatedTransaction {
  hash?: Hex;
  status: "success" | "reverted";
  /** Who paid for it: its sender, unless another account sponsored it. */
  payer: Address;
  blockNumber?: bigint;
  gas: SimulatedGas;
  /** It stands for work that costs nothing live: no part of an estimate. */
  noGas?: true;
}

/** Gas units used, and what was paid for them in the chain's currency. */
export interface SimulatedGas {
  used: bigint;
  paid: bigint;
}

/** What one scope of a simulation did on one chain. */
export interface SimulatedChain {
  transactions: SimulatedTransaction[];
  gas: SimulatedGas & { byPayer: Record<Address, SimulatedGas> };
  /** Suggested `assert` lines, when the host asked for them and the scope
   *  ended well. */
  suggestions?: Suggestion[];
  /** More was emitted than was looked at: the list may lack some. */
  suggestionsTruncated?: true;
  /** Why none could be given with their guarantees; the list is empty. */
  suggestionsError?: string;
}

/** Work a scope left for somebody else to do. Not a failure. */
export interface PendingTask {
  title: string;
  /** What it waits for. */
  detail: string;
  state: "pending" | "claimable";
  chainId: number;
}

/** What one scope of a simulation did itself: the script around its forks,
 *  or one `sim:fork`. What a fork inside it did is in `forks`. */
export interface SimulationScope {
  success: boolean;
  error?: string;
  /** In the order they ran, each with its chain. */
  actions: Action[];
  /** By chain id. A chain where nothing was sent has no entry. */
  chains: Record<number, SimulatedChain>;
  pendingTasks: PendingTask[];
  /** One for each time a `sim:fork` directly inside this scope ran. */
  forks: SimulationScope[];
}

/**
 * A transaction that is not over, on a fork: the calls of a batch made one by
 * one, and what the chain is asked between two of them. Nothing of it stays.
 */
export interface OpenCalls {
  /** Whether something else has run since, which ended it. */
  readonly over: boolean;
  /** Makes the next call. One that reverts throws and changes nothing. */
  call(from: Address, action: TransactionAction): Promise<void>;
  /** Takes back the last calls. */
  undo(calls: number): Promise<void>;
  request(args: { method: string; params?: unknown }): Promise<unknown>;
  close(): Promise<void>;
}

/** The simulation the commands run in, as `module.context.simulation`. */
export interface SimulationSession {
  /** What it runs on ("revm", "anvil"…). */
  readonly mode: string;
  readonly scope: SimulationScope;
  registerRelayHandler(handler: RelayHandler): void;
  transferOf(txHash: Hex, handlerId?: string): SimulatedTransfer | undefined;
  /**
   * Does something on the fork of another chain, then comes back. The
   * client points at that fork while `fn` runs; putting the caller's back is
   * the caller's part. A chain the simulation has not been to is as it is
   * upstream, so `fn` runs with the client it has.
   *
   * One visit at a time (a visit inside another is fine): the forks of
   * anvil and hardhat share one node, which goes from chain to chain.
   */
  visitFork<T>(chainId: number, fn: () => Promise<T>): Promise<T>;
  /** Opens a transaction that `sender` sends to `to` on the fork it is on,
   *  to look at the state between its calls. */
  openCalls(sender: Address, to?: Address): Promise<OpenCalls>;
}

/** The simulation a whole script runs in, as the host drives it. */
export interface RootSimulation {
  execute(action: Action): Promise<unknown>;
  /** Ends it, however the script ended, and puts back what was before. */
  close(failure?: { error: unknown }): Promise<SimulationScope>;
}

/** What the `sim` module offers a host that simulates a whole script. */
export interface SimulationProvider {
  openSimulation(options: {
    using?: string;
    blockNumber?: number;
    authToken?: string;
    body: CommandExpressionNode[];
    report: Report & Pick<CommandReport, "entry">;
    /** The block to fork each chain at, where one is known. */
    base?(chainId: number): Promise<number>;
    /** Send a batch only as its account already can. */
    established?: boolean;
  }): Promise<RootSimulation>;
}

/** What the simulation around the command runs on ("revm", "anvil"…), or
 *  null outside one. */
export const activeSimMode = (module: Module): string | null =>
  module.context.simulation?.mode ?? null;

/** Deliver what the command sends to another chain, or leaves to an off-chain
 *  service, when a simulation is running. Does nothing outside one. */
export function registerRelayHandler(
  module: Module,
  handler: RelayHandler,
): void {
  module.context.simulation?.registerRelayHandler(handler);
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
  module.context.simulation?.transferOf(txHash, handlerId);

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
