/** How far along the work is; without `total` when nobody knows how much
 *  there is. `unit: "bytes"` reads as kB / MB, anything else is counted. */
export interface ProgressAmount {
  done: number;
  total?: number;
  unit?: "bytes";
}

/**
 * What a line is busy with right now: compiling, fetching, proving. Hosts
 * show it while the call that reports it runs; it is gone when the call
 * returns, and no console keeps it. Structured-cloneable.
 */
export interface Progress extends Partial<ProgressAmount> {
  text: string;
}

/**
 * Says what this command or helper call is busy with, in a few plain words
 * without a closing "…" ("Compiling with solc 0.8.30"). Calling it again
 * moves on to the next phase. The runtime clears it when the call returns
 * or throws; `null` clears it earlier, for a call that goes on with
 * something else.
 */
export type ProgressReporter = (
  text: string | null,
  amount?: ProgressAmount,
) => void;
