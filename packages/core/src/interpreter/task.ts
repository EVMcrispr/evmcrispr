import type {
  Action,
  ActionOutcome,
  CommandReport,
  EntryHandle,
  NodesInterpreters,
  Phrase,
  Reading,
  Report,
  RpcAction,
  Stage,
  Step,
  Task,
  TaskEnd,
  TaskReference,
  TransactionAction,
} from "@evmcrispr/sdk";
import {
  asWritten,
  ControlFlowSignal,
  complete,
  descriptionOf,
  ErrorException,
  endLive,
  failureText,
  isBatchedAction,
  isRpcAction,
  isSmartBatchAction,
  isTransactionAction,
  openTask,
  outsideText,
  phrase,
} from "@evmcrispr/sdk";
import type {
  AskOptions,
  EntryOptions,
  EntryUpdate,
  PlannedStep,
  ProgressAmount,
  ReadStages,
  ReturnedTask,
  SourcePlace,
  StepOptions,
  TaskOptions,
  WorkOptions,
} from "@evmcrispr/sdk/host";
import {
  type ReadStage,
  readPhrase,
  readStages,
  returned,
  sendInline,
  stageEnd,
} from "@evmcrispr/sdk/host";
import type { StepValue } from "@evmcrispr/sdk/onchain";
import { computed } from "@evmcrispr/sdk/onchain/compiler";
import { untilCancelled } from "./cancellation";
import type { CommandBox } from "./definition-box";
import {
  isShown,
  lowerFirst,
  type NameRegistry,
  type Shared,
  upperFirst,
  waitOf,
} from "./names";
import { Preparation } from "./prepare";
import { createReport, type ReportInput } from "./report";

/** What the tasks of one command need of the run. */
export interface TaskInput extends ReportInput {
  names: NameRegistry;
  interpreters: NodesInterpreters;
  realRun(): boolean;
  /** Where the script says its command: undefined in a module's file. */
  of?: SourcePlace;
  /** The box of the definition its command is written in, which shows its
   *  transactions unless it has something else to say. */
  box?: CommandBox;
  /** Numbers the calls of its tasks, in the order they begin. */
  turn(): number;
  /** `inner` ends as `outcome`, shown under the entry `id`. */
  carry(inner: Action[], outcome: Promise<ActionOutcome>, id?: string): void;
}

type Text = Phrase | string;

// What a command gives, once its texts were checked to be literals there.
type AnyStep = Omit<PlannedStep, "title"> & { title: Text };
type AnySend = { noun?: string; leaves?: string };
type AnyStage<R> = Omit<Stage<R>, "detail"> & { detail: Text };
type AnyReading<R = unknown> = Omit<Reading<R>, "read"> & {
  read(...given: Parameters<Reading["read"]>): () => Promise<AnyStage<R>>;
};

const messageOf = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

/** A step is filled this many times at most: each goes to the host whole. */
const FILLS = 20;

/** Whether asking for `action` ends with a receipt. */
const isSent = (action: Action): action is TransactionAction | RpcAction =>
  isRpcAction(action)
    ? action.method === "eth_sendRawTransaction"
    : isTransactionAction(action) && !action.readOnly;

interface Sent {
  does: Text;
  actions: Action[];
  options: AnySend;
}

/** Steps a call has: those from `at`. */
interface Place {
  at: number;
  count: number;
}

class RunTask implements ReturnedTask {
  readonly #input: TaskInput;
  readonly #title: Text;
  readonly #options: TaskOptions;

  #entry?: EntryHandle;
  /** A step started: from here on there is something to show. */
  #started = false;
  /** Its title, once read. */
  #named?: Promise<string>;
  #name = "";
  /** Texts still being read. */
  #reading: Promise<void>[] = [];

  #steps: Step[] = [];
  /** The first step no call has taken. */
  #next = 0;
  /** The steps of its transactions. */
  #sendAt: number[] = [];
  #sends: Sent[] = [];
  #wait?: {
    at: number;
    reading: AnyReading;
    of?: TaskReference;
    holds?: boolean;
  };
  /** Why it is not known whether its transactions were confirmed. */
  #unknown?: string;
  /** In a simulation: what it waits for was started, and its box goes on
   *  until `release`. */
  #placed = Promise.withResolvers<void>();
  #release = Promise.withResolvers<void>();
  #carried?: { inner: Action[]; notExecuted?: string };

  /** One of its actions is a `wait`. */
  #timed = false;

  /** Calls going on now. */
  #busy = 0;
  /** What a failure says, in the words of the call that failed. */
  #explain?: StepOptions["failed"];
  /** Optional work that failed, and why the first one did. */
  #undone?: { many: number; what: string; why: string };

  #preparation?: Preparation;
  #returned = false;
  #detail = "";
  /** The last note, while it is what the entry says. */
  #noted?: string;
  #said?: string;
  /** `done` was called: nothing else is to come. */
  #closed = false;
  /** Its entry ended, by itself or with its command. */
  #ended = false;
  /** Its last call failed. */
  #failed = false;
  /** When its last call began, among those of its command. */
  #turn = 0;
  #amount?: [number, number];
  #warnings: string[] = [];
  #links: Record<string, string>;

  constructor(input: TaskInput, title: Text, options: TaskOptions) {
    this.#input = input;
    this.#title = title;
    this.#options = options;
    this.#links = options.links ?? {};
    const { at, count } = this.#take({ steps: options.before ?? 0 });
    this.#mark({ at, count }, "done");
  }

  // -- What a command says ---------------------------------------------------

  plan(steps: AnyStep[]): this {
    for (const { title, done, href } of steps) {
      const step: Step = { state: done ? "done" : "pending" };
      if (href) step.href = href;
      this.#steps.push(step);
      if (done) this.#next = this.#steps.length;
      this.#titled(step, title);
    }
    return this;
  }

  async ask(
    does: Text,
    action: Action,
    { say, failed, still, ...options }: AskOptions = {},
  ): Promise<unknown> {
    const { module, names, interpreters } = this.#input;
    if (isBatchedAction(action) || isSmartBatchAction(action))
      throw new ErrorException("a task asks for one transaction at a time");
    // Of this chain: the script may be on another by the answer.
    const live = still && (await module.getLiveClient());
    if (live) await still(live, false);
    return this.#during(does, options, failed, async () => {
      names.request(action, this.#lazy(), {
        say: say && ((status) => readPhrase(say(asWritten(status)), module)),
        failed: (reason) => failed?.(reason) ?? reason,
      });
      if (isSent(action)) return sendInline(module, interpreters, action);
      const { actionCallback, dispatch } = interpreters;
      if (!actionCallback || !dispatch)
        throw new ErrorException(
          "this command needs an execution context with a wallet",
        );
      const [answer] = await dispatch([action]);
      if (live) await still(live, true);
      return answer;
    });
  }

  async work<R>(
    does: Text,
    run: (busy: Report["busy"]) => Promise<R>,
    { optional, undone = "not done", failed, ...options }: WorkOptions = {},
  ): Promise<R> {
    try {
      return await this.#during(does, options, failed, async (place) => {
        const doing = upperFirst(await readPhrase(does, this.#input.module));
        const busy = this.#filling(place);
        let said = false;
        return untilCancelled(this.#input.module.context.signal, () => {
          const running = run((words, amount) => {
            said ||= words !== null;
            busy(words, amount);
          });
          if (!said) this.#show({ detail: doing });
          return running;
        });
      });
    } catch (err) {
      if (
        !optional ||
        err instanceof ControlFlowSignal ||
        this.#input.module.context.signal?.aborted
      )
        throw err;
      this.#explain = undefined;
      this.#failed = false;
      this.#undone ??= {
        many: 0,
        what: undone,
        why: failed?.(failureText(err)) ?? failureText(err),
      };
      this.#undone.many += options.steps ?? 1;
      return undefined as R;
    }
  }

  async prepare<R>(does: Text, declare: () => StepValue<R> | void): Promise<R> {
    const { module } = this.#input;
    const doing = upperFirst(await readPhrase(does, module));
    return this.work(does, async (busy) => {
      const preparation = new Preparation(module, (done, total) =>
        busy(asWritten(`${doing} (${done}/${total})`), { done, total }),
      );
      this.#preparation = preparation;
      try {
        return await preparation.run(declare);
      } finally {
        this.#preparation = undefined;
      }
    });
  }

  readonly compute: Task["compute"] = computed;

  /** What only the callback of `prepare` may call. */
  get #declares() {
    if (!this.#preparation)
      throw new ErrorException(
        "a task changes a fork only inside what it prepares",
      );
    return this.#preparation.declares;
  }
  capture: Task["capture"] = (value) => this.#declares.capture(value);
  onFork: Task["onFork"] = (...given) => this.#declares.onFork(...given);
  when: Task["when"] = (...given) => this.#declares.when(...given);
  forEach: Task["forEach"] = (...given) => this.#declares.forEach(...given);

  send(does: Text, actions: Action | Action[], options: AnySend = {}): this {
    const list = Array.isArray(actions) ? actions : [actions];
    this.#sends.push({ does, actions: list, options });
    for (const action of list) {
      if (isShown(action)) this.#sendAt.push(this.#take({}).at);
      if (waitOf(action) !== undefined) this.#timed = true;
    }
    return this;
  }

  async until<R>(
    steps: number | Text[],
    { read, ...reading }: AnyReading<R>,
  ): Promise<R> {
    let why: string | undefined;
    const run = async (place: Place | undefined): Promise<R> => {
      this.#titles(place!.at, steps);
      const next = this.#readText(
        read(undefined, await this.#input.module.getLiveClient()),
      );
      // What is over already has nothing to show. A reading that fails is
      // tried again.
      let first: ReadStage<R> | undefined;
      try {
        first = await next();
      } catch {}
      if (this.#input.module.context.signal?.aborted)
        throw new ErrorException("Execution cancelled");
      let ended = first && stageEnd(first);
      if (!ended) {
        // It opens with its first stage, countdown included.
        const entry =
          this.#entry ?? this.#open({ hidden: first !== undefined });
        const shown = {
          poll: entry.poll,
          update: (update: EntryUpdate) => {
            this.#show(update);
            entry.reveal();
          },
        };
        ended = await readStages<R>(shown, {
          ...reading,
          ...this.#around(place!.at),
          sure: true,
          read: async () => {
            const stage = first ?? (await next());
            first = undefined;
            return stage;
          },
        });
      }
      if (ended?.end === "done" && !ended.unsure) return ended.value as R;
      why = ended?.detail ?? "Stopped";
      throw new ErrorException(why);
    };
    return this.#during(
      "",
      { steps: typeof steps === "number" ? steps : steps.length },
      () => why && outsideText(why),
      (place) =>
        untilCancelled(this.#input.module.context.signal, () => run(place)),
    );
  }

  wait(
    steps: number | Text[],
    {
      of,
      holds,
      ...reading
    }: AnyReading & { of?: TaskReference; holds?: boolean },
  ): this {
    if (this.#wait) throw new ErrorException("a task waits once, at its end");
    const { at } = this.#take({
      steps: typeof steps === "number" ? steps : steps.length,
    });
    this.#titles(at, steps);
    this.#wait = { at, reading, of, holds };
    return this;
  }

  carry(inner: Action[], notExecuted?: string): this {
    this.#carried = { inner, notExecuted };
    return this;
  }

  note(text: Text): void {
    this.#read(text, (detail) => {
      this.#show({ detail });
      this.#noted = detail;
    });
  }

  warn(text: Text): void {
    const at = this.#warnings.push("") - 1;
    this.#read(text, (warning) => {
      this.#warnings[at] = warning;
      this.#show({ detail: this.#detail });
    });
  }

  link(label: Text, url: string): void {
    this.#read(label, (text) => {
      this.#links = { ...this.#links, [text]: url };
      this.#show({ links: this.#links });
    });
  }

  done(text: Text, { amount }: { amount?: [number, number] } = {}): this {
    this.#amount = amount;
    this.#closed = true;
    this.#read(text, (said) => {
      this.#said = said;
    });
    // Said after its work, it ends now: its command may go on with another
    // task. Not before this turn is over, which may still add a `send`.
    if (this.#started)
      void Promise.resolve()
        .then(() => Promise.all(this.#reading))
        .then(() => {
          if (!this.#hasMore() && !this.#busy) this.#endNow();
        });
    return this;
  }

  // -- The runtime's side ----------------------------------------------------

  async [returned](): Promise<Action[]> {
    this.#returned = true;
    await Promise.all(this.#reading);
    const actions = this.#sends.flatMap((sent) => sent.actions);
    const { names } = this.#input;
    // In the box of a definition its one step is called by its title.
    const box = this.#entry || this.#wait ? undefined : this.#input.box;
    for (const { actions, options, ...sent } of box ? [] : this.#sends)
      for (const action of actions) {
        if (names.stepOf(action)) continue;
        const { does, noun, leaves } = descriptionOf(action) ?? {
          ...options,
          ...sent,
        };
        names.step(action, {
          does: () => readPhrase(does, this.#input.module),
          noun: noun ?? "transaction",
          ...(leaves ? { leaves } : {}),
        });
      }
    if (actions.length && box)
      box.add(actions, {
        does: async () => lowerFirst(await this.#readTitle()),
        noun: this.#sends[0].options.noun ?? "transaction",
      });
    else if (actions.length)
      names.command(
        actions,
        {
          title: () => this.#readTitle(),
          step: { does: "send", noun: "transaction" },
        },
        this.#shared(),
      );
    if (this.#wait) await this.#follow(actions);
    else {
      if (this.#entry && actions.length) this.#endWithSends(actions);
      else if (actions.length) await this.#warnAlone();
      this.#carry();
    }
    return actions;
  }

  held(): TaskReference | undefined {
    const { of, holds } = this.#wait ?? {};
    const { simulation, realRun } = this.#input;
    return holds && (simulation || realRun()) ? of : undefined;
  }

  async hold(report: CommandReport): Promise<TaskEnd | undefined> {
    const of = this.held()!;
    const { module, simulation } = this.#input;
    if (!simulation) {
      const end = await untilCancelled(
        module.context.signal,
        async () => of.followed,
      );
      report.passed();
      if (this.#unknown !== undefined)
        throw new ErrorException(
          `nobody can tell when the ${of.kind.noun} ends: ${lowerFirst(this.#unknown)}. With --async true the script goes on once it is sent`,
        );
      return end;
    }
    await this.#placed.promise;
    const entry = this.#lazy();
    try {
      const end = await complete(of, report);
      entry.done(
        await readPhrase(
          phrase("$outcome (simulated)", { outcome: end.detail as Phrase }),
          module,
        ),
      );
      return end;
    } catch (err) {
      entry.fail(failureText(err));
      throw err;
    } finally {
      this.#release.resolve();
    }
  }

  /** Its command is over, and went well. */
  async end(): Promise<void> {
    if (this.#hasMore()) {
      if (!this.#returned)
        throw new ErrorException(
          "a task with transactions must be returned by its command",
        );
      return;
    }
    await Promise.all(this.#reading);
    if (!this.#entry && this.#said === undefined) return;
    await this.#readTitle();
    this.#endNow();
  }

  #endNow(): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#steps = this.#steps.map((step) =>
      step.state === "failed" ? step : { ...step, state: "done" },
    );
    if (!this.#undone) {
      this.#finish(this.#said ?? this.#detail);
      return;
    }
    const { many, what, why } = this.#undone;
    const total = this.#steps.length;
    const entry = this.#entry ?? this.#open();
    entry.update(this.#drawn());
    entry.fail(
      `${total > 1 ? `${many} of ${total} ${what}` : upperFirst(what)}: ${why}`,
    );
  }

  /** Its command threw, in its call number `last` (see `turn`). */
  async fail(err: unknown, last: number): Promise<void> {
    if (!this.#entry || this.#ended) return;
    if (this.#isOver(last)) {
      await Promise.all(this.#reading);
      this.#endNow();
    } else if (this.#input.module.context.signal?.aborted)
      this.#entry.stop("Cancelled");
    // Another of its command, which went on at the same time, failed.
    else if (this.#busy && !this.#failed)
      this.#entry.stop("No longer waited for");
    else if (err instanceof ControlFlowSignal) this.#entry.stop("Stopped");
    else {
      const why = failureText(err);
      this.#entry.fail(this.#explain?.(why) ?? upperFirst(why));
    }
  }

  // -- Steps -----------------------------------------------------------------

  /** When its last call began. */
  get turn(): number {
    return this.#turn;
  }

  /** It was over before what failed: it said so, or another task went on
   *  with all its steps done. */
  #isOver(last: number): boolean {
    if (this.#hasMore() || this.#busy || this.#failed) return false;
    return (
      this.#closed ||
      (this.#turn < last && this.#steps.every(({ state }) => state === "done"))
    );
  }

  /** Something goes on after its command returns. */
  #hasMore(): boolean {
    return (
      this.#wait !== undefined ||
      this.#sends.some((sent) => sent.actions.length > 0)
    );
  }

  /** Runs one call as the step it is. A step that went well is shown as
   *  done with what comes next: it may still go on in another call. */
  async #during<R>(
    does: Text,
    options: StepOptions,
    failed: StepOptions["failed"],
    run: (place: Place | undefined) => Promise<R>,
  ): Promise<R> {
    const place = options.uncounted ? undefined : this.#take(options);
    await this.#readTitle();
    this.#started = true;
    this.#turn = this.#input.turn();
    this.#failed = false;
    this.#busy += 1;
    if (place) {
      this.#titled(this.#steps[place.at], does);
      this.#mark({ at: place.at, count: 1 }, "active");
    }
    try {
      const result = await run(place);
      if (place) this.#mark(place, "done");
      this.#explain = undefined;
      return result;
    } catch (err) {
      this.#explain = failed;
      this.#failed = true;
      if (place) this.#mark(place, "failed");
      throw err;
    } finally {
      this.#busy -= 1;
    }
  }

  #markSent(): void {
    for (const at of this.#sendAt) this.#mark({ at, count: 1 }, "done");
  }

  #mark({ at, count }: Place, state: Step["state"]): void {
    for (let i = at; i < at + count; i++) {
      const { fill: _, ...step } = this.#steps[i];
      this.#steps[i] = { ...step, state };
    }
  }

  /** What slow work is busy with, in the entry: its amount fills the step. */
  #filling(place: Place | undefined): Report["busy"] {
    // What was said already: of two downloads side by side, the one that
    // spoke last is shown, and they do not take turns with every chunk.
    const said = new Set<string>();
    let shown: string | undefined;
    const say = (text: string, amount?: ProgressAmount) => {
      if (place && this.#steps[place.at].state !== "active") return;
      const isNew = !said.has(text);
      if (isNew) {
        said.add(text);
        shown = text;
      }
      if (text !== shown) return;
      if (place) {
        const part = amount?.total ? amount.done / amount.total : 0;
        const fill = Math.floor(Math.min(1, Math.max(0, part)) * FILLS) / FILLS;
        const { fill: _, ...step } = this.#steps[place.at];
        this.#steps[place.at] = fill ? { ...step, fill } : step;
      }
      this.#show(isNew ? { detail: text } : {});
    };
    return (words, amount) => {
      if (words !== null) this.#read(words, (text) => say(text, amount));
    };
  }

  #take({ step, steps = 1 }: StepOptions): Place {
    const at = step ?? this.#next;
    this.#next = Math.max(this.#next, at + steps);
    while (this.#steps.length < this.#next)
      this.#steps.push({ state: "pending" });
    return { at, count: steps };
  }

  /** A reading whose stages come with their text read. */
  #readText<R>(next: () => Promise<AnyStage<R>>): () => Promise<ReadStage<R>> {
    const { module } = this.#input;
    return async () => {
      const stage = await next();
      return { ...stage, detail: await readPhrase(stage.detail, module) };
    };
  }

  /** Names a step, where its steps are drawn as a list. */
  #titled(step: Step, title: Text): void {
    if (!this.#options.listed || step.title || !title) return;
    this.#read(title, (text) => {
      step.title = text;
    });
  }

  #titles(at: number, steps: number | Text[]): void {
    if (typeof steps === "object")
      steps.forEach((title, i) => this.#titled(this.#steps[at + i], title));
  }

  /** The steps of a wait that starts at `before`, among the others. */
  #around(before: number): Pick<ReadStages, "before" | "total" | "steps"> {
    return {
      before,
      total: this.#steps.length,
      steps: (steps) => {
        this.#steps = steps.map((step, i) =>
          i < before ? this.#steps[i] : { ...this.#steps[i], ...step },
        );
        return this.#drawn().steps ?? [];
      },
    };
  }

  /** The steps as an entry shows them: none for a task that has one, unless
   *  time fills it. */
  #drawn(): EntryUpdate {
    if (this.#steps.length < 2 && !this.#options.listed && !this.#timed)
      return {};
    return {
      steps: this.#steps.map(({ href, ...step }) =>
        href && step.state === "done" ? { ...step, href } : step,
      ),
    };
  }

  // -- The entry -------------------------------------------------------------

  #read(text: Text, then: (read: string) => void): void {
    const read = readPhrase(text, this.#input.module);
    if (typeof read === "string") then(read);
    else this.#reading.push(read.then(then));
  }

  async #readTitle(): Promise<string> {
    this.#named ??= Promise.resolve(
      readPhrase(this.#title, this.#input.module),
    );
    this.#name = await this.#named;
    return this.#name;
  }

  #open(options: Partial<EntryOptions> = {}): EntryHandle {
    const { entries, simulation, realRun } = this.#input;
    this.#entry = entries.open({
      of: this.#input.of,
      title: this.#name,
      links: Object.keys(this.#links).length ? this.#links : undefined,
      listed: this.#options.listed,
      ...options,
      simulated: simulation,
      realRun,
    });
    return this.#entry;
  }

  #warned(detail: string): string {
    return [detail, ...this.#warnings].filter(Boolean).join("\n\n");
  }

  /** Shows what changed, once there is an entry to show it in. */
  #show({ detail, ...update }: EntryUpdate): void {
    if (detail !== undefined && detail !== this.#detail) {
      this.#detail = detail;
      this.#noted = undefined;
    }
    const said = detail === undefined ? {} : { detail: this.#warned(detail) };
    if (this.#entry)
      this.#entry.update({ ...this.#drawn(), ...update, ...said });
    else if (this.#started) this.#open({ ...this.#drawn(), ...said });
  }

  #finish(detail: string): void {
    const entry = this.#entry ?? this.#open();
    if (this.#warnings.length) entry.update({ severity: "warning" });
    entry.update(
      this.#amount
        ? { amount: { done: this.#amount[0], total: this.#amount[1] } }
        : this.#drawn(),
    );
    entry.done(this.#warned(detail));
  }

  /** The entry, which is opened with the first words said in it. */
  #lazy(): EntryHandle {
    const entry = () => this.#entry ?? this.#open();
    return {
      get id() {
        return entry().id;
      },
      get signal() {
        return entry().signal;
      },
      simulated: this.#input.simulation,
      update: (update) => this.#show(update),
      done: (detail) => this.#finish(detail),
      fail: (detail) => entry().fail(detail),
      stop: (detail) => entry().stop(detail),
      reveal: () => this.#entry?.reveal(),
      follow: (actions) => entry().follow(actions),
      watch: (run) => entry().watch(run),
      poll: (step, options) => entry().poll(step, options),
    };
  }

  /** Its transactions' side of the entry. */
  #shared(): Shared {
    const face = this.#lazy();
    return {
      entry: () => (this.#entry ? face : undefined),
      open: (title, detail) => {
        this.#name = title;
        this.#detail = detail;
        this.#open({ ...this.#drawn(), detail: this.#warned(detail) });
        return face;
      },
      owned: this.#wait !== undefined,
      said: () => this.#said,
      steps: (own) => {
        own.forEach(({ title, ...step }, i) => {
          const at = this.#sendAt[i];
          this.#steps[at] = {
            ...this.#steps[at],
            ...(this.#options.listed ? { title } : {}),
            ...step,
          };
        });
        return this.#drawn().steps ?? [];
      },
    };
  }

  /** Goes on in the entry once its transactions confirm. */
  async #follow(actions: Action[]): Promise<void> {
    const { module, simulation } = this.#input;
    const { at, reading, of } = this.#wait!;
    // A simulation has nothing to wait for: its transactions are all of it,
    // unless the command says how it goes on.
    if (simulation && !reading.simulated) {
      await this.#warnAlone();
      return this.#carry();
    }
    const { showWhenConfirmed = true } = this.#options;
    // Hidden until what carries its transactions is signed.
    if (!this.#entry && actions.length && showWhenConfirmed && !simulation)
      await this.#warnAlone();
    await this.#readTitle();
    const client = await module.getLiveClient();
    if (!this.#entry)
      this.#open({
        ...this.#drawn(),
        detail: this.#warned(this.#detail),
        ...(actions.length ? { follows: actions } : {}),
        showWhenConfirmed,
      });
    else if (actions.length) this.#entry.follow(actions);
    const entry = this.#lazy();
    let settle!: (outcome: ActionOutcome) => void;
    this.#carry(
      new Promise((resolve) => {
        settle = resolve;
      }),
    );

    const watch = async (outcome: ActionOutcome) => {
      const confirmed = outcome.kind === "confirmed";
      const instead = confirmed ? "follow" : reading.unconfirmed?.(outcome);
      if (instead !== "follow") {
        settle(outcome);
        return this.#unconfirmed(
          outcome as Exclude<ActionOutcome, { kind: "confirmed" }>,
          instead && (await readPhrase(instead, module)),
        );
      }
      if (confirmed && of) {
        of.started?.(outcome.receipt);
        if (!simulation) openTask(of);
      }
      if (simulation && this.held()) {
        settle(outcome);
        this.#show({ detail: await readPhrase(reading.simulated!(), module) });
        this.#placed.resolve();
        return this.#release.promise;
      }
      if (simulation) {
        settle(outcome);
        return entry.done(await readPhrase(reading.simulated!(), module));
      }
      if (confirmed) {
        this.#markSent();
        const carried = reading.carried?.(outcome.receipt);
        if (carried) settle(carried);
      }
      entry.reveal();
      const next = this.#readText(
        reading.read(confirmed ? outcome.receipt : undefined, client),
      );
      const { unread, every, atMost, deadline, stillThere } = reading;
      let last: TaskEnd | undefined;
      const ended = await readStages(entry, {
        unread,
        every,
        atMost,
        deadline,
        stillThere,
        ...this.#around(at),
        read: next,
        onStage: (stage) => {
          last = stage as TaskEnd;
          if (stage.outcome) settle(stage.outcome);
        },
      });
      if (of) endLive(of, last);
      told?.(last);
      if (ended?.end === "done") {
        settle(
          ended.unsure
            ? { kind: "unknown", reason: ended.detail }
            : { kind: "confirmed" },
        );
        entry.done(ended.detail);
        return;
      }
      const { reason } = entry.signal;
      const why = ended?.detail ?? messageOf(reason ?? "Stopped");
      settle({ kind: "failed", reason: why });
      if (ended?.end === "failed") entry.fail(why);
      else if (ended) entry.stop(why);
    };
    // Who waits for its task follows this reading.
    let told: ((end: TaskEnd | undefined) => void) | undefined;
    if (of && !simulation)
      of.followed = new Promise((resolve) => {
        told = resolve;
      });
    // Its transactions may end it before it is watched.
    entry.signal.addEventListener("abort", () =>
      settle({ kind: "failed", reason: messageOf(entry.signal.reason) }),
    );
    entry.watch(({ outcome }) =>
      // What it carries ends with it, also when its reading is broken.
      watch(outcome).finally(() => {
        told?.(undefined);
        settle({ kind: "failed", reason: "Stopped following" });
      }),
    );
  }

  #unconfirmed(
    { kind, reason }: Exclude<ActionOutcome, { kind: "confirmed" }>,
    said = reason,
  ): void {
    if (kind !== "reverted") this.#unknown = reason;
    if (kind === "unknown" || (kind === "not-sent" && said !== reason))
      this.#finish(said);
    // Where it stood stays said: "Signed. Not sent (dry run)".
    else if (kind === "not-sent")
      this.#entry!.stop(
        this.#noted ? `${this.#noted.replace(/\.?$/, ".")} ${said}` : said,
      );
    else this.#entry!.fail(said);
  }

  /** Says how what happens through this task ends: as `outcome`, or not at
   *  all. Without either, as its own transactions do. */
  #carry(outcome?: Promise<ActionOutcome>): void {
    if (!this.#carried) return;
    const { inner, notExecuted } = this.#carried;
    const ends = notExecuted
      ? Promise.resolve({ kind: "not-sent" as const, reason: notExecuted })
      : outcome;
    if (ends) this.#input.carry(inner, ends, this.#entry?.id);
  }

  /** Ends an entry that was open before its transactions were sent: also
   *  when a batch sends them. */
  #endWithSends(actions: Action[]): void {
    const entry = this.#entry!;
    entry.follow(actions);
    entry.watch(async ({ outcome }) => {
      if (outcome.kind !== "confirmed") return this.#unconfirmed(outcome);
      this.#markSent();
      this.#finish(this.#said ?? "Confirmed");
    });
  }

  /** Its warnings as lines, where its transactions are shown by what
   *  carries them, or not at all. */
  async #warnAlone(): Promise<void> {
    const { interpreters, simulation, entries } = this.#input;
    const shown = interpreters.actionCallback && !simulation;
    if (shown || this.#warnings.length === 0) return;
    const title = await this.#readTitle();
    for (const warning of this.#warnings)
      entries.line(`${title}: ${warning}`, { severity: "warning" });
  }
}

/** The report of one command, and how its tasks end with it. */
export function createCommandReport(given: Omit<TaskInput, "turn">): {
  report: CommandReport;
  end(): Promise<void>;
  fail(err: unknown): Promise<void>;
} {
  const tasks: RunTask[] = [];
  let turns = 0;
  const input: TaskInput = { ...given, turn: () => ++turns };
  const { entries, simulation, realRun } = input;
  return {
    report: {
      ...createReport(input),
      simulation,
      passed: () => entries.passed(),
      task: (title, options = {}) => {
        const task = new RunTask(input, title, options);
        tasks.push(task);
        return task;
      },
      entry: (options) =>
        entries.open({
          ...options,
          of: input.of,
          simulated: simulation || options.simulated === true,
          realRun,
        }),
    },
    async end() {
      for (const task of tasks) await task.end();
    },
    async fail(err) {
      const last = Math.max(0, ...tasks.map(({ turn }) => turn));
      for (const task of tasks) await task.fail(err, last);
    },
  };
}
