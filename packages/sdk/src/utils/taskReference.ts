/**
 * A task that goes on by itself after its command (an order, a transfer on
 * its way), as a script holds it: `cow:sell … => [$order]`, `wait for $order`.
 */
import { ErrorException } from "../errors";
import type { Module } from "../Module";
import type { Action, CommandReport, OffchainOverlay } from "../types";
import type { OutputDef } from "../types/outputs";
import type { Reading, Stage } from "../types/task";
import { type Phrase, phrase, readPhrase } from "./phrase";
import type { Data, Value } from "./value";

/** Why `wait for` gives nothing, as a script captures it. */
export type TaskRefusal = "Expired" | "Cancelled";

/** How a task ended: what it gives, in the order of its `outputs`, or why
 *  there is nothing to give. */
export type TaskOutcome = { detail: Phrase } & (
  | { value: Data[]; refusal?: undefined }
  | { refusal: TaskRefusal; value?: undefined }
);

/** What an event is given to happen on the fork. */
export interface TaskEventContext {
  /** The options written in `sim:trigger`, among those it declares. */
  options: Record<string, Value>;
  report: CommandReport;
  /** Does what others do on the fork of `chainId`, wherever the script is:
   *  `prepare` reads that fork and gives the actions. Their receipts. */
  act(chainId: number, prepare: () => Promise<Action[]>): Promise<unknown[]>;
}

/** Something a simulation can make happen to a task. */
export interface TaskEvent<M extends Module = Module, D = any> {
  description: string;
  /** The options of `sim:trigger` it takes. */
  options?: readonly TaskEventOption[];
  /** Makes it happen. Gives how the task ended, or nothing when it is still
   *  pending. When it throws, the task is as it was. */
  run(
    module: M,
    data: D,
    context: TaskEventContext,
  ): Promise<TaskOutcome | undefined>;
}

export type TaskEventOption = "received" | "spent" | "as";

/** A kind of task: how it is followed, and what a simulation can do to it. */
export interface TaskKind<M extends Module = Module, D = any> {
  /** "cow:order". */
  id: string;
  /** What a sentence calls it: "order". */
  noun: string;
  /** What `wait for … => [...]` gives. */
  outputs?: OutputDef[];
  /** Follows it on its chain. The stage that ends it has the values of its
   *  `outputs`, or its `refusal`. */
  reading(module: M, data: D): Reading<Data[]>;
  events: Record<string, TaskEvent<M, D>>;
  /** The event that stands for "it goes well", for `wait for`. */
  completes: string;
  /** A relay of its module counts it among what a simulation leaves undone,
   *  whoever started it. */
  relayed?: boolean;
}

/** Declares a {@link TaskKind}. */
export const defineTaskKind = <M extends Module, D>(
  kind: TaskKind<M, D>,
): TaskKind<M, D> => kind;

/** How a task that is followed ended. */
export type TaskEnd = Pick<
  Stage<Data[]>,
  "end" | "value" | "refusal" | "next"
> & {
  detail: Phrase | string;
};

/** One task. Its identity never changes; how it stands on a fork is kept
 *  apart, so that each fork has its own. */
export class TaskReference<D = any> {
  /** Settles with how it ended, when somebody follows it in this run:
   *  undefined when they stopped first. */
  followed?: Promise<TaskEnd | undefined>;
  /** The fork it was made in is all there is of it. */
  readonly simulated: boolean;
  /** Set once what starts it was done outside a simulation, with how it
   *  ended once that is known. */
  live?: { outcome?: TaskOutcome };

  constructor(
    readonly module: Module,
    readonly kind: TaskKind<any, D>,
    /** What tells it from the others of its kind. */
    readonly id: string,
    readonly title: Phrase,
    readonly chainId: number,
    readonly data: D,
    /** Its plain value, once there is one. */
    readonly plain: () => Value | undefined,
    /** Told the receipt of the transaction that starts it, whatever sent
     *  that transaction (a batch, a proposal). */
    readonly started?: (receipt: unknown) => void,
  ) {
    this.simulated = module.context.simulation !== undefined;
  }

  reading(): Reading<Data[]> {
    return this.kind.reading(this.module, this.data);
  }
}

const references = new WeakMap<object, TaskReference>();

/** The task a value stands for. Arithmetic on it gives a plain number. */
export const taskOf = (value: unknown): TaskReference | undefined =>
  value && typeof value === "object" ? references.get(value) : undefined;

/** `value`, as what the task is where a plain value is asked for. */
export function asTask<V extends Value>(value: V, task: TaskReference): V {
  if (typeof value !== "object")
    throw new ErrorException("a task is a number or a text");
  references.set(value, task);
  return value;
}

/** The text of how a task ended. */
export const detailOf = (
  { module }: TaskReference,
  detail: Phrase | string,
): string | Promise<string> => readPhrase(detail, module);

/** The task that a command gives. */
export function reference<D>(
  module: Module,
  kind: TaskKind<any, D>,
  task: {
    id: string;
    title: Phrase;
    chainId: number;
    data: D;
    /** Its plain value, or what reads it when only a receipt says it. */
    value: Value | (() => Value | undefined);
    started?: (receipt: unknown) => void;
  },
): TaskReference<D> {
  const { id, title, chainId, data, value, started } = task;
  const plain = typeof value === "function" ? value : () => value;
  return new TaskReference(
    module,
    kind,
    id,
    title,
    chainId,
    data,
    plain,
    started,
  );
}

/** A task as one simulation has it. */
interface SimulatedTask {
  task: TaskReference;
  outcome?: TaskOutcome;
}

const KEY = "tasks";
const keyOf = ({ kind, id }: TaskReference) => `${kind.id}:${id}`;

/** The tasks of a simulation, as it has them. */
export const simulatedTasks = (offchain: OffchainOverlay): SimulatedTask[] => [
  ...(offchain.get<Map<string, SimulatedTask>>(KEY)?.values() ?? []),
];

/** A simulation has a task that was started before it as it was then. */
const recordOf = (task: TaskReference): SimulatedTask | undefined =>
  task.module.context.offchain
    .get<Map<string, SimulatedTask>>(KEY)
    ?.get(keyOf(task)) ??
  (task.live && { task, outcome: task.live.outcome });

const record = (task: TaskReference, outcome?: TaskOutcome): void => {
  task.module.context.offchain.update<Map<string, SimulatedTask>>(
    KEY,
    (tasks = new Map()) => tasks.set(keyOf(task), { task, outcome }),
  );
};

/** Says that what starts the task was done: from here on a simulation can
 *  make something of it. */
export function openTask(task: TaskReference): void {
  if (!task.module.context.simulation) task.live ??= {};
  else if (!recordOf(task)) record(task);
}

/** Whether what starts the task was done. */
export const hasStarted = (task: TaskReference): boolean =>
  recordOf(task) !== undefined;

/** Keeps how a task that is followed on its chain ended, for the simulations
 *  that come after. */
export function endLive(task: TaskReference, end: TaskEnd | undefined): void {
  if (!end?.end || end.next) return;
  const detail =
    typeof end.detail === "string"
      ? phrase("$detail", { detail: end.detail })
      : end.detail;
  if (end.refusal) task.live = { outcome: { detail, refusal: end.refusal } };
  else if (end.end === "done")
    task.live = { outcome: { detail, value: end.value ?? [] } };
}

/** What a task gives to a script that waited for it. When it did not end
 *  well it says why, through `fail` if that is one of the refusals of the
 *  command. */
export async function taskValues(
  task: TaskReference,
  end: TaskEnd | undefined,
  fail: (refusal: TaskRefusal, why: string) => never,
  /** Said before why, to tell it from others. */
  which = "",
): Promise<Data[]> {
  const { noun } = task.kind;
  if (!end?.end)
    throw new ErrorException(
      `${which}how the ${noun} ends is not known: nobody follows it any more`,
    );
  const why = `${which}${await detailOf(task, end.detail)}`;
  if (end.next === "later")
    throw new ErrorException(
      `the ${noun} is too far from its end to wait for it: ${why}`,
    );
  if (end.end === "done") return end.value ?? [];
  if (end.refusal) fail(end.refusal, why);
  throw new ErrorException(why);
}

/** Makes the task end well in a simulation, unless it ended already. */
export async function complete(
  task: TaskReference,
  report: CommandReport,
): Promise<TaskEnd> {
  const outcome =
    simulatedOutcome(task) ??
    (await happen(task, task.kind.completes, {}, report));
  if (!outcome)
    throw new ErrorException(`the ${task.kind.noun} is still pending`);
  const { detail, value, refusal } = outcome;
  return { detail, value, refusal, end: refusal ? "failed" : "done" };
}

/** A task of a fork that is over, or of another run, is nowhere. */
export function checkReal(task: TaskReference): void {
  if (task.simulated && !task.module.context.simulation)
    throw new ErrorException(
      `this ${task.kind.noun} was made only in a simulation, which is over`,
    );
}

/** How the task ended in the simulation, if it did. */
export const simulatedOutcome = (
  task: TaskReference,
): TaskOutcome | undefined => recordOf(task)?.outcome;

/** Makes an event happen to the task on the fork: how it ended, or nothing
 *  when it is still pending. */
export async function happen(
  task: TaskReference,
  event: string,
  options: Record<string, Value>,
  report: CommandReport,
): Promise<TaskOutcome | undefined> {
  const { simulation } = task.module.context;
  const { noun, events } = task.kind;
  if (!simulation)
    throw new ErrorException("only a simulation makes things happen");
  const known = recordOf(task);
  if (!known)
    throw new ErrorException(
      `the ${noun} has not started here: what starts it was not executed`,
    );
  if (known.outcome)
    throw new ErrorException(`the ${noun} is over: nothing happens to it`);
  const found = Object.hasOwn(events, event) ? events[event] : undefined;
  if (!found)
    throw new ErrorException(
      `an ${noun} has no event "${event}": it can ${Object.keys(events).join(", ")}`.replace(
        /^an (?![aeiou])/,
        "a ",
      ),
    );
  for (const name of Object.keys(options))
    if (!found.options?.includes(name as TaskEventOption))
      throw new ErrorException(`${event} does not take --${name}`);
  const outcome = await found.run(task.module, task.data, {
    options,
    report,
    act: (chainId, prepare) => simulation.act(chainId, prepare),
  });
  if (outcome) record(task, outcome);
  return outcome;
}
