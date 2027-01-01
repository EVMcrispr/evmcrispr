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
import type { Task } from "../types/task";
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
  /** Whether the fork it is on can do something: see {@link SimCapability}. */
  supports(capability: SimCapability): Promise<boolean>;
  /** What its transactions sent that a relay carries, in that order. */
  transfers(): SimulatedTransfer[];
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
  /** Does what others do on the fork of `chainId`, and comes back: `prepare`
   *  reads that fork and gives the actions. Gives their receipts. */
  act(chainId: number, prepare: () => Promise<Action[]>): Promise<unknown[]>;
  /** Runs `run`, which executes actions on the fork it is on, and puts the
   *  forks back if it fails. */
  attempt<T>(
    run: (execute: (action: Action) => Promise<unknown>) => Promise<T>,
  ): Promise<T>;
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

/** A transfer a transaction of the running simulation sent. */
export interface SimulatedTransfer {
  /** The transaction that sent it, and the log that says so. */
  txHash: Hex;
  log: ReceiptLog;
  /** The {@link Relay} that carries it. */
  handlerId: string;
  /** All the source transaction’s logs, including transfers sharing its hash. */
  txLogs: ReceiptLog[];
  srcChainId: number;
  dstChainId: number;
  /** `pending`: on its way, until something makes it go on (`advance`);
   *  `claimable`: waits for the script to claim it; `done`: arrived. */
  state: "pending" | "claimable" | "done";
  /** Does what others do for a pending one: delivers it, or makes it
   *  claimable. Nothing else does, such as a change of chain. */
  advance(report: Report): Promise<void>;
  /** Prepare the claim on its destination fork. A collected claim must
   *  execute as part of the batch or proposal that carries it. */
  claim(
    report: Report,
    options: { collected: boolean; task: Task },
  ): Promise<Action[]>;
}

/** The transfers that `txHash` sent inside the running simulation: none when
 *  it was not sent there. */
export const simulatedTransfers = (
  module: Module,
  txHash: Hex,
): SimulatedTransfer[] =>
  module.context.simulation
    ?.transfers()
    .filter((sent) => sent.txHash === txHash.toLowerCase()) ?? [];

/**
 * Log shape shared by real receipts (viem) and the synthetic receipts the
 * ethereumjs backend produces — the subset the relay engine needs.
 */
export interface ReceiptLog {
  address: Address;
  topics: Hex[];
  data: Hex;
}

/** A source-chain event a relay watches for. */
export interface RelaySourceEvent {
  /** topic0 (keccak256 of the event signature). */
  topic: Hex;
  /** Optional emitter filter; omit to match any address. */
  address?: Address;
}

/** What a relay is told when it prepares the work on the destination. */
export interface DeliveryContext {
  srcChainId: number;
  dstChainId: number;
  txLogs: ReceiptLog[];
  /** A claim may be inside a batch or proposal. Match its destination
   * event to confirm execution even when the outer call changes. */
  claim?: {
    /** The claim's own task, for what is prepared on the fork before it. */
    task: Task;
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
  /** Where the relay says what it leaves out. */
  report: Report;
}

/**
 * What only some forks can do:
 *
 * - "traces": tell the calls a transaction makes (`debug_traceCall`).
 * - "blocks": put several transactions in one block.
 * - "openCalls": make the calls of one transaction one at a time, and be read
 *   between them.
 *
 * Using one that is missing throws, and the error says which forks have it:
 * ask only when there is something else to do.
 */
export type SimCapability = "traces" | "blocks" | "openCalls";

/** A relay that works after a transaction, from the events it left. */
interface RecognizingRelay<M extends Module> {
  /** Events to watch while a fork of `srcChainId` is active. */
  events(srcChainId: number): RelaySourceEvent[];
  /**
   * Decode a matched log into its destination chain. Runs while the SOURCE
   * fork is still active (reads through `module.getClient()` see source
   * state). Return undefined when there is nothing to deliver. What is found
   * is on its way until a task waits for it
   * ({@link SimulatedTransfer.advance}). With `claim`, it is then for the
   * script to claim, as the real one is.
   */
  recognize(
    module: M,
    log: ReceiptLog,
    ctx: { srcChainId: number; txLogs: ReceiptLog[] },
  ): Promise<
    { dstChainId: number; note?: string; claim?: boolean } | undefined
  >;
  /**
   * Build the destination-leg actions. Runs while the DESTINATION fork is
   * active (`module.getClient()` reads destination state). For a transfer
   * that is claimed, the last transaction is the claim itself, which the
   * script sends; the simulation does what is before and after it. They are
   * transactions with an arbitrary `from` (sent impersonated) or what only a
   * fork can do (`addNative`, `addToken`, `writeStorage`). A relay that only
   * observes has none.
   */
  deliver?(module: M, log: ReceiptLog, ctx: DeliveryContext): Promise<Action[]>;
}

/** A relay that works before a transaction lands. */
interface ComposingRelay {
  /**
   * The transactions `tx` needs before it in its block, or undefined when
   * this relay has nothing to do with it.
   */
  compose(tx: ComposeTx, ctx: ComposeCtx): Promise<ComposeTx[] | undefined>;
  /**
   * What to say when a transaction it did not compose, because the fork
   * traces nothing, reverts with `revertData`: undefined when the revert has
   * nothing to do with this relay.
   */
  explain?(revertData: Hex, chainId: number): string | undefined;
}

/**
 * What works outside the chain for a protocol (a bridge's relayer, an
 * order's solver, a cross-chain composer), as a simulation stands in for
 * it. A module lists its relays in `defineModule`, and they apply wherever
 * it is loaded, whoever sends the transaction.
 */
export type Relay<M extends Module = Module> = {
  /** Stable identifier, e.g. "cctp-v2". */
  id: string;
  /** What it is called in a sentence ("CCTP"); its id when not said. */
  name?: string;
} & (
  | (RecognizingRelay<M> & Partial<ComposingRelay>)
  | (ComposingRelay & { [K in keyof RecognizingRelay<M>]?: undefined })
);

/** Declares a {@link Relay}. */
export const defineRelay = <M extends Module, const R extends Relay<M>>(
  relay: R & Relay<M>,
): R => relay;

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
  /** Whether this fork can do something. Without "blocks", `trial` and
   *  `onFork` throw ComposeUnsupported. */
  supports(capability: SimCapability): Promise<boolean>;
  /** Run `before`, then `tx`, in one block, and undo all of it. The trace
   *  of `tx`, whose `error` says whether it failed. */
  trial(before: ComposeTx[], tx: ComposeTx): Promise<CallFrame>;
  /** Do something on the fork of `chainId`, then come back. */
  onFork<T>(chainId: number, fn: (fork: ComposeFork) => Promise<T>): Promise<T>;
}
