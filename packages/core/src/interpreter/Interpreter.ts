import Std from "@evmcrispr/module-std";
import type {
  Action,
  ActionOutcome,
  BatchContext,
  Binding,
  CommandExpressionNode,
  EntryHandle,
  IModuleConstructor,
  Module,
  ModuleContext,
  Report,
  SimulationScope,
  TransactionAction,
} from "@evmcrispr/sdk";
import {
  BindingsManager,
  BindingsSpace,
  ControlFlowSignal,
  chainLabel,
  checkLogOrigin,
  clientFor,
  ErrorException,
  ExitSignal,
  ExperimentalDisabledError,
  isBatchedAction,
  isRpcAction,
  isSmartBatchAction,
  isTransactionAction,
  isWalletAction,
  outsideText,
  ProjectionError,
  RevertError,
  resolveChain,
} from "@evmcrispr/sdk";
import type {
  ActionReport,
  Entry,
  EntryUpdate,
  NodeInterpreter,
  NodesInterpreter,
  OffchainOverlay,
  RelativeBinding,
} from "@evmcrispr/sdk/host";
import {
  CommandError,
  createOffchainOverlay,
  defaultTransport,
  experimentalDisabledMessage,
  hostValue,
  IPFSResolver,
  isExperimentalEnabled,
  isTxHash,
  plannedActions,
  projectionFailure,
  waitForSubmittedTransaction,
} from "@evmcrispr/sdk/host";
import type { Address, Chain, PublicClient, Transport } from "viem";
import { createPublicClient, http } from "viem";
import { mainnet } from "viem/chains";

import { firstBrokenRule } from "../analysis/rules";
import { actionDetails } from "../clear-signing/details";
import { namesFrom } from "../clear-signing/names";
import { clearSigningCopy } from "../clear-signing/registry";
import type { NameSource } from "../clear-signing/types";
import type { ModuleRegistry } from "../evml/registry";
import type { EvmlConfig } from "../evml/types";
import { parseScript } from "../parsers/script";
import { AssertionBox } from "./assertions";
import { untilCancelled } from "./cancellation";
import { classifyError } from "./classify";
import { EntryRegistry, STOPPED_FOLLOWING } from "./entries";
import { EntryLines } from "./entry-lines";
import {
  createInterpreter,
  type InterpretCtx,
  makeExecuteWithCaptures,
  makeExecutionResolveCallExpression,
  makeExecutionResolveCommand,
  makeExecutionResolveHelper,
  makeResolveBlockExpression,
} from "./index";
import { readDefinition } from "./moduleFiles";
import {
  type Asked,
  type NamedSend,
  NameRegistry,
  readAction,
  sendsTransaction,
  waitOf,
} from "./names";
import { OpenBatch } from "./open-batch";
import {
  blockOf,
  checkReceiptOutcome,
  OutcomeRegistry,
  receiptHashes,
  receiptStatus,
} from "./outcomes";
import { Places } from "./places";
import { prefetchScript, scriptNeeds } from "./prefetch";
import { Projection, type ProjectionFork } from "./projection";
import { createReport } from "./report";
import { runsAlone } from "./resolution";
import {
  emptyScope,
  openRootSimulation,
  type RootSimulationOptions,
} from "./root-simulation";
import { SourceRegistry } from "./sources";
import { failuresTo, ReadWindow } from "./window";

type LogListener = (line: string) => void;

type ActionCallback = (
  action: Action,
  report?: ActionReport,
) => Promise<unknown>;

/**
 * The low-level EVML runtime: parses and interprets a script against a
 * module registry and environment config. Most consumers should use the
 * `evml` tagged-template API instead; `Interpreter` is the escape hatch
 * for tests and advanced embedding (direct access to `interpretNode`,
 * `bindingsManager`, `getModule`, ...).
 */
export class Interpreter {
  readonly bindingsManager: BindingsManager;
  readonly registry: ModuleRegistry;

  #std!: Std;
  #modules: Module[];
  #nonces: Record<string, number>;
  #dispatchCount = 0;
  #offchain: OffchainOverlay;
  /** Per run, when it sends nothing: the state its actions leave. */
  #projection?: Projection;
  /** The batch that the line under way is of. */
  #batch?: BatchContext;
  /** What reads inside a batch that is being built. */
  #openBatch!: OpenBatch;
  /** The fork of it in a run that sends: of the chain as it is by then. */
  #batchFork?: Projection;
  #suggest?: ModuleContext["suggest"];
  #account: Address | undefined;
  #source: string | undefined;
  #sender: Address | undefined;
  #chainId: number;
  #chain: Chain | undefined;

  #logListeners: LogListener[];
  #lineListeners: ((line: number | null) => void)[];
  #actionObservers: ((action: Action) => void)[];
  #onOutput?: (message: string) => void;
  #stdin?: string;
  #signal?: AbortSignal;

  /** Per run: which action carries which, and how each ended. */
  #outcomes = new OutcomeRegistry();
  /** Per run: what commands say their actions do, for the boxes of sends. */
  #names = new NameRegistry();
  /** Per run: what its commands, its sends and its calls say. */
  #entries!: EntryRegistry;
  #onEntry?: (entry: Entry) => void;
  /** The same as lines, for the log listeners. */
  #lines = this.#newLines();
  #newLines() {
    return new EntryLines((line) => {
      for (const listener of this.#logListeners) listener(line);
    });
  }
  /** Per run: the box its assertions share. */
  #assertions!: AssertionBox;
  /** Per run: where its nodes were written. */
  #sources = new SourceRegistry();
  /** Wait for holding entries before `interpret()` resolves. */
  #follow: boolean;
  /** Say what each transaction does. */
  #details: boolean;
  /** Per run: the names of the tokens that those say. */
  #tokenNames!: NameSource;
  /** The current run sends to a host (an action callback exists). */
  #realRun = false;
  /** The host simulates the whole run. */
  #simulation = false;
  /** Lines under way that are of a fork. */
  #forkLines = 0;
  /** The clients made here, which read the real chain. */
  readonly #ownClients = new WeakSet<object>();

  #client: PublicClient | undefined;
  /** The client is the one of a fork (`sim:fork`). */
  #simulated = false;

  #ipfsResolver: IPFSResolver;
  #transports?: Record<number, Transport>;
  /** The block the script's reads are made from. */
  readonly #window = new ReadWindow();
  /** Per run: the first read that the state after its actions could not
   *  answer. Nothing the run does after it can be relied on. */
  #unprojected?: ProjectionError;
  /** Per run: the last action that changes each chain, and each fork. */
  readonly #lastSends = new Map<string, Action>();
  /** Where the script says what runs and what made each action. */
  #places = new Places();
  /** Every statement ran: nothing is read for a transaction any more. */
  #scriptOver = false;
  /** Captures wrapper bound to this instance — used by the execution-mode
   *  command resolver. Built lazily once `interpretNode` is available. */
  #executeWithCaptures!: ReturnType<typeof makeExecuteWithCaptures>;

  constructor(registry: ModuleRegistry, config: EvmlConfig = {}) {
    this.registry = registry;
    this.bindingsManager = new BindingsManager();
    this.#modules = [];
    this.#nonces = {};
    this.#offchain = createOffchainOverlay();
    this.#chainId = config.chainId ?? mainnet.id;
    // Before the first client: the host's transports decide where the
    // initial chain is read from (a test's anvil, a proxied RPC, ...).
    this.#transports = config.transports;
    this.#chain = this.#chainFor(this.#chainId);
    if (!this.#chain) {
      throw new ErrorException(`Unknown chain id ${this.#chainId}`);
    }
    this.#client = createPublicClient({
      chain: this.#chain,
      transport: this.#transportFor(this.#chainId),
    }) as PublicClient;
    this.#ownClients.add(this.#client);
    this.#account = config.account;
    this.#sender = config.sender;
    this.#logListeners = config.onLog ? [config.onLog] : [];
    this.#onOutput = config.onOutput;
    this.#stdin = config.stdin;
    this.#lineListeners = config.onLine ? [config.onLine] : [];
    this.#actionObservers = [];
    this.#onEntry = config.onEntry;
    this.#follow = config.follow ?? true;
    this.#details = config.details ?? false;
    this.#tokenNames = this.#newTokenNames();
    this.#entries = this.#newEntries();
    this.#ipfsResolver = new IPFSResolver();

    this.#initStd();
    this.#openBatch = new OpenBatch({
      current: () => this.#batch,
      watch: (transport) => this.#watchReads(transport),
      open: async (chainId, account, to) => {
        const sender = this.#account ?? account;
        const { simulation } = this.#std.context;
        if (simulation) return simulation.openCalls(sender, to);
        const fork =
          this.#projection ?? (this.#batchFork ??= this.#newProjection());
        return fork.openCalls(chainId, sender, to);
      },
    });

    // Wire the unified interpreter. The ctx closes over `this`, so live
    // state (modules, client, ...) is read at call time — no rebuild
    // needed when modules load or chains switch.
    const liveChainId = () => this.#chainId;
    const ctx: InterpretCtx = {
      bindings: this.bindingsManager,
      // resolveCallExpression/resolveHelper read live state via closures;
      // chainId is also live so config-var default templates substitute the
      // active chain.
      get chainId() {
        return liveChainId();
      },
      get client() {
        return undefined;
      },
      onError: "throw",
      resolveHelper: makeExecutionResolveHelper({
        bindings: this.bindingsManager,
        std: () => this.#std,
        modules: () => this.#modules,
        entries: () => this.#entries,
      }),
      runsAlone: (h) =>
        runsAlone(h, {
          bindings: this.bindingsManager,
          std: () => this.#std,
          modules: () => this.#modules,
        }),
      resolveBlockExpression: makeResolveBlockExpression(this.bindingsManager, {
        enter: () => ({ chainId: this.#chainId, account: this.#account }),
        leave: (entered) => {
          const { chainId, account } = entered as {
            chainId: number;
            account: Address | undefined;
          };
          this.#account = account;
          if (this.#chainId === chainId) return undefined;
          this.switchChainId(chainId);
          return {
            type: "wallet",
            method: "wallet_switchEthereumChain",
            params: [{ chainId: `0x${chainId.toString(16)}` }],
          };
        },
        dispatch: async (action, actionCallback, simulated) => {
          // No line owns this send, so no capture observes it.
          await this.#executeWithCaptures(
            { eventCaptures: [], txCaptures: [] } as never,
            [action],
            actionCallback,
            [],
            simulated,
          );
        },
      }),
      resolveCallExpression: makeExecutionResolveCallExpression({
        bindings: this.bindingsManager,
        getClient: () => this.#getClient(),
      }),
      // resolveCommand depends on executeWithCaptures, which depends on
      // interpretNode. Wire it up after we've built the interpreters.
      // Line notification doubles as the per-node abort checkpoint.
      notifyLine: (line, command) => {
        if (this.#signal?.aborted) {
          throw new ErrorException("Execution cancelled");
        }
        this.#assertions.command(command);
        this.#notifyLine(line);
      },
    };
    const interpreters = createInterpreter(ctx);
    this.interpretValue = interpreters.interpretValue;
    this.interpretNode = interpreters.interpretNode;
    this.interpretNodes = interpreters.interpretNodes;

    this.#executeWithCaptures = this.#newCaptures();

    const runCommand = makeExecutionResolveCommand({
      bindings: this.bindingsManager,
      std: () => this.#std,
      modules: () => this.#modules,
      getClient: () => this.#getClient(),
      dispatchCount: () => this.#dispatchCount,
      onPrepared: (action) =>
        this.#projection?.add(action, this.#chainId, this.#account),
      previewWallet: (action) => {
        this.#observe(action);
      },
      executeWithCaptures: (...args) => this.#executeWithCaptures(...args),
      outcomes: () => this.#outcomes,
      entries: () => this.#entries,
      names: () => this.#names,
      placeOf: (node) => this.#sources.placeOf(node),
      realRun: () => this.#realRun,
    });
    ctx.resolveCommand = (c, interpreters, options) =>
      this.#places.line(
        () =>
          this.#inFork(options?.simulation === true, () =>
            this.#projected(c, () =>
              this.#inBatch(options?.batchContext, () =>
                runCommand!(c, interpreters, options),
              ),
            ),
          ),
        this.#sources.placeOf(c),
      );
  }

  async #inBatch<T>(
    batch: BatchContext | undefined,
    run: () => Promise<T>,
  ): Promise<T> {
    const around = this.#batch;
    this.#batch = batch;
    try {
      return await run();
    } finally {
      this.#batch = around;
      if (!around && !batch) {
        await this.#openBatch.close().catch(() => {});
        const fork = this.#batchFork;
        this.#batchFork = undefined;
        await fork?.close().catch(() => {});
      }
    }
  }

  /** Counts the lines under way that are of a fork. The client says nothing
   *  of it: a command may change it and put it back in the middle of one. */
  async #inFork<T>(simulated: boolean, run: () => Promise<T>): Promise<T> {
    if (!simulated) return run();
    this.#forkLines++;
    try {
      return await run();
    } finally {
      this.#forkLines--;
    }
  }

  /** A failure of the state is the line's, also when the line went on without
   *  the value, or captures its refusals. */
  async #projected<T>(
    c: CommandExpressionNode,
    run: () => Promise<T>,
  ): Promise<T> {
    let error: unknown;
    try {
      const result = await run();
      if (!this.#unprojected) return result;
    } catch (thrown) {
      this.#failedToProject(thrown);
      if (!this.#unprojected) throw thrown;
      error = thrown;
    }
    // An inner line said it already.
    if (error instanceof CommandError && error.cause === this.#unprojected)
      throw error;
    const failed = new CommandError(c, this.#unprojected.message);
    failed.cause = this.#unprojected;
    throw failed;
  }

  #watchReads(transport: Transport): Transport {
    return failuresTo((error) => this.#failedToProject(error), transport);
  }

  #failedToProject(error: unknown): void {
    const failure = projectionFailure(error);
    if (failure) this.#unprojected ??= this.#located(failure);
  }

  /** The sends of a fork are not those of the chain it is of. */
  #stateKey(): string {
    return `${this.#forkLines > 0 ? "fork" : "chain"}:${this.#chainId}`;
  }

  /** The failure with the two lines it is about, in its data and its text. */
  #located(failure: ProjectionError): ProjectionError {
    const { message, ...details } = failure.diagnostic;
    const after = failure.failedAction ?? this.#lastSends.get(this.#stateKey());
    const action = details.action ?? (after && this.#places.placeOf(after));
    const read = details.read ?? this.#places.here();
    const where = read
      ? `. Line ${read.line} reads the state${action ? ` after line ${action.line}` : ""}`
      : "";
    const located = new ProjectionError(
      message,
      { ...details, action, read },
      failure.failedAction,
    );
    located.message = `${message}${where}`;
    return located;
  }

  #newCaptures() {
    return makeExecuteWithCaptures({
      bindings: this.bindingsManager,
      getClient: (chainId) =>
        chainId === undefined || chainId === this.#chainId
          ? this.#getClient()
          : clientFor(this.#std, chainId),
      interpretNode: this.interpretNode,
      onActionDispatch: (action) => {
        if (this.#unprojected) throw this.#unprojected;
        this.#places.made(action);
        if (sendsTransaction(action))
          this.#lastSends.set(this.#stateKey(), action);
        this.#observe(action);
      },
      aroundSend: (action, send, simulated) =>
        this.#aroundSend(action, send, simulated),
    });
  }

  /** An action is given to its run for the first time. */
  #observe(action: Action): void {
    this.#std.context.simulation?.scope.actions.push(action);
    for (const observer of this.#actionObservers) observer(action);
  }

  #newEntries(): EntryRegistry {
    return new EntryRegistry({
      outcomes: this.#outcomes,
      emit: (entry) => this.show(entry),
      aborted: () => this.#signal?.aborted === true,
      // Time passes between two readings, so each is of a new block. One in
      // the background leaves the script's own reads where they are.
      onPoll: (background) =>
        this.#window.closeAll(
          background && !this.#scriptOver ? this.#chainId : undefined,
        ),
    });
  }

  #newTokenNames(): NameSource {
    return namesFrom(
      (id) => this.#chainFor(id),
      (id) => this.#transportFor(id),
    );
  }

  /** Below the box of what is sent, what each of its calls does. It never
   *  stops a send: without an answer in time there is less to read. */
  async #describe(action: Action): Promise<void> {
    const details = await untilCancelled(this.#signal, () =>
      actionDetails(action, clearSigningCopy, this.#tokenNames),
    ).catch((err) => {
      if (this.#signal?.aborted) throw err;
      return [];
    });
    for (const each of details) this.#entries.describe(each);
  }

  #openBox(
    title: string,
    detail: string,
    fields?: [name: string, value: string][],
  ): EntryHandle {
    return this.#entries.open({
      title,
      detail,
      fields,
      simulated: false,
      realRun: () => this.#realRun,
    });
  }

  #newAssertions(): AssertionBox {
    return new AssertionBox((title, detail) => this.#openBox(title, detail));
  }

  /** Runs one assertion in the box it shares with those around it. */
  async #aroundCheck(
    action: TransactionAction,
    send: () => Promise<unknown>,
  ): Promise<unknown> {
    const does = this.#names.stepOf(action)?.does;
    const unnamed = `A check on ${action.to}`;
    const label = does ? await readAction(does, unnamed) : unnamed;
    return this.#checkAssertion(label, send, action);
  }

  async #checkAssertion<T>(
    label: string,
    check: () => Promise<T>,
    action?: TransactionAction,
  ): Promise<T> {
    try {
      const result = await this.#assertions.check(label, () =>
        untilCancelled(this.#signal, check),
      );
      if (action)
        this.#outcomes.settle(action, { kind: "confirmed", receipt: result });
      return result;
    } catch (err) {
      if (this.#signal?.aborted) {
        this.#assertions.cancelled();
        throw err;
      }
      const outcome = classifyError(err);
      const reason = outcome.kind === "confirmed" ? "Failed" : outcome.reason;
      // It may be the text of a contract the assertion reads.
      // Its line already says the condition: here, why it must hold.
      const said = err instanceof Error ? err.message : "";
      const before = `${label}, because `;
      const at = said.indexOf(before);
      const why = outsideText(
        at < 0
          ? reason.replace(/^Assertion failed: /, "")
          : said.slice(at + before.length),
      );
      this.#assertions.failed(why.charAt(0).toUpperCase() + why.slice(1));
      if (action) this.#outcomes.settle(action, outcome);
      throw err;
    }
  }

  /** Sends one action: opens its transaction box, reports the hash and
   *  settles the action's outcome for boxes that follow it. */
  async #aroundSend(
    action: Action,
    send: (report?: ActionReport) => Promise<unknown>,
    simulated: boolean,
  ): Promise<unknown> {
    if (!simulated && isTransactionAction(action) && action.readOnly)
      return this.#aroundCheck(action, () => send());
    if (
      !simulated &&
      (sendsTransaction(action) ||
        isWalletAction(action) ||
        (isRpcAction(action) && action.method === "eth_sendRawTransaction"))
    )
      this.#dispatchCount++;
    // Simulated sends (inside `sim:fork`) open no box: no wallet is
    // involved, and simulation output (CLI, MCP) stays unchanged. Their
    // outcomes still settle, so simulated followers work.
    const { box, say, named, asked } = simulated
      ? { say: (status: string) => status }
      : await this.#openSendBox(action);
    const held = {
      waiting: this.#waitingFor(action),
      paused: "Paused",
      declined: "Declined in wallet",
    };
    if (box) this.#outcomes.attachBox(action, box.id);
    if (!simulated && this.#details) await this.#describe(action);
    const chainId = "chainId" in action ? action.chainId : undefined;
    const tell = (status: string, update: EntryUpdate = {}) => {
      const detail = say(status);
      if (typeof detail === "string") box?.update({ ...update, detail });
      else {
        box?.update(update);
        void detail.then((read) => box?.update({ detail: read }));
      }
    };
    let reported: `0x${string}` | undefined;
    let invalidReport = false;
    let sentIn: bigint | undefined;
    const report: ActionReport = {
      sent: (hash) => {
        // A worker can report from a separate message handler. Fail in
        // the run itself, without throwing out of the message listener.
        if (!isTxHash(hash)) {
          invalidReport = true;
          return;
        }
        reported = hash;
        const url = this.#txUrl(hash, chainId);
        tell(
          this.#sentDetail(hash, chainId),
          named
            ? named.sent(url)
            : // A request is one of several its command may make: its detail
              // links this one, and the box only the one that failed.
              { links: url && !asked ? { Transaction: url } : undefined },
        );
      },
      // Where the action stands while the host holds it. The box stays
      // live: the step is not over until it is sent or the run ends.
      status: (state) => tell(held[state]),
    };
    const failed = (reason: string) => {
      const url = reported && this.#txUrl(reported, chainId);
      if (asked && url) box?.update({ links: { Transaction: url } });
      return asked?.failed?.(reason) ?? reason;
    };
    try {
      const result = await untilCancelled(this.#signal, () => send(report));
      if (invalidReport)
        throw new ErrorException(
          "The host reported an invalid transaction hash",
        );
      const sends = sendsTransaction(action);
      // Only sends are judged by their result: a wallet, RPC or terminal
      // action that returned has done its job.
      const { outcome, detail } = sends
        ? await this.#settleSend(
            result,
            reported,
            chainId,
            simulated,
            report.sent,
          )
        : {
            outcome: { kind: "confirmed", receipt: result } as const,
            detail: "Confirmed",
          };
      if (sends && outcome.kind === "confirmed")
        checkReceiptOutcome(action, outcome.receipt);
      else if (
        sends &&
        result &&
        typeof result === "object" &&
        !("status" in result && result.status === "queued") &&
        ("contractAddress" in result || "logs" in result)
      )
        // A partial receipt can already contradict the expected outcome.
        checkReceiptOutcome(action, result);
      if (named) {
        const sure = outcome.kind === "confirmed";
        const over = named.end(sure);
        // A box of the command's own is left to it from here.
        if (named.last && !named.command.shared.owned) {
          box?.update(over);
          box?.done(named.over(detail, sure));
        } else tell(detail, over);
      } else if (!asked) box?.done(await say(detail));
      this.#outcomes.settle(action, outcome);
      if (outcome.kind === "confirmed") {
        sentIn = blockOf(outcome.receipt);
        return outcome.receipt;
      }
      return result;
    } catch (err) {
      if (err instanceof RevertError) sentIn = blockOf(err);
      // Cancelled mid-send. Before the host reported a hash nothing went
      // out: the outcome stays open and the run's unwinding settles it as
      // not sent. After it, the transaction may still confirm: say so,
      // and settle it as unknown rather than failed or not sent. Boxes
      // following it see the cancel and stop following.
      if (this.#signal?.aborted) {
        if (reported) {
          box?.stop(await say("Sent; stopped waiting for the receipt"));
          this.#outcomes.settle(action, {
            kind: "unknown",
            reason: "Sent; outcome unknown",
          });
        } else box?.stop(named?.stopped() ?? "Cancelled");
        throw err;
      }
      const outcome = classifyError(err);
      // The full revert message stays in the outcome and the error.
      if (outcome.kind === "reverted")
        box?.fail(named?.reverted() ?? failed("Reverted"));
      else {
        const reason = outcome.kind === "confirmed" ? "Failed" : outcome.reason;
        box?.fail(named?.failed(reason) ?? failed(reason));
      }
      this.#outcomes.settle(action, outcome);
      throw err;
    } finally {
      // Also after a failure: the transaction may have been mined, or be
      // about to.
      if (!simulated) {
        if (waitOf(action) !== undefined) this.#window.closeAll();
        else if (isRpcAction(action)) this.#window.closeAll();
        else if (sendsTransaction(action))
          this.#window.close(chainId ?? this.#chainId, sentIn);
      }
    }
  }

  /** The box a send shows in: the one its command's actions share when the
   *  command named them, else one of its own; none when nothing is sent.
   *  `say` puts a status in the words of that box. */
  async #openSendBox(action: Action): Promise<{
    box?: EntryHandle;
    say: (status: string) => string | Promise<string>;
    named?: NamedSend;
    /** Asked for in its command's box: the command goes on with the answer
     *  and ends the box. */
    asked?: Asked;
  }> {
    const waiting = this.#waitingFor(action);
    const plain = (status: string) => status;

    const named = this.#names.send(action);
    if (named) {
      const { command } = named;
      await command.ready();
      const say = (status: string) => named.say(status);
      const detail = say(waiting);
      const opened = command.shared.entry();
      const box = opened ?? command.shared.open(command.title, detail);
      box.update({ ...named.begin(), detail });
      // The command's own entry may have waited for its turn.
      box.reveal();
      return { box, say, named };
    }
    const asking = this.#names.requested(action);
    if (asking) {
      const { entry: box, words } = asking;
      const say = words.say ?? plain;
      box.update({ detail: await say(waiting) });
      return { box, say, asked: words };
    }
    const title = this.#sendTitle(action);
    if (!title) return { say: plain };
    const held = isBatchedAction(action)
      ? await this.#names.inBatch(action.actions)
      : isSmartBatchAction(action)
        ? await this.#names.inSmartBatch(plannedActions(action.plan))
        : undefined;
    const say = held?.together
      ? (status: string) =>
          `${held.together}: ${status.charAt(0).toLowerCase()}${status.slice(1)}`
      : held?.holds
        ? (status: string) => `${status}\n\n${held.holds}`
        : plain;
    return {
      box: this.#openBox(held?.title ?? title, say(waiting), held?.fields),
      say,
    };
  }

  /** How a send the host returned from ended. Only a mined receipt
   *  (`status: "success"`) confirms it; a host that queued the send
   *  (`status: "queued"`, e.g. a Safe App) or returned no receipt leaves it
   *  unconfirmed, unless the hash it reported has a receipt that says
   *  otherwise. */
  async #settleSend(
    result: unknown,
    reported: `0x${string}` | undefined,
    chainId: number | undefined,
    simulated: boolean,
    onHash: ActionReport["sent"],
  ): Promise<{ outcome: ActionOutcome; detail: string }> {
    const r = (result && typeof result === "object" ? result : {}) as {
      status?: unknown;
      transactionHash?: unknown;
      logs?: unknown;
      reason?: unknown;
    };
    const hashes = receiptHashes(r);
    const returned = isTxHash(result)
      ? result
      : (hashes?.at(-1) ?? r.transactionHash);
    if (
      reported &&
      returned !== undefined &&
      r.status !== "queued" &&
      (typeof returned !== "string" ||
        returned.toLowerCase() !== reported.toLowerCase())
    )
      throw new ErrorException(
        `The host returned a different transaction hash than it reported for ${reported}`,
      );
    const mined = (status: unknown, receipt: unknown) => {
      const blockNumber = blockOf(receipt);
      if (status === "reverted") {
        const hash =
          (receipt as { transactionHash?: unknown })?.transactionHash ??
          reported;
        throw new RevertError(
          isTxHash(hash)
            ? `Transaction reverted on-chain: ${hash}`
            : "Transaction reverted",
          undefined,
          blockNumber,
        );
      }
      if (status === "success")
        return {
          outcome: { kind: "confirmed", receipt } as const,
          detail:
            blockNumber !== undefined
              ? `Confirmed in block ${blockNumber}`
              : "Confirmed",
        };
    };
    // A host can report the hash separately from its receipt.
    const status = receiptStatus(r.status);
    if (status === undefined && r.status !== undefined && r.status !== "queued")
      throw new ErrorException(
        "The host returned an unsupported transaction status. Check the wallet before retrying.",
      );
    // A wallet batch can have several receipts. Attaching the last hash
    // to the combined logs would attribute every event to that transaction.
    const addHash = reported && r.transactionHash === undefined && !hashes;
    if (Array.isArray(r.logs)) {
      const source = addHash ? { ...r, transactionHash: reported } : r;
      for (const log of r.logs) checkLogOrigin(source, log);
    }
    const known = mined(
      status,
      addHash || status !== r.status
        ? { ...r, status, ...(addHash && { transactionHash: reported }) }
        : result,
    );
    if (known) return known;
    if (r.status === "queued") {
      const reason =
        typeof r.reason === "string"
          ? outsideText(r.reason, 500)
          : "Queued; not executed yet";
      return { outcome: { kind: "unknown", reason }, detail: reason };
    }
    // A single receipt cannot establish the outcome of a whole batch.
    const hash =
      hashes && hashes.length > 1 ? undefined : (reported ?? returned);
    if (isTxHash(hash) && !simulated) {
      if (!reported) onHash(hash);
      try {
        const client = await this.#clientFor(chainId);
        const receipt = await untilCancelled(this.#signal, () =>
          waitForSubmittedTransaction(client, hash, onHash),
        );
        const fetched = mined(receipt.status, receipt);
        if (fetched) return fetched;
      } catch (err) {
        if (this.#signal?.aborted || err instanceof ErrorException) throw err;
      }
    }
    return {
      outcome: {
        kind: "unknown",
        reason: "Sent through the host; outcome unknown",
      },
      detail: "Sent; outcome unknown",
    };
  }

  /** A public client for what goes on after a send, on `chainId` (the current
   *  one when omitted): it reads the latest block, not the window's. */
  async #clientFor(chainId = this.#chainId): Promise<PublicClient> {
    if (this.#simulated) return this.#getClient();
    // There is nothing newer than the state its own actions leave.
    if (this.#projection?.covers(chainId))
      return createPublicClient({
        chain: this.#chainFor(chainId),
        transport: this.#transportFor(chainId),
      }) as PublicClient;
    const transport = this.#liveTransport(chainId);
    const chain = resolveChain(chainId, transport);
    return createPublicClient({
      chain,
      transport: transport ?? http(),
    }) as PublicClient;
  }

  /** The box detail of a sent hash: the full hash, linked on the explorer
   *  when the chain has one, so hosts that only print (the CLI) still say which transaction was sent. */
  #sentDetail(hash: `0x${string}`, chainId?: number): string {
    const link = this.#txUrl(hash, chainId);
    return link ? `Sent [${hash}](${link})` : `Sent ${hash}`;
  }

  /** The transaction box title of a send, or undefined when the action
   *  sends no transaction (reads, wallet/RPC/terminal actions). */
  #sendTitle(action: Action): string | undefined {
    if (isTransactionAction(action)) {
      if (action.readOnly) return undefined;
      return action.to ? `Transaction to ${action.to}` : "Contract deployment";
    }
    if (isBatchedAction(action))
      return `Batch of ${action.actions.length} calls on ${chainLabel(action.chainId)}`;
    if (isSmartBatchAction(action))
      return `Smart batch on ${chainLabel(action.chainId)}`;
    return undefined;
  }

  /** The first detail of a transaction box: the wallet, or the other
   *  signer a send from someone else waits for. */
  #waitingFor(action: Action): string {
    return this.#awaited(action);
  }

  #awaited(action: Action): string {
    // Already signed: it goes to the chain's node, not to a wallet.
    if (!isTransactionAction(action) && action.type === "rpc")
      return "Sending…";
    const from = isTransactionAction(action) ? action.from : undefined;
    return from &&
      this.#account &&
      from.toLowerCase() !== this.#account.toLowerCase()
      ? `Waiting for ${from}`
      : "Waiting for wallet…";
  }

  /** The explorer link of a sent hash, on the action's own chain (a
   *  routed or bridged action may not be on the current one). */
  #txUrl(hash: `0x${string}`, chainId?: number): string | undefined {
    const chain =
      chainId !== undefined && chainId !== this.#chainId
        ? this.#chainFor(chainId)
        : this.#chain;
    const explorer = chain?.blockExplorers?.default.url;
    return explorer ? `${explorer.replace(/\/$/, "")}/tx/${hash}` : undefined;
  }

  #buildStdBinding(): Binding {
    return {
      type: BindingsSpace.MODULE,
      identifier: "std",
      value: this.#std.toModuleData(),
    };
  }

  #createModuleContext(): ModuleContext {
    const self = this;
    return {
      stdin: this.#stdin,
      dryRun: !this.#realRun,
      get simulated() {
        return self.#simulation || self.#forkLines > 0;
      },
      signal: this.#signal,
      bindingsManager: this.bindingsManager,
      nonces: this.#nonces,
      offchain: this.#offchain,
      ipfsResolver: this.#ipfsResolver,
      get prepared() {
        return self.#forkLines > 0 ? undefined : self.#projection;
      },
      modules: this.#modules,
      getClient: () => this.getClient(),
      getLiveClient: () => this.#clientFor(),
      getChainId: () => this.getChainId(),
      getChain: () => this.getChain(),
      switchChainId: (chainId) => this.switchChainId(chainId),
      getConnectedAccount: (retreiveInjected) =>
        this.getConnectedAccount(retreiveInjected),
      getTransport: (chainId) => this.#transportFor(chainId),
      setClient: (client) => this.setClient(client),
      watchReads: (transport) => this.#watchReads(transport),
      setConnectedAccount: (account) => this.setConnectedAccount(account),
      getSender: () => this.getSender(),
      setSender: (sender) => this.setSender(sender),
      output: (message) => this.output(message),
      getStd: () => this.#std,
      loadModule: async (name) => {
        if (this.registry.isExperimental(name) && !isExperimentalEnabled()) {
          throw new ExperimentalDisabledError(
            experimentalDisabledMessage("module", name),
          );
        }
        const loader = this.registry.get(name);
        if (!loader) throw new ErrorException(`Module ${name} not found`);
        return loader();
      },
      getAvailableModuleNames: () => this.registry.names(),
      parseEvml: (script) => {
        const parsed = parseScript(script);
        this.#sources.add(script, parsed.ast);
        return parsed;
      },
      readDefinition: (module, source) =>
        readDefinition(module, source, (ast) => this.#sources.add(source, ast)),
      checkRules: (body) => this.#checkRules(body as CommandExpressionNode[]),
      getSource: () => this.#source,
      textOf: (node) => this.#sources.textOf(node),
      checkAssertion: (label, check) => this.#checkAssertion(label, check),
      commentAbove: (node) => this.#sources.commentAbove(node),
      simulationBoxes: () => this.#entries.simulationBoxes(),
      get suggest() {
        return self.#suggest;
      },
    };
  }

  #moduleLoader(name: string) {
    return this.registry.isExperimental(name) && !isExperimentalEnabled()
      ? undefined
      : this.registry.get(name);
  }

  /** Rejects a script, or a module file, that breaks a rule of the language
   *  its text already shows, before any line of it runs. A module that cannot
   *  be loaded is left to its own `load`. */
  async #checkRules(body: CommandExpressionNode[]): Promise<void> {
    const loaded = await Promise.all(
      [...scriptNeeds(body).modules].map(async (name) => {
        try {
          const loading = this.#moduleLoader(name)?.();
          if (!loading) return [];
          const { default: Constructor } = await loading;
          const module = new Constructor(this.#std.context);
          return [[name, module.toModuleData()] as const];
        } catch {
          return [];
        }
      }),
    );
    const broken = await firstBrokenRule(body, [
      ["std", this.#std.toModuleData()],
      ...loaded.flat(),
    ]);
    if (broken)
      throw new ErrorException(`Line ${broken.line}: ${broken.message}`);
  }

  #initStd(): void {
    this.#std = new Std(this.#createModuleContext());
  }

  // ---------------------------------------------------------------------------
  // Public API: interpret
  // ---------------------------------------------------------------------------

  #running = false;
  #initial?: {
    bindings: () => void;
    account?: Address;
    sender?: Address;
    chain: () => void;
  };

  #rememberChain() {
    const id = this.#chainId;
    const chain = this.#chain;
    const client = this.#client;
    const simulated = this.#simulated;
    return () => {
      this.#chainId = id;
      this.#chain = chain;
      this.#client = client;
      this.#simulated = simulated;
    };
  }

  /** The previous run remains inspectable until the next one starts. */
  async interpret(
    script: string,
    actionCallback?: ActionCallback,
    options: { signal?: AbortSignal; simulation?: boolean } = {},
  ): Promise<Action[]> {
    if (this.#running)
      throw new ErrorException("This interpreter is already running a script");
    this.#running = true;
    try {
      return await this.#run(script, actionCallback, options);
    } finally {
      this.#running = false;
    }
  }

  /** Runs the script in a simulation of its own: nothing it does leaves it.
   *  A script that fails gives what it did until then, and the error. */
  async simulate(
    script: string,
    options: { signal?: AbortSignal } & RootSimulationOptions = {},
  ): Promise<{ scope: SimulationScope; error?: unknown }> {
    if (this.#running)
      throw new ErrorException("This interpreter is already running a script");
    this.#running = true;
    const { signal, ...root } = options;
    let scope: SimulationScope | undefined;
    try {
      await this.#run(script, undefined, {
        signal,
        simulation: true,
        root,
        ended: (ended) => {
          scope = ended;
        },
      });
      return { scope: scope ?? emptyScope() };
    } catch (error) {
      // `exit` ends a script well.
      if (error instanceof ExitSignal && scope) return { scope };
      const message = error instanceof Error ? error.message : String(error);
      return {
        scope: { ...(scope ?? emptyScope()), success: false, error: message },
        error,
      };
    } finally {
      this.#running = false;
    }
  }

  async #run(
    script: string,
    actionCallback?: ActionCallback,
    options: {
      signal?: AbortSignal;
      simulation?: boolean;
      root?: RootSimulationOptions;
      ended?: (scope: SimulationScope) => void;
    } = {},
  ): Promise<Action[]> {
    this.#signal = options.signal;
    this.#scriptOver = false;
    this.#window.reset();
    this.#source = script;
    // Keep host bindings and the starting chain and account, never the
    // variables, loaded modules or switches of the previous script.
    if (this.#initial) {
      this.#initial.bindings();
      this.#initial.chain();
      this.#account = this.#initial.account;
      this.#sender = this.#initial.sender;
      this.#executeWithCaptures = this.#newCaptures();
      this.#lines = this.#newLines();
    } else {
      this.#initial = {
        bindings: this.bindingsManager.checkpointLocal(),
        chain: this.#rememberChain(),
        account: this.#account,
        sender: this.#sender,
      };
    }
    this.#modules = [];
    this.#nonces = {};
    this.#offchain = createOffchainOverlay();
    this.#places = new Places();
    this.#unprojected = undefined;
    this.#lastSends.clear();
    this.#outcomes = new OutcomeRegistry();
    this.#names = new NameRegistry();
    this.#entries = this.#newEntries();
    this.#assertions = this.#newAssertions();
    this.#tokenNames = this.#newTokenNames();
    this.#sources = new SourceRegistry();
    this.#realRun = actionCallback !== undefined;
    this.#simulation = options.simulation === true;
    this.#projection =
      this.#realRun || this.#simulation ? undefined : this.#newProjection();
    this.#initStd();
    this.bindingsManager.setBindings(this.#buildStdBinding());
    try {
      const { ast, errors } = parseScript(script);

      if (errors.length) {
        throw new ErrorException(`Parse errors:\n${errors.join("\n")}`);
      }

      this.#sources.add(script, ast);
      // Fetch every module, command and helper the script names now, all at
      // once, rather than each when the run reaches it.
      prefetchScript(scriptNeeds(ast.body), {
        std: this.#std,
        moduleLoader: (name) => this.#moduleLoader(name),
      });

      await this.#checkRules(ast.body);
      const root =
        options.root &&
        (await openRootSimulation({
          context: this.#std.context,
          load: this.#moduleLoader("sim"),
          entries: this.#entries,
          body: ast.body,
          options: options.root,
        }));
      let results: any[];
      try {
        results = await this.interpretNodes(ast.body, true, {
          actionCallback: root
            ? (action) => root.execute(action)
            : actionCallback,
          simulation: options.simulation,
        });
      } catch (error) {
        if (root) options.ended?.(await root.close({ error }));
        throw error;
      }
      if (root) options.ended?.(await root.close());
      const actions = results
        .flat()
        .filter((result) => typeof result !== "undefined");
      await this.#finishRun();
      return actions;
    } catch (err) {
      // `exit` is the clean stop: the run ends like a finished script
      // (holding boxes are still waited for), then the signal propagates.
      if (err instanceof ExitSignal) {
        await this.#finishRun();
        throw err;
      }
      this.#outcomes.settleUnsent("Not sent");
      // What failed is not an assertion: its box would have ended.
      this.#assertions.close();
      if (this.#signal?.aborted) {
        this.#entries.endLive("stopped", () => STOPPED_FOLLOWING);
        // Whatever the cancel interrupted (a send, a wait, a command that
        // wrapped the error with its location), the run reports one plain
        // "Execution cancelled": hosts match that message to show a cancel.
        throw new ErrorException("Execution cancelled");
      }
      this.#entries.stopOnFailure(
        err instanceof Error ? err.message : String(err),
      );
      // A `loop break` / `loop continue` / `def return` that reached the
      // top level was used outside its construct — surface it as a plain
      // error (its default message says where it belongs).
      if (err instanceof ControlFlowSignal) {
        throw new ErrorException(err.message);
      }
      throw err;
    } finally {
      const projection = this.#projection;
      // What a host reads of a run that is over is the chain.
      this.#projection = undefined;
      await projection?.close().catch(() => {});
      // A cancel leaves calls behind that are still busy.
      this.#entries.close();
      this.#notifyLine(null);
    }
  }

  /** Every statement ran (or `exit` stopped the script): settle what was
   *  never sent, wait for holding boxes, then end the rest. */
  async #finishRun(): Promise<void> {
    this.#scriptOver = true;
    this.#assertions.close();
    // Actions the host never dispatched (a dry run, or returned actions
    // the host did not send) end their followers as not-sent.
    this.#outcomes.settleUnsent(
      this.#realRun ? "Not sent" : "Not sent (dry run)",
    );
    // Let watches see outcomes that just settled before live boxes end.
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The script is done; boxes may still be live.
    this.#notifyLine(null);
    if (this.#realRun && this.#follow) {
      try {
        await this.#entries.waitForHolding(this.#signal);
      } catch (err) {
        // Cancelled after every statement ran: the run succeeded and only
        // stops following (its live boxes already ended cancelled).
        if (!this.#signal?.aborted) throw err;
      }
    }
    this.#entries.endLive("done", (entry) =>
      entry.simulated ? "Simulation ended" : STOPPED_FOLLOWING,
    );
  }

  /** How `actions` ended in the last run (resolves once they settle). */
  outcomeOf(actions: Action[]): Promise<ActionOutcome> {
    return this.#outcomes.outcomeOf(actions);
  }

  // ---------------------------------------------------------------------------
  // Client / account management
  // ---------------------------------------------------------------------------

  async getChainId(): Promise<number> {
    return this.#chainId;
  }

  setClient(given: PublicClient): void {
    const client = this.#openBatch.behind(given);
    this.#client = client;
    // A fork has no window: only the script changes its state. One made here
    // is being put back.
    this.#simulated = !this.#ownClients.has(client);
    // Track the client's chain so subsequent helpers / commands see the
    // right chain id. Used by `sim:fork` to swap the active client to a
    // forked chain mid-execution.
    const chain = (client as any)?.chain as Chain | undefined;
    if (chain) {
      this.#chain = chain;
      this.#chainId = chain.id;
    }
    if (!this.#running && this.#initial)
      this.#initial.chain = this.#rememberChain();
  }

  async getClient(): Promise<PublicClient> {
    return this.#openBatch.client(await this.#getClient());
  }

  setConnectedAccount(account: Address | undefined) {
    this.#account = account;
    if (!this.#running && this.#initial) this.#initial.account = account;
  }

  setSender(sender: Address | undefined) {
    // The connected account as sender is no sender block at all. Storing
    // it would pin `@sender` to today's account: `withSender` restores
    // "the previous sender", which outside any block is that account, and
    // a later `switch --as` could no longer move it.
    this.#sender =
      sender && sender.toLowerCase() === this.#account?.toLowerCase()
        ? undefined
        : sender;
    if (!this.#running && this.#initial) this.#initial.sender = this.#sender;
  }

  /** The account the current calls are sent from: the one a block command
   *  set, else the connected account. */
  async getSender(): Promise<Address> {
    return this.#sender ?? this.getConnectedAccount(true);
  }

  async getConnectedAccount(_retreiveInjected = false): Promise<Address> {
    if (!this.#account) {
      throw Error(
        "No connected account found. Connect a wallet, or name the account with `switch --as <address>`.",
      );
    }
    return this.#account;
  }

  async getChain(): Promise<Chain | undefined> {
    return this.#chain;
  }

  /** Only a configured transport can make an unknown chain reachable. */
  #chainFor(chainId: number): Chain | undefined {
    return resolveChain(chainId, this.#liveTransport(chainId));
  }

  /** The window also covers viem's default RPC for a known chain. */
  #transportFor(chainId: number): Transport {
    const live = this.#window.transport(
      chainId,
      this.#liveTransport(chainId) ?? http(),
    );
    return this.#watchReads(((options) => {
      const built = live(options);
      // The client may be older than the run.
      return {
        ...built,
        request: (args: never) =>
          (this.#projection
            ? this.#projection.transport(chainId, () => built)(options)
            : built
          ).request(args),
      };
    }) as Transport);
  }

  #newProjection(): Projection {
    const base = (chainId: number) =>
      this.#window.at(chainId, ((options) =>
        (this.#liveTransport(chainId) ?? http())({
          ...options,
          chain: this.#chainFor(chainId),
        })) as Transport);
    return new Projection({ base, open: () => this.#projectionFork(base) });
  }

  /** A fork of its own, which the script's modules, entries and client know
   *  nothing of: what it runs is not part of the run. */
  async #projectionFork(
    base: (chainId: number) => Promise<number>,
  ): Promise<ProjectionFork> {
    const load = this.#moduleLoader("sim");
    if (!load)
      throw new ErrorException("the host has not registered the sim module");
    const inner = new Interpreter(this.registry, {
      account: this.#account,
      chainId: this.#chainId,
      transports: this.#transports,
      follow: false,
    });
    inner.#signal = this.#signal;
    inner.#simulation = true;
    inner.#initStd();
    const { context } = inner.#std;
    // What prepares a transaction of a cross-chain protocol.
    for (const module of this.#modules)
      if ((module.constructor as IModuleConstructor).relays)
        inner.#modules.push(
          new (module.constructor as new (context: ModuleContext) => Module)(
            context,
          ),
        );
    const root = await openRootSimulation({
      context,
      load,
      entries: inner.#entries,
      body: [],
      options: {
        using: "revm",
        established: true,
        base,
      },
    });
    const goTo = async (chainId: number) => {
      if (inner.#chainId !== chainId)
        await root.execute({
          type: "wallet",
          method: "wallet_switchEthereumChain",
          params: [{ chainId: `0x${chainId.toString(16)}` }],
        });
    };
    return {
      execute: async ({ action, chainId, account }) => {
        inner.#account = account;
        await goTo(chainId);
        return root.execute(action);
      },
      openCalls: async (chainId, sender, to) => {
        await goTo(chainId);
        return context.simulation!.openCalls(sender, to);
      },
      read: async (chainId, args) => {
        const client = await inner.getClient();
        try {
          return await context.simulation!.visitFork(chainId, async () =>
            (await inner.getClient()).request(args as never),
          );
        } finally {
          inner.setClient(client);
        }
      },
      close: () => root.close(),
    };
  }

  /** The host's transport or a module's declared RPC, without the window. */
  #liveTransport(chainId: number): Transport | undefined {
    return this.#transports?.[chainId] ?? defaultTransport(chainId);
  }

  switchChainId(chainId: number): PublicClient {
    const chain = this.#chainFor(chainId);
    if (!chain) throw Error("No client available");
    const client = createPublicClient({
      chain,
      transport: this.#transportFor(chainId),
    }) as PublicClient;
    this.#ownClients.add(client);
    this.#chainId = chainId;
    this.#simulated = false;
    this.#chain = chain;
    this.#client = client;
    if (!this.#running && this.#initial)
      this.#initial.chain = this.#rememberChain();
    return client;
  }

  // ---------------------------------------------------------------------------
  // Bindings / modules
  // ---------------------------------------------------------------------------

  getBinding(
    name: string,
    memSpace: BindingsSpace.USER,
  ): ReturnType<typeof hostValue> | null | undefined;
  getBinding<BSpace extends BindingsSpace>(
    name: string,
    memSpace: BSpace,
  ): RelativeBinding<BSpace>["value"] | undefined;
  getBinding<BSpace extends BindingsSpace>(name: string, memSpace: BSpace) {
    const binding = this.bindingsManager.getBinding(name, memSpace);
    return binding?.type === BindingsSpace.USER && binding.value != null
      ? hostValue(binding.value)
      : binding?.value;
  }

  getModule(name: string): Module | undefined {
    if (name === this.#std.name) {
      return this.#std;
    }

    return this.#modules.find((m) => m.name === name);
  }

  getAllModules(): Module[] {
    return [this.#std, ...this.#modules];
  }

  // ---------------------------------------------------------------------------
  // Logging
  // ---------------------------------------------------------------------------

  registerLogListener(listener: LogListener): Interpreter {
    this.#logListeners.push(listener);
    return this;
  }

  registerLineListener(listener: (line: number | null) => void): Interpreter {
    this.#lineListeners.push(listener);
    return this;
  }

  /** Ask simulations run by this interpreter for suggested assertions. */
  suggestAssertions(
    options: NonNullable<ModuleContext["suggest"]>,
  ): Interpreter {
    this.#suggest = options;
    return this;
  }

  /** Observes every action the first time it is dispatched for execution,
   *  including actions consumed inside `sim:fork` blocks (which never
   *  surface in `interpret()`'s return value). In simulations, also reports
   *  the wallet requests represented by simulated operations. */
  registerActionObserver(observer: (action: Action) => void): Interpreter {
    this.#actionObservers.push(observer);
    return this;
  }

  #notifyLine(line: number | null): void {
    this.#lineListeners.forEach((l) => l(line));
  }

  output(message: string): void {
    if (this.#onOutput) this.#onOutput(message);
    else this.#entries.line(message);
  }

  /** Where a host that sends the actions of this run says what it does. */
  get report(): Pick<Report, "note" | "warn"> {
    return createReport({
      entries: this.#entries,
      module: this.#std,
      busy: () => {},
    });
  }

  /** Gives an entry to the host, and its lines to the log listeners: one
   *  of this run, or of a run interpreted elsewhere (a worker). */
  show(entry: Entry): void {
    this.#onEntry?.(entry);
    this.#lines.entry(entry);
  }

  // ---------------------------------------------------------------------------
  // Interpreters
  // ---------------------------------------------------------------------------
  //
  // All node-level interpretation lives in `./index`. Both fields are
  // assigned in the constructor — declare them here so the rest of the
  // class can reference them.

  interpretValue!: ReturnType<typeof createInterpreter>["interpretValue"];
  interpretNode!: NodeInterpreter;
  interpretNodes!: NodesInterpreter;

  #getClient = async (): Promise<PublicClient> => {
    if (this.#client) {
      return this.#client;
    }
    throw Error("No client available");
  };
}
