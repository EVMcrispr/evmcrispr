import type { Action, EntryHandle, Step as EntryStep } from "@evmcrispr/sdk";
import {
  isBatchedAction,
  isSmartBatchAction,
  isTerminalAction,
  isTransactionAction,
} from "@evmcrispr/sdk";
import type { EntryUpdate } from "@evmcrispr/sdk/host";
import { readInTime } from "@evmcrispr/sdk/host";

/** Words for an entry. A function is called only when one is about to show
 *  them, so it may read a token's symbol. */
type ActionText = string | (() => string | Promise<string>);

/** What one action of a command does, as its step of the command's entry. */
export interface ActionStep {
  does: ActionText;
  noun: string;
  leaves?: string;
}

/** Whether `action` sends a transaction (not a read, wallet, RPC or
 *  terminal action). */
export function sendsTransaction(action: Action): boolean {
  if (isTransactionAction(action)) return !action.readOnly;
  return isBatchedAction(action) || isSmartBatchAction(action);
}

/** How long a `wait` action lasts, in seconds. */
export function waitOf(action: Action): number | undefined {
  if (!isTerminalAction(action) || action.command !== "wait") return undefined;
  const { seconds } = action.args;
  return typeof seconds === "number" ? seconds : undefined;
}

/** Whether `action` has a step of its own in its command's entry. */
export const isShown = (action: Action): boolean =>
  sendsTransaction(action) || waitOf(action) !== undefined;

/** How many commands of a batch its box says. */
const LISTED = 3;

export const readAction = async (
  text: ActionText,
  otherwise: string,
): Promise<string> =>
  typeof text === "string" ? text : readInTime(text, otherwise);

export const lowerFirst = (text: string) =>
  text.charAt(0).toLowerCase() + text.slice(1);
export const upperFirst = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

const list = (items: string[]) =>
  items.length < 2
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

interface Step extends ActionStep {
  action: Action;
  /** `does`, once read. */
  text: string;
  state: "pending" | "done" | "sent";
  href?: string;
  read?: Promise<void>;
}

/** The entry the actions of one command show in. */
export interface Shared {
  /** Undefined until it is opened. */
  entry(): EntryHandle | undefined;
  /** Opens it, when it was not. */
  open(title: string, detail: string): EntryHandle;
  /** The command ends it itself. */
  readonly owned: boolean;
  /** More actions may follow: they are listed, and not counted. */
  readonly grows?: boolean;
  /** What is shown beside its title, once that is read. */
  fields?(): [name: string, value: string][];
  /** What it ends with when its last action went well, in place of how
   *  that one ended. */
  said?(): string | undefined;
  /** All its steps, given those of the actions. */
  steps(own: EntryStep[]): EntryStep[];
}

/** The actions of one command and the entry they share. */
export class NamedCommand {
  title = "";
  readonly steps: Step[];
  readonly shared: Shared;
  #title: ActionText;
  #named?: Promise<void>;

  constructor(title: ActionText, shared: Shared, steps: Step[]) {
    this.#title = title;
    this.shared = shared;
    this.steps = steps;
  }

  /** Reads the words, once. */
  async ready(): Promise<void> {
    this.#named ??= readAction(
      this.#title,
      upperFirst(this.steps.at(-1)?.noun ?? "Transaction"),
    ).then((title) => {
      this.title = title;
    });
    await Promise.all([
      this.#named,
      ...this.steps.map((step) => {
        step.read ??= readAction(step.does, step.noun).then((text) => {
          step.text = text;
        });
        return step.read;
      }),
    ]);
  }
}

/** One action's turn in its command's box. */
export class NamedSend {
  readonly command: NamedCommand;
  readonly #index: number;

  constructor(command: NamedCommand, action: Action) {
    this.command = command;
    this.#index = command.steps.findIndex((step) => step.action === action);
  }

  get #step(): Step {
    return this.command.steps[this.#index];
  }
  get #single(): boolean {
    return this.command.steps.length === 1;
  }
  get #grows(): boolean {
    return this.command.shared.grows === true;
  }
  /** Whether the box shows a step per segment: the command's own steps
   *  before and after its transactions count too, and a wait fills its
   *  segment even alone. */
  get #stepped(): boolean {
    return (
      this.#grows ||
      this.#steps().length > 1 ||
      waitOf(this.#step.action) !== undefined
    );
  }
  get last(): boolean {
    return this.#index === this.command.steps.length - 1;
  }

  /** What `status` says of this step: "1 of 2, approve 100 USDC: waiting
   *  for wallet…". The status alone when there is only one. */
  say(status: string): string {
    const waits = waitOf(this.#step.action) !== undefined;
    if (this.#single) return waits ? "Before the next action" : status;
    if (this.#grows) return waits ? upperFirst(this.#step.text) : status;
    const place = `${this.#index + 1} of ${this.command.steps.length}, ${this.#step.text}`;
    return waits ? place : `${place}: ${lowerFirst(status)}`;
  }

  /** What the box ends with after its last step, which went well or
   *  (`sure` false) as far as the host can tell. */
  over(detail: string, sure: boolean): string {
    const said = sure ? this.command.shared.said?.() : undefined;
    if (said !== undefined) return said;
    return waitOf(this.#step.action) === undefined ? detail : "Waited";
  }

  /** The step's turn begins: where the box stands now. */
  begin(): EntryUpdate {
    if (!this.#stepped) return {};
    const seconds = waitOf(this.#step.action);
    const now = Math.floor(Date.now() / 1000);
    return {
      ...this.#progress(),
      eta:
        seconds === undefined
          ? null
          : {
              label: "Goes on in",
              from: now,
              until: now + seconds,
              step: this.#steps().findIndex((step) => step.state === "active"),
            },
    };
  }

  sent(url: string | undefined): EntryUpdate {
    this.#step.state = "sent";
    if (!url) return {};
    this.#step.href = url;
    return { links: { [this.#linkLabel()]: url } };
  }

  /** The step ended well, or (`sure` false) as far as the host can tell. */
  end(sure: boolean): EntryUpdate {
    this.#step.state = sure ? "done" : "sent";
    return this.#stepped ? { ...this.#progress(), eta: null } : {};
  }

  reverted(): string {
    return this.#single
      ? "Reverted"
      : this.#withRest(`The ${this.#step.noun} reverted`);
  }

  failed(reason: string): string {
    return this.#single ? reason : this.#withRest(this.say(reason));
  }

  /** The run was cancelled before this step was sent. */
  stopped(): string {
    return this.#index === 0
      ? "Cancelled"
      : this.#withRest(`Stopped before the ${this.#step.noun}`);
  }

  /** Adds what the steps already done leave on chain. */
  #withRest(text: string): string {
    const left = new Set(
      this.command.steps
        .filter((step) => step.state === "done" && step.leaves)
        .map((step) => step.leaves),
    );
    return [text, ...left].join(". ");
  }

  #progress(): EntryUpdate {
    return { steps: this.#steps(), amount: null };
  }

  #steps(): EntryStep[] {
    return this.command.shared.steps(
      this.command.steps.map(
        (step, i): EntryStep => ({
          title: step.text,
          state:
            step.state === "done"
              ? "done"
              : i === this.#index
                ? "active"
                : "pending",
          ...(step.href ? { href: step.href } : {}),
        }),
      ),
    );
  }

  /** "Approval", or "Approval 2" for the second one of the command. */
  #linkLabel(): string {
    if (this.#single) return "Transaction";
    const { noun } = this.#step;
    const nth = this.command.steps
      .slice(0, this.#index + 1)
      .filter((step) => step.noun === noun).length;
    return upperFirst(nth > 1 ? `${noun} ${nth}` : noun);
  }
}

/** The words of a request, when its status is not all there is to say. */
export interface Asked {
  say?(status: string): string | Promise<string>;
  failed?(reason: string): string;
}

interface Asking {
  entry: EntryHandle;
  words: Asked;
}

/** What commands said of their actions. One per run. */
export class NameRegistry {
  #steps = new WeakMap<object, ActionStep>();
  #commands = new WeakMap<object, NamedCommand>();
  #requests = new WeakMap<object, Asking>();

  step(action: object, step: ActionStep): void {
    this.#steps.set(action, step);
  }

  /** What was said of one action by itself. */
  stepOf(action: object): ActionStep | undefined {
    return this.#steps.get(action);
  }

  command(
    actions: readonly Action[],
    { title, step: own }: { title: ActionText; step: ActionStep },
    shared: Shared,
  ): NamedCommand {
    const command = new NamedCommand(title, shared, []);
    this.more(command, actions, own);
    return command;
  }

  /** Adds actions to a command. */
  more(
    command: NamedCommand,
    actions: readonly Action[],
    own: ActionStep,
  ): void {
    for (const action of actions.filter(isShown)) {
      const step = this.#steps.get(action) ?? own;
      command.steps.push({
        ...step,
        action,
        text: step.noun,
        state: "pending",
      });
      this.#commands.set(action, command);
    }
  }

  request(action: object, entry: EntryHandle, words: Asked = {}): void {
    this.#requests.set(action, { entry, words });
  }

  /** The entry of the command that asks for `action` and goes on with the
   *  answer, and its words. */
  requested(action: Action): Asking | undefined {
    return this.#requests.get(action);
  }

  send(action: Action): NamedSend | undefined {
    const command = this.#commands.get(action);
    return command && new NamedSend(command, action);
  }

  /** What a batch holds. One command and nothing else: the batch is that
   *  command (`title`), done at once (`together`). Otherwise `holds` lists
   *  its commands, and how many calls are of none. */
  async inBatch(actions: readonly Action[]): Promise<
    | {
        title?: string;
        together?: string;
        holds?: string;
        fields?: [name: string, value: string][];
      }
    | undefined
  > {
    const commands = new Set<NamedCommand>();
    let others = 0;
    for (const action of actions) {
      const command = this.#commands.get(action);
      if (command) commands.add(command);
      else others += 1;
    }
    if (commands.size === 0) return undefined;
    const [only] = commands;
    // A long batch says its first commands and how many calls follow.
    const listed = [...commands].slice(0, LISTED);
    for (const command of [...commands].slice(LISTED))
      others += actions.filter(
        (action) => this.#commands.get(action) === command,
      ).length;
    await Promise.all([...commands].map((command) => command.ready()));
    // The title of a definition is of whoever wrote it, so what is sent is
    // always said with it.
    const fields = [...commands].flatMap(
      (command) => command.shared.fields?.() ?? [],
    );
    const calls = (command: NamedCommand) =>
      list(command.steps.map((step) => step.text));
    if (commands.size === 1 && others === 0)
      return {
        title: only.title,
        together:
          actions.length > 1 || only.shared.grows
            ? upperFirst(calls(only)) + (actions.length > 1 ? " together" : "")
            : undefined,
        fields,
      };
    return {
      holds: list([
        ...listed.map((command) =>
          command.shared.grows
            ? `${command.title} (${calls(command)})`
            : command.title,
        ),
        ...(others ? [`${others} more`] : []),
      ]),
      fields,
    };
  }

  /** The same of a smart batch, which keeps its own title: not every wallet
   *  can send one. It says which commands may not run. */
  async inSmartBatch(
    planned: readonly { action: Action; conditional: boolean }[],
  ): ReturnType<NameRegistry["inBatch"]> {
    const of = (conditional: boolean) =>
      this.inBatch(
        planned.flatMap((one) =>
          one.conditional === conditional ? [one.action] : [],
        ),
      );
    const [always, maybe] = [await of(false), await of(true)];
    const text = (held: typeof always) =>
      held?.holds ??
      (held?.title && held.together
        ? `${held.title} (${lowerFirst(held.together)})`
        : held?.title);
    const holds = [
      text(always),
      maybe && `If a condition holds when it runs: ${text(maybe)}`,
    ].filter(Boolean);
    return holds.length
      ? {
          holds: holds.join("\n\n"),
          fields: [...(always?.fields ?? []), ...(maybe?.fields ?? [])],
        }
      : undefined;
  }
}
