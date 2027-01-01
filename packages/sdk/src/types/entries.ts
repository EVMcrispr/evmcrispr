import type { SourcePlace } from "../errors";
import type { Action } from "./actions";
import type { WatchContext } from "./outcomes";
import type { ProgressAmount } from "./progress";

/** `stopped`: it ended without failing or finishing (cancelled, or no
 *  longer followed). */
export type EntryState = "pending" | "active" | "done" | "failed" | "stopped";

export type Severity = "info" | "warning" | "error";

/** One step of an entry. `skipped`: its time passed without it. */
export interface Step {
  title?: string;
  state: EntryState | "skipped";
  /** 0 to 1, how much of an active step is done, when that is known. */
  fill?: number;
  /** What completed it. */
  href?: string;
  /** Its title is code of the script, shown as it was written. */
  code?: boolean;
}

/** Time left until something happens, which hosts can show ticking: the
 *  label and the time left ("Next settlement in 4m 12s"), then `due` once
 *  `until` has passed. Times are Unix seconds. */
export interface Eta {
  label: string;
  due?: string;
  from: number;
  until: number;
  /** The step (from zero) whose segment fills meanwhile, also when it was
   *  done early. */
  step?: number;
}

/**
 * The one thing a console shows: a line, a box or what is going on right
 * now, told apart by its properties alone. Whole at each change, and
 * structured-cloneable.
 */
export interface Entry {
  id: string;
  /** The entry of what carries it: that one ends first. Not shown. */
  parent?: string;
  /** Where the script says the command whose task it is. */
  of?: SourcePlace;
  title: string;
  detail?: string;
  /** Earlier details, oldest first. */
  history?: string[];
  state: EntryState;
  /** `error` for a failed entry and `info` for the rest, unless said. */
  severity: Severity;
  /** False: it goes away when it ends, and no host stores it. */
  permanent: boolean;
  eta?: Eta;
  /** How far along it is when that is not its steps (62 of 100 votes):
   *  drawn in their place. */
  amount?: ProgressAmount;
  steps?: Step[];
  /** The steps are drawn as a list of their titles, not as a bar. */
  listed?: boolean;
  /** Values with their names, in a table. */
  fields?: [name: string, value: string][];
  /** It only says what something does: that nothing was done yet, or that it
   *  went well, is not said by it. */
  describes?: boolean;
  links?: Record<string, string>;
  simulated?: boolean;
  /** Text to be read or copied to the letter: shown whole, never as
   *  markdown. */
  exact?: string;
}

/** What changes of an entry; `null` clears a field. */
export interface EntryUpdate {
  detail?: string;
  severity?: Severity;
  links?: Record<string, string>;
  steps?: Step[];
  listed?: boolean;
  eta?: Eta | null;
  amount?: ProgressAmount | null;
}

export interface EntryOptions {
  of?: SourcePlace;
  title: string;
  detail?: string;
  /** Actions whose outcome `watch` waits for; also decides the parent. */
  follows?: Action[];
  /** Keep the run open while it is active, even without a `watch`. */
  holds?: boolean;
  /** Not shown until `reveal()`; never, if it ends before. */
  hidden?: boolean;
  /** With `follows`: hidden until those actions are confirmed, through
   *  whatever carries them; never shown if they are not. */
  showWhenConfirmed?: boolean;
  /** It is about a simulation the command runs itself. */
  simulated?: boolean;
  fields?: [name: string, value: string][];
  links?: Record<string, string>;
  listed?: boolean;
  steps?: Step[];
}

/** An entry that is going on, for what changes it. */
export interface EntryHandle {
  readonly id: string;
  /** Aborted on cancel, on script failure and when the entry ends. */
  readonly signal: AbortSignal;
  readonly simulated: boolean;
  update(update: EntryUpdate): void;
  done(detail: string): void;
  fail(detail: string): void;
  /** Ends it without failing: what it followed was cancelled, or it
   *  stopped following. */
  stop(detail: string): void;
  reveal(): void;
  /** The actions it follows, when they were not known as it was opened.
   *  Call it before `watch`. */
  follow(actions: Action[]): void;
  /** Runs once `follows` settles. Holds the run in real execution. */
  watch(fn: (ctx: WatchContext) => Promise<void>): void;
  /** Calls `step` every `every` ms until it returns "stop" or the entry
   *  ends. A throwing step shows "Reconnecting…" and is tried again, with
   *  doubling waits up to `maxBackoff` (default 5 minutes). */
  poll(
    step: () => Promise<"continue" | "stop">,
    options: { every: number; maxBackoff?: number },
  ): Promise<void>;
}
