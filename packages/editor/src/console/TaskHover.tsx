import { taskCommandAt } from "@evmcrispr/core";
import type { Entry } from "@evmcrispr/sdk/host";
import { ChevronLeftIcon, ChevronRightIcon } from "@heroicons/react/24/solid";
import { cn } from "../ui/cn";
import { EntryCard } from "./EntryCard";

/** The run whose boxes the hovers of a script show. */
export interface ShownRun {
  /** The text that ran: the hovers of any other show nothing. */
  script: string;
  /** Its boxes, in the order they started. */
  entries: readonly Entry[];
  /** When it ended; absent while it goes on. */
  endedAt?: number;
  mode?: "real" | "simulated";
  /** It was made by this page (see `EntryCardProps.markdown`). */
  markdown?: boolean;
}

/** The boxes of the task that is pointed at in `script`. */
export function tasksAt(
  run: ShownRun | undefined,
  script: string,
  position: { line: number; col: number },
): Entry[] {
  if (!run || run.script !== script) return [];
  const place = taskCommandAt(script, position);
  if (!place) return [];
  return run.entries.filter(
    ({ of }) => of?.line === place.line && of.col === place.col,
  );
}

interface TaskHoverProps {
  run: ShownRun;
  entries: readonly Entry[];
  /** The one shown: the last one until another is chosen. */
  selected?: string;
  onSelect(id: string): void;
  /** It is part of another card, which has the frame. */
  inside?: boolean;
}

const MODES = { real: "Run", simulated: "Simulated run" };

/** One box of a task, with the others that its command made. */
export function TaskHover({
  run,
  entries,
  selected,
  onSelect,
  inside,
}: TaskHoverProps) {
  const found = entries.findIndex(({ id }) => id === selected);
  const at = found === -1 ? entries.length - 1 : found;
  const entry = entries[at];
  if (!entry) return null;
  const step = (by: number, name: string, Icon: typeof ChevronLeftIcon) => {
    const to = entries[at + by];
    return (
      <button
        type="button"
        aria-label={name}
        title={name}
        disabled={!to}
        onClick={() => to && onSelect(to.id)}
        className="cursor-pointer p-1 text-fg-muted hover:text-fg disabled:cursor-default disabled:opacity-40"
      >
        <Icon className="block size-4" />
      </button>
    );
  };
  return (
    <div
      className={cn(
        "flex flex-col gap-1 font-sans text-fg",
        !inside &&
          "max-h-80 w-96 max-w-[90vw] overflow-y-auto border-2 border-edge bg-surface-1 p-1.5",
      )}
    >
      <EntryCard entry={entry} markdown={run.markdown} />
      {(entries.length > 1 || run.endedAt !== undefined) && (
        <div className="flex items-center justify-between px-1 text-caption text-fg-muted">
          <span>
            {run.endedAt !== undefined &&
              `${MODES[run.mode ?? "real"]}, ended ${new Date(run.endedAt).toLocaleString()}`}
          </span>
          {entries.length > 1 && (
            <span className="flex items-center gap-1">
              {step(-1, "Previous", ChevronLeftIcon)}
              <span aria-live="off">{`${at + 1} of ${entries.length}`}</span>
              {step(1, "Next", ChevronRightIcon)}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
