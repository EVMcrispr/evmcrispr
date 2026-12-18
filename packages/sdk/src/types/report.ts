import type { Words } from "../utils/words";
import type { EntryHandle, EntryOptions } from "./entries";
import type { ProgressAmount } from "./progress";
import type { Task, TaskOptions } from "./task";

/**
 * A literal string. A text put together from somewhere (`string`, or a
 * template with one) does not fit, as nothing cleaned it: write it with
 * `words`. Take it as `<T extends string>(text: Words | Said<T>)`.
 */
// A `string`, also inside a template, makes a pattern key, which {} fits.
// biome-ignore lint/complexity/noBannedTypes: what any pattern key fits.
export type Said<T extends string> = {} extends Record<T, 1> ? never : T;

/** Says what one call does: where a command or a helper puts anything the
 *  user should see besides its result. */
export interface Report {
  /** Something that is final as it is said. */
  note<T extends string>(text: Words | Said<T>): void;
  /** The same, when the user may have to act on it. */
  warn<T extends string>(text: Words | Said<T>): void;
  /** A title and, under it, a text to be read or copied to the letter (a
   *  signed JSON, a message about to be signed): nothing shortens it or
   *  cleans it. */
  exact<T extends string>(title: Words | Said<T>, text: string): void;
  /** What this call is busy with, in a few words without a closing "…"
   *  ("Compiling with solc 0.8.30"), and how far along it is. It is shown
   *  while the call runs, or until `null`. Nothing keeps it. */
  busy<T extends string>(
    text: Words | Said<T> | null,
    amount?: ProgressAmount,
  ): void;
}

export interface CommandReport extends Report {
  /** What the command does, when someone will ask how it ended: its
   *  transactions, its wallet requests, its slow work, what it waits for.
   *  The title is in the imperative: "Swap 100 USDC → WETH". Return it when
   *  it has transactions or a wait. */
  task<T extends string>(title: Words | Said<T>, options?: TaskOptions): Task;
  /** An entry the command draws and ends by itself, for the few that no
   *  task can say (a TWAP's parts). */
  entry(options: EntryOptions): EntryHandle;
  /** Inside `sim:fork`: what is not on chain must not be done for real. */
  readonly simulation: boolean;
}
