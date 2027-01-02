import type { Address, Chain, PublicClient, Transport } from "viem";
import type { BindingsManager } from "../BindingsManager";
import type { IPFSResolver } from "../IPFSResolver";
import type { Module } from "../Module";
import type { OutputWasFirst } from "../utils/formerOutput";
import type { ArgDef, ArgType, OptDef } from "../utils/schema";
import type { Relay, SimulationSession } from "../utils/simulation";
import type { EventImportMap } from "../utils/suggestions";
import type { Value } from "../utils/value";
import type { Action, TransactionAction } from "./actions";
import type {
  AST,
  CommandExpressionNode,
  HelperFunctionNode,
  Node,
} from "./ast";
import type { DefValue } from "./bindings";
import type { CompletionOverrides } from "./completions";
import type {
  DeclaredErrors,
  NormalizedDeclaredErrorsOf,
} from "./declaredErrors";
import type { ActionReport } from "./outcomes";
import type { OutputDef } from "./outputs";
import type { CommandReport } from "./report";

/**
 * Narrow context object passed to every module instead of the full EVMcrispr
 * instance.  Contains only the services a module actually needs.
 */
/** Per-run store of simulated off-chain state. A command that skips a real
 *  off-chain side effect inside `sim:fork` (an API write, an upload) records
 *  the effect it would have had here; readers of the same off-chain source
 *  consult the store before the network, so later commands and helpers in
 *  the simulation observe it. Keys follow `<module>:<resource>:<id>`
 *  (`giveth:boostings:<userId>`). The store
 *  lives for one run and `sim:fork` puts it back when its block ends, so a
 *  simulated effect never leaves it. */
export interface OffchainOverlay {
  get<T>(key: string): T | undefined;
  set<T>(key: string, value: T): void;
  update<T>(key: string, fn: (prev: T | undefined) => T): T;
  delete(key: string): void;
  /** What puts every entry back to what it is now: a fork takes it when it
   *  starts, and uses it when it ends. */
  checkpoint(): () => void;
}

/** An action that a run prepared, with where it stands in the script. */
export interface PreparedAction {
  action: Action;
  chainId: number;
  /** The connected account at that point. */
  account?: Address;
}

/** The actions of a run that sends none, in order. */
export interface PreparedActions {
  readonly steps: readonly PreparedAction[];
  /** Whether what is read of the chain is the state they leave. */
  covers(chainId: number): boolean;
  /** The block they are prepared on. */
  base(chainId: number): Promise<number>;
}

export interface ModuleContext {
  /** Speculative editor evaluation for completions and hover. Never write
   * to a service or submit credentials on behalf of an edit. */
  readonly preview?: boolean;
  /** The host is only collecting actions, even inside a batch that would
   *  also collect actions during execution. Skip external writes. */
  readonly dryRun?: boolean;
  /** What is read and sent now is of a fork, not of the real chain. */
  readonly simulated?: boolean;
  /** The simulation the commands run in: the innermost `sim:fork`, or the
   *  one a host runs the whole script in. Supplied by the `sim` module. */
  simulation?: SimulationSession;
  /** Text explicitly supplied by the host; never opens files or streams. */
  readonly stdin?: string;
  readonly bindingsManager: BindingsManager;
  readonly nonces: Record<string, number>;
  readonly ipfsResolver: IPFSResolver;
  /** Simulated off-chain state recorded inside `sim:fork`. */
  readonly offchain: OffchainOverlay;

  /** What the run has prepared and not sent, when it only prepares. */
  readonly prepared?: PreparedActions;

  /** Shared mutable array of loaded non-std modules. */
  readonly modules: Module[];

  // Client / chain access
  getClient(): Promise<PublicClient>;
  getChainId(): Promise<number>;
  /** Return the full Chain object for the current chain, if known. */
  getChain(): Promise<Chain | undefined>;
  switchChainId(chainId: number): PublicClient;
  /** A client that reads the latest block, for what follows the chain as time
   *  passes. `getClient` reads one block for all the values of a transaction. */
  getLiveClient?(): Promise<PublicClient>;
  getConnectedAccount(retreiveInjected?: boolean): Promise<Address>;
  /** The account the current calls are sent from: the connected account,
   *  or the one an enclosing block executes as (a Safe, a forwarder, a
   *  DAO). What `@sender` resolves to. */
  getSender(): Promise<Address>;

  /** Get a Transport for the given chain, using configured RPC endpoints. */
  getTransport(chainId: number): Transport;

  // Mutation helpers used by fork / sim commands
  setClient(client: PublicClient): void;
  /** The transport of a client given to `setClient`: a read that fails with
   *  a `ProjectionError` stops the run, whoever catches it. */
  watchReads?(transport: Transport): Transport;
  setConnectedAccount(account: Address | undefined): void;
  /** Set (or clear, with undefined) the account the current calls are sent
   *  from; block commands that execute as another account use it. */
  setSender(sender: Address | undefined): void;

  /** Printed script output, without the terminating newline. What a command
   *  says besides goes to its `report`. */
  output(message: string): void;

  /** Abort signal for the current run, when the caller provided one.
   *  Long-running commands should check it between steps. */
  readonly signal?: AbortSignal;

  // Module registry (implemented by the runtime)
  /** Load a module by name from the pluggable registry. */
  loadModule(name: string): Promise<{ default: IModuleConstructor }>;
  /** List available (registered) module names for autocompletion. */
  getAvailableModuleNames(): string[];

  /** Parse EVML source into an AST. Provided by the runtime; used by
   *  `load --from` to parse external module files. */
  parseEvml(script: string): { ast: AST; errors: string[] };
  /** The one definition in the text of a file of `module`, whose body has the
   *  names of that module and of std, and none of the script's. */
  readDefinition?(module: Module, source: string): DefValue;

  /** Rejects parsed EVML that breaks a rule its text already shows, such as
   *  an amount written with decimals. Used on the module files a script
   *  loads; the script itself was checked before its first line. */
  checkRules?(body: Node[]): Promise<void>;

  /** The full source text of the script being interpreted, or undefined
   *  when none is running. Node locations are absolute over it, so
   *  `sliceNodeText` recovers any node's verbatim text (comments and
   *  all) for commands that ship a block's source elsewhere. */
  getSource(): string | undefined;

  /** The text a node was written as, in the script or in a module file it
   *  loads; undefined for a node nobody wrote, and where nothing runs. */
  textOf?(node: Node): string | undefined;
  /** Show a local check beside the assertions evaluated by the chain. */
  checkAssertion?(label: string, check: () => Promise<void>): Promise<void>;
  /** The comment above `node`: what describes a definition. */
  commentAbove?(node: Node): string | undefined;

  /** The std module instance, when the host runtime provides one (the
   *  execution interpreter does; analysis surfaces need not). Lets the
   *  on-chain helper dispatch fall back to std the same way the
   *  interpreter's unqualified-helper resolution does. */
  getStd?(): Module | undefined;

  /** A simulation starts: gives what ends (`done` with `detail`) the live
   *  boxes opened inside it, once it is over and their watches have seen the
   *  outcomes that just settled. */
  simulationBoxes?(): (detail: string) => Promise<void>;

  /** Set when the host asked a simulation for suggested assertions: each
   *  scope gives them by chain. */
  readonly suggest?: {
    tolerance: number;
    executor?: Address;
    /** Amounts are asserted exactly (`SuggestEnv.exact`). */
    exact?: boolean;
  };
}

/** Who is executing the current nodes: the user's script (default) or a
 *  def body of an EVML-defined module. Controls config-var access and the
 *  scope `set` binds into. */
export type ExecutionOrigin =
  | { kind: "user" }
  | {
      kind: "module";
      module: string;
      /** Where the module was loaded from, when that is a file of its own. */
      source?: string;
    };

/** State of an enclosing atomic batch context (`batch`, `connect`,
 *  `forward`). Non-batchable commands are rejected while it is set.
 *  A plain helper that reads the chain (`batchable: false`) gives a fixed
 *  snapshot, so an ordinary batch takes it only in the consecutive `set`
 *  commands it opens with: see `checkBatchRead`. Inline `addr::fn()` calls
 *  are rejected once the batch has collected actions. */
export interface BatchContext {
  /** Name of the batch-like command, used in error messages. */
  name: string;
  /** Whether the batch has already collected transaction actions. */
  hasActions: boolean;
  /** An ordinary batch got past the `set` commands it opens with. It stays
   *  so, also in the blocks inside it. */
  openingOver?: boolean;
  /** The calls it has so far, where one account makes them one after the
   *  other in one transaction: what reads inside it are made after. Absent
   *  where that is not known. */
  route?: {
    chainId: number;
    account: Address;
    calls: TransactionAction[];
  };
  /** The batch around it, whose calls come first. */
  outer?: BatchContext;
  /** Smart batch: the block compiles to a single on-chain composable
   *  execution instead of a build-time action list, so compile-faced
   *  helpers evaluate on-chain, in sequence — the non-batchable gate does
   *  not apply. */
  smart?: boolean;
  smartState?: import("../onchain/smart-types").SmartBatchState;
}

/** Actions collected while a command's block runs; see OutcomeRegistry. */
export interface ProvenanceFrame {
  collected: Action[];
  carried: boolean;
}

/** What a parameter of a command written in EVML was given. */
export interface GivenValue {
  name: string;
  /** Undefined when it was left out. */
  value: unknown;
  /** Reads the token it is an amount of (`n: uint256 of $token`). */
  token?(): Promise<unknown>;
  /** It is a chain (`to: chain`), by its id or its name. */
  isChain?: boolean;
}

/** The box of a command written in EVML, which the `exec` and `send` of its
 *  body share. */
export interface DefinitionBox {
  /** Before the body runs. `definition` is the `def` itself. */
  given(
    definition: Node | undefined,
    values: GivenValue[],
    /** The module that the definition is of. */
    origin?: ExecutionOrigin,
  ): Promise<void>;
}

export interface InterpretOptions {
  blockInitializer?(): Promise<void>;
  actionCallback?(action: Action, report?: ActionReport): Promise<unknown>;
  /** The enclosing atomic batch context, if any. */
  batchContext?: BatchContext;
  /** What the block makes is not sent as it is, but made into something else
   *  by its command: no state has it. A `batchContext` says so already.
   *  One object for each such block, which what its commands did is kept by
   *  (see `unseenBy`). */
  carried?: object;
  /** Execution origin of the nodes being interpreted (defaults to user). */
  origin?: ExecutionOrigin;
  /** True in a simulation, including lines outside an explicit fork in
   *  a host's simulate() run. Commands
   *  with off-chain side effects (API writes, wallet signatures) must skip
   *  them when set — the chain is fake but the side effects would be real.
   *  Record the skipped effect in `context.offchain` instead (see
   *  `OffchainOverlay`), so later reads of that off-chain source in the same
   *  simulation see it. */
  simulation?: boolean;
  /** Collects the actions a command's block produces, so the interpreter can
   *  link them to the actions the command returns (their carriers). */
  provenance?: ProvenanceFrame;
  /** The box of the command written in EVML whose body these nodes are. */
  box?: DefinitionBox;
  /** A task is asked for: one that has no plain value yet will do. */
  task?: boolean;
}

export type NodeInterpreter<T extends Node = Node> = (
  n: T,
  options?: Partial<InterpretOptions>,
) => Promise<any>;
export type NodesInterpreter = (
  nodes: Node[],
  sequentally?: boolean,
  options?: Partial<InterpretOptions>,
) => Promise<any[]>;
export type NodesInterpreters = {
  interpretNode: NodeInterpreter;
  interpretNodes: NodesInterpreter;
  /** Evaluates several nodes in a way of the caller's own: see
   *  `evaluateAll` in utils, which is how to use it. */
  evaluateAll?<N extends Node, T>(
    nodes: readonly N[],
    evaluate: (node: N) => Promise<T>,
  ): Promise<T[]>;
  actionCallback?(action: Action, report?: ActionReport): Promise<unknown>;
  /** The enclosing atomic batch context, if any. */
  batchContext?: BatchContext;
  /** The block around it that is made into something else, if any. */
  carried?: object;
  /** Execution origin of the running command/helper (defaults to user). */
  origin?: ExecutionOrigin;
  /** True during simulation, including inside `sim:fork`. Skip real-world side
   *  effects (API writes, wallet signatures). */
  simulation?: boolean;
  /** Show a wallet request replaced by a simulation-only operation.
   *  Observers see it, but it is never sent or counted as a receipt. */
  previewWallet?(action: Extract<Action, { type: "wallet" }>): void;
  provenance?: ProvenanceFrame;
  box?: DefinitionBox;
  /** Send actions now, ahead of the command's return, through the same
   *  path as returned actions: each is sent once, so the command may (and
   *  should) still return them. Does nothing when the run only collects
   *  actions. Resolves to what the host returned for each one it sent.
   *  Absent outside commands. */
  dispatch?(actions: Action[]): Promise<unknown[]>;
  /** Where this call says what it does: commands and helpers are given it
   *  beside their options. Absent where no script runs. */
  report?: CommandReport;
  /** Where the command leaves what it gives, in the order it declares. */
  outputs?: {
    values: Value[];
    /** What the line still waits for once its actions were sent. */
    after?(report: CommandReport): Promise<void>;
  };
};

export type CommandFunction<T extends Module = Module> = (
  module: T,
  c: CommandExpressionNode,
  interpreters: NodesInterpreters,
) => Promise<Action[] | void>;
/**
 * A registered helper: the wrapper `defineHelper` returns, plus the
 * metadata it carries. `E` is the helper's declared-error schema; storage
 * (registries, import maps) uses the erased default, which accepts a
 * definition with any schema.
 */
export type HelperFunction<
  T = Module,
  E extends DeclaredErrors = DeclaredErrors,
> = {
  (
    module: T,
    h: HelperFunctionNode,
    interpreters: NodesInterpreters,
  ): Promise<Value | undefined>;
  /** The helper's declared errors, normalized and deeply frozen (an empty
   *  block when it declares none). Absent only on helpers built by hand
   *  rather than by `defineHelper` (EVML-defined modules). */
  errors?: NormalizedDeclaredErrorsOf<E>;
  /** The title of a box may use it: see `defineHelper`. */
  inTitles?: boolean;
  /** The definition of a helper that its module has written in EVML. */
  definition?(module: Module): DefValue;
};

/** Lazy loader: () => Promise<HelperFunction>. Resolved on first use. */
export type HelperLoader<M extends Module = Module> = () => Promise<
  HelperFunction<M>
>;

/** Helper is either eager (HelperFunction) or lazy (HelperLoader). */
export type HelperOrLoader<M extends Module = Module> =
  | HelperFunction<M>
  | HelperLoader<M>;

export type HelperFunctions<T extends Module = Module> = Record<
  string,
  HelperOrLoader<T>
>;

/** Whether a command may run inside an atomic batch context
 *  (batch / connect / forward). Default true. A function receives the
 *  parsed args and opts; return true, false, or a string reason. */
export type BatchableSpec =
  | boolean
  | ((
      args: Record<string, any>,
      opts: Record<string, any>,
    ) => boolean | string);

/**
 * A registered command: what `defineCommand` returns. `E` is the command's
 * declared-error schema; storage (registries, import maps) uses the erased
 * default, which accepts a definition with any schema.
 */
export interface ICommand<
  M extends Module = Module,
  E extends DeclaredErrors = DeclaredErrors,
> {
  smartSupport?: {
    kind: "runtime" | "static" | "incompatible";
    reason?: string;
  };
  /** Which of its calls a return capture reads, from the end if negative. */
  primaryCall?: number;
  run: CommandFunction<M>;
  argDefs: ArgDef[];
  optDefs: OptDef[];
  /** What `> ...` names of it. */
  outputs?: OutputDef[];
  outputWasFirst?: OutputWasFirst;
  /** The command's declared errors, normalized and deeply frozen (an empty
   *  block when it declares none). Absent only on commands built by hand
   *  rather than by `defineCommand` (EVML-defined modules). */
  errors?: NormalizedDeclaredErrorsOf<E>;
  /** Override type-driven completions for specific args or opts by name. */
  completions?: CompletionOverrides;
  /** Human-readable description shown in hover tooltips. */
  description?: string;
  /** Whether this command may run inside an atomic batch context. */
  batchable?: BatchableSpec;
  /** When the script goes on after it, if that is once its task ended. */
  waits?: string;
  /** Its block is no batch, but its calls go out as one transaction. */
  sendsTogether?: boolean;
  /** Whether this command opens an atomic batch context around its block
   *  body (`batch`, `connect`, `forward`). */
  createsBatchContext?: boolean;
  /** Only available when `VITE_PUBLIC_EXPERIMENTAL` is enabled. */
  experimental?: boolean;
  /** The definition of a command that its module has written in EVML. */
  definition?(module: Module): DefValue;
}

/** Lazy loader: () => Promise<ICommand>. Resolved on first use. */
export type CommandLoader<M extends Module = Module> = () => Promise<
  ICommand<M>
>;

/** Command is either eager (ICommand) or lazy (CommandLoader). */
export type CommandOrLoader<M extends Module = Module> =
  | ICommand<M>
  | CommandLoader<M>;

export type Commands<T extends Module = Module> = Record<
  string,
  CommandOrLoader<T>
>;

export async function resolveCommand<M extends Module = Module>(
  commandOrLoader: CommandOrLoader<M>,
): Promise<ICommand<M>> {
  return typeof commandOrLoader === "function"
    ? commandOrLoader()
    : commandOrLoader;
}

export async function resolveHelper<M extends Module = Module>(
  helperOrLoader: HelperOrLoader<M>,
): Promise<HelperFunction<M>> {
  // Loaders are 0-arity; helper functions have 3+ params
  if (helperOrLoader.length === 0) {
    return (helperOrLoader as HelperLoader<M>)();
  }
  return helperOrLoader as HelperFunction<M>;
}

/** Entry in a command import map: lazy loader + optional metadata. */
export type CommandImportEntry = {
  load: () => Promise<{ default: ICommand<any> }>;
  /** Human-readable description shown in completions and hover tooltips. */
  description?: string;
  /** Only available when `VITE_PUBLIC_EXPERIMENTAL` is enabled. */
  experimental?: boolean;
};

/** Map of name -> command import entry (loader + optional metadata). */
export type CommandImportMap = Record<string, CommandImportEntry>;

/** Simplified arg definition stored in import metadata (no functions). */
export type HelperArgDefEntry = {
  name: string;
  type: string | string[];
  fractional?: boolean;
  optional?: boolean;
  rest?: boolean;
  /** Only fillable by name (`name:value`), never positionally. */
  namedOnly?: boolean;
  /** Human-readable description for documentation. */
  description?: string;
  /** How a parameter of a definition is written: `fee!: uint256 = 1`. */
  written?: string;
};

/** Entry in a helper import map: lazy loader + optional metadata. */
export type HelperImportEntry = {
  load: () => Promise<{ default: HelperFunction<any> }>;
  returnType?: ArgType;
  hasArgs?: boolean;
  argDefs?: HelperArgDefEntry[];
  /** Human-readable description shown in hover tooltips. */
  description?: string;
  /** Only available when `VITE_PUBLIC_EXPERIMENTAL` is enabled. */
  experimental?: boolean;
  /** This key is a helper's on-chain face (`name!`, registered by codegen
   *  when the definition declares a `compile` face). */
  onchain?: boolean;
  /** The definition's `batchable` flag (only recorded when `false`), so
   *  the analyzer can gate batch use without dynamically importing the
   *  helper. */
  batchable?: boolean;
  /** The definition's `switchesChain` flag (only recorded when true). */
  switchesChain?: boolean;
  /** It is written in EVML. */
  evml?: boolean;
  /** The definition's `countsOwnArgs` flag (only on the on-chain face, and
   *  only recorded when true). */
  countsOwnArgs?: boolean;
  /** Whether this `!` face answers something else than the plain one. */
  facesDiffer?: boolean;
};

/** Map of name -> helper import entry (loader + return type). */
export type HelperImportMap = Record<string, HelperImportEntry>;

export interface ModuleExports<T extends Module = Module> {
  default: IModuleConstructor;
  commands: Commands<T>;
  helpers: HelperFunctions<T>;
}

export interface IModuleConstructor {
  new (context: ModuleContext): Module;
  /** Module name as registered in the language (`load <moduleName>`). */
  readonly moduleName: string;
  /** Human-readable module description, surfaced in completions. */
  readonly moduleDescription?: string;
  /** Events this module turns into suggested assertions after a
   *  simulation (codegen'd from `src/events`). */
  readonly events?: EventImportMap;
  /** Fetches the relays a simulation stands in for it with. */
  readonly relays?: () => Promise<readonly Relay<any>[]>;
  /** Each command's and helper's code loader, the same ones an instance
   *  calls: a host can fetch a script's commands before it runs them. */
  readonly commandLoaders?: Readonly<Record<string, () => Promise<unknown>>>;
  readonly helperLoaders?: Readonly<Record<string, () => Promise<unknown>>>;
}
