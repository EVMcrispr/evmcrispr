import type { Entry } from "../types";

/** An entry that ended, with what it said until then in its history. It
 *  waits for nothing any more, and the step it was at ended the way it
 *  did. */
export function endEntry(
  { eta: _, ...entry }: Entry,
  state: "done" | "failed" | "stopped",
  detail: string,
): Entry {
  const { history = [], steps } = entry;
  return {
    ...entry,
    state,
    ...(detail ? { detail } : {}),
    ...(entry.detail && entry.detail !== detail
      ? { history: [...history, entry.detail] }
      : {}),
    ...(state === "failed" ? { severity: "error" } : {}),
    ...(steps && state !== "done"
      ? {
          steps: steps.map((step) =>
            step.state === "active" ? { ...step, state } : step,
          ),
        }
      : {}),
  };
}
