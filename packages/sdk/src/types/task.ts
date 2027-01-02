import type { PublicClient } from "viem";
import type { ExpressionInput, StepValue } from "../onchain/value";
import type { Phrase, Said } from "../utils/phrase";
import type { TaskEnd, TaskReference } from "../utils/taskReference";
import type { Action } from "./actions";
import type { ActionOutcome } from "./outcomes";
import type { CommandReport, Report } from "./report";

/** What a command does, as steps. The runtime counts them, shows them in
 *  one entry and ends it, also when the command throws or the run is
 *  cancelled. Nothing is shown before the first step starts. */
export interface Task {
  /** Declares its steps before the first one starts, to count those that
   *  come later. One may be over already. */
  plan<T extends string>(steps: PlannedStep<T>[]): this;

  /** A wallet request, or a transaction the command waits for, now. Gives
   *  what the wallet answered; for a transaction its mined receipt, and it
   *  throws if that did not succeed. */
  ask<T extends string>(
    does: Phrase | Said<T>,
    action: Action,
    options?: AskOptions,
  ): Promise<unknown>;

  /** Slow work, now. `does` names the step ("prove it"), or says what is
   *  happening when it is `uncounted` ("posting the proposal"). `run` can
   *  say what it is busy with and how far along it is: said at once, that
   *  is shown in place of `does`. */
  work<R, T extends string>(
    does: Phrase | Said<T>,
    run: (busy: Report["busy"]) => Promise<R>,
    options: WorkOptions & { optional: true },
  ): Promise<R | undefined>;
  work<R, T extends string>(
    does: Phrase | Said<T>,
    run: (busy: Report["busy"]) => Promise<R>,
    options?: WorkOptions,
  ): Promise<R>;

  /** Something to wait for, now: gives the `value` of its last stage, and
   *  throws if that one failed. `steps` is how many there are, or their
   *  titles. */
  until<R, T extends string = never, D extends string = never>(
    steps: number | (Phrase | Said<T>)[],
    reading: Reading<R, D>,
  ): Promise<R>;

  /**
   * What others would have done on the chain, done on the fork as one step: in
   * a simulation only. `declare` says what it is made of (`capture`, `onFork`,
   * `when`, `forEach`) and reads nothing. It is then done in that order,
   * all of it or nothing: a failure or a cancellation puts the fork back.
   * Gives what the value that `declare` returned came to.
   */
  prepare<R, T extends string>(
    does: Phrase | Said<T>,
    declare: () => StepValue<R> | void,
  ): Promise<R>;

  /** A value worked out in TypeScript from others, when a step needs it and
   *  once for all its uses there. `compute` only calculates: it gives the
   *  same for the same inputs, and asks, sends and logs nothing. */
  compute<R>(
    inputs: readonly ExpressionInput[],
    compute: (...inputs: any[]) => R | Promise<R>,
  ): StepValue<R>;

  // What `declare` of `prepare` is made of.

  /** Keeps what the value is at that point: any other is read again after
   *  a write. */
  capture<R>(value: StepValue<R> | ExpressionInput): StepValue<R>;
  /** Actions on the fork, made from values. */
  onFork(
    inputs: readonly ExpressionInput[],
    actions: (...inputs: any[]) => Action | Action[],
  ): void;
  /** What `declare` says, if the condition holds once it is reached. */
  when(condition: ExpressionInput, declare: () => void): void;
  /** What `declare` says for each item, in order. The list is read once, before
   *  the first one. */
  forEach<I>(
    items: StepValue<readonly I[]> | readonly I[],
    declare: (item: I) => void,
    options: {
      /** A longer list is refused whole. */
      max: number;
      /** What is done for the item, said when it fails. */
      name?(item: I): string;
    },
  ): void;

  /** Transactions the command returns, which are sent after it. A text an
   *  action was given by itself (`described`) go before these. */
  send<T extends string, N extends string = never, L extends string = never>(
    does: Phrase | Said<T>,
    actions: Action | Action[],
    options?: SendOptions<N, L>,
  ): this;

  /** What comes once they confirm, or at once when there are none. One per
   *  task, and last. The script does not wait for it, but the run does. */
  wait<T extends string = never, D extends string = never>(
    steps: number | (Phrase | Said<T>)[],
    reading: Reading<unknown, D> & {
      /** The task it follows, which a script can wait for: the two share
       *  this reading. */
      of?: TaskReference;
      /** The script goes on once it ended well: `waits` of the command. */
      holds?: boolean;
    },
  ): this;

  /** `inner` happens through this task, not by itself: it ends as the wait
   *  does. With `notExecuted` ("Proposed, not executed"), nothing that
   *  follows those actions is told they were made. */
  carry<T extends string>(inner: Action[], notExecuted?: Said<T>): this;

  /** Where it stands, between steps. */
  note<T extends string>(text: Phrase | Said<T>): void;
  /** Something the user may have to act on. It stays to the end, and the
   *  task then ends with a warning. */
  warn<T extends string>(text: Phrase | Said<T>): void;
  link<T extends string>(label: Phrase | Said<T>, url: string): void;
  /** What it says when it ends well, with how much of what it needs it has
   *  by then ([1, 2] signatures), in place of its steps. */
  done<T extends string>(
    text: Phrase | Said<T>,
    options?: { amount?: [number, number] },
  ): this;
}

export interface TaskOptions {
  links?: Record<string, string>;
  /** Its steps are drawn as a list of what they do. */
  listed?: boolean;
  /** One that waits is not shown until its transactions confirm, when
   *  something else (a batch, a proposal) carries them. Default true. */
  showWhenConfirmed?: boolean;
  /** Steps that were over before the command began (a claim's own send),
   *  when there is nothing to say of each. */
  before?: number;
}

export interface PlannedStep<T extends string = never> {
  title: Phrase | Said<T>;
  done?: boolean;
  href?: string;
}

export interface SendOptions<
  N extends string = never,
  L extends string = never,
> {
  /** The step as a thing: "approval" in "The approval reverted" and on the
   *  link to its transaction. "transaction" by default. */
  noun?: Said<N>;
  /** What stays on chain when a later step is not done: "The allowance
   *  stays". */
  leaves?: Said<L>;
}

export interface StepOptions {
  /** Which step of the plan this is, from zero. Several calls may share
   *  one. By default, the next one. */
  step?: number;
  /** How many steps it completes at once. Default 1. */
  steps?: number;
  /** It is no step: it only says where it stands. */
  uncounted?: boolean;
  /** The reason it failed in plainer words; undefined keeps it. */
  failed?(reason: string): string | undefined;
}

export interface AskOptions extends StepOptions {
  /** "Waiting for wallet…" with what must be seen beside it. */
  say?(status: Phrase): Phrase;
  /** What the request depends on and time can change (a deadline, a nonce):
   *  throws when it no longer holds. Called before the request is made, and
   *  again once a wallet has `answered`, each time with a client that reads
   *  the latest block of the chain the step began on. */
  still?(live: PublicClient, answered: boolean): Promise<void>;
}

export interface WorkOptions extends StepOptions {
  /** A failure marks its step and the command goes on: the task then ends
   *  failed, with how many were not done and why the first one was not. */
  optional?: boolean;
  /** "not saved" in "1 of 3 not saved: …". "not done" by default. */
  undone?: string;
}

/** How to read where something stands that goes on by itself (a transfer
 *  on its way, a vote, an order waiting to fill). */
export interface Reading<R = unknown, D extends string = never> {
  /** The transactions did not confirm. Gives what it ends with, or
   *  "follow" to read all the same. By default, an outcome that is not
   *  known ends it well with its reason, and any other is a send that
   *  failed. */
  unconfirmed?(outcome: ActionOutcome): Phrase | "follow" | undefined;
  /** What it ends with in a simulation, where nothing is read. Without it
   *  a simulation only sends. */
  simulated?(): Phrase;
  /** How what it carries ended, when the receipt already says (a vote
   *  started, the calls ran at once): told before anything is read. */
  carried?(receipt: unknown): ActionOutcome | undefined;
  /** Called once, when the transactions confirmed. What it gives is called
   *  for each reading: it throws when that could not be read. `client` is
   *  of the chain they were made for, wherever the script is by then. */
  read(receipt: unknown, client: PublicClient): () => Promise<Stage<R, D>>;
  /** What it ends with when it can never be read (a contract without the
   *  usual views). Without it, reading is tried for as long as it takes. */
  unread?: string;
  /** How often it is read, in ms. 15 seconds by default. */
  every?: number;
  /** Stop following after this many seconds: for what has no date. */
  atMost?: number;
  /** Stop following at this time (ms), whatever it says and also when it
   *  cannot be read. */
  deadline?: number;
  /** What it says then, after "Stopped following". */
  stillThere?: string;
}

/** Where what a task waits for stands. Its `detail` is a `phrase`,
 *  or a literal where the reading is written in the call. */
export interface Stage<R = unknown, D extends string = never> {
  /** What `until` gives back. */
  value?: R;
  /** Steps of the wait that are over; those known last when it does not
   *  say. */
  over?: number;
  detail: Phrase | Said<D>;
  /** Set when there is nothing more to wait for: it is over or the next
   *  step is the user's (`done`), it failed or needs fixing (`failed`), it
   *  will not happen (`stopped`). */
  end?: "done" | "failed" | "stopped";
  /** What it waits for is not over though this ends well: the next step is
   *  the script's (`yours`: claim it) and there may be more after it, or it
   *  is too far to wait for (`later`). */
  next?: "yours" | "later";
  /** A failure that needs no second reading, as what says it cannot lag
   *  behind (an orderbook's own answer, an event that proves it). Without
   *  it a failure counts once two readings agree. */
  sure?: boolean;
  /** Seconds it usually takes, or the time of the next step (Unix
   *  seconds). With `dated` ("Voting ends"), a time too far to wait for
   *  ends the wait with its date. */
  eta?: number | { label: string; due?: string; until: number; dated?: string };
  /** How much of what it needs it has ([2, 3] approvals, [62, 100] of a
   *  vote), in place of the steps. */
  amount?: [number, number];
  /** The next step's time passed without it. */
  skipped?: boolean;
  /** Why a task a script waits for gives nothing, as it captures it. */
  refusal?: "Expired" | "Cancelled";
  links?: Record<string, string>;
  /** How the carried actions ended, when that is known before the wait is
   *  over or is not how it ends. */
  outcome?: ActionOutcome;
}

/** The key of what `defineCommand` asks a returned task for. */
export const returned: unique symbol = Symbol("returned");

/** The runtime's side of a task. */
export interface ReturnedTask extends Task {
  /** Its command returned it: gives the actions to send. */
  [returned](): Promise<Action[]>;
  /** What the script waits for once its actions are sent, and how that
   *  ended. Undefined when it goes on at once. */
  held?(): TaskReference | undefined;
  hold?(report: CommandReport): Promise<TaskEnd | undefined>;
}
