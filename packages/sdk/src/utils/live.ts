import { ErrorException } from "../errors";
import type { Module } from "../Module";

/**
 * Called right before something that the real world sees and no fork can
 * undo: a transaction signed with a key of the command's own, a write to a
 * service. Only a live run may do it. Preparing a script, simulating it and
 * completing it in the editor may not, and a cancelled run does nothing else.
 *
 * `does` names it, to start a sentence with ("Sending from the faucet"), and
 * `instead` says what else the script can do. What asks the wallet needs no
 * call: the task that asks is refused without one.
 */
export function requireLive(
  module: { context?: Module["context"] },
  does: string,
  instead?: string,
): void {
  // Some callers are tested with a module that has no run around it.
  const { signal, preview, simulated, dryRun } = module.context ?? {};
  if (signal?.aborted) throw new ErrorException("Execution cancelled");
  const run = preview
    ? "the script is only being edited"
    : simulated
      ? "this is a simulation"
      : dryRun
        ? "this is a dry run"
        : undefined;
  if (run)
    throw new ErrorException(
      `${does} needs a live run, and ${run}${instead ? `. ${instead}` : ""}`,
    );
}
