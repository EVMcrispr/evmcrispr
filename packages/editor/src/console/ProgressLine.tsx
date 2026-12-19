import { type Entry, progressAmount } from "@evmcrispr/sdk/host";
import { ArrowPathIcon } from "@heroicons/react/24/solid";
import { cn } from "../ui/cn";
import { PROSE } from "../ui/prose";

function percentOf({ amount }: Entry): number | undefined {
  if (!amount?.total) return undefined;
  return Math.min(100, Math.max(0, (amount.done / amount.total) * 100));
}

/** The arrow that turns while the work goes on; still when motion is
 *  reduced. On a layer of its own, like a live box's clock. */
function Spinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "block size-4 shrink-0 motion-safe:animate-spin motion-safe:will-change-transform",
        className,
      )}
    >
      <ArrowPathIcon className="block size-4 text-info" />
    </span>
  );
}

/** The last row of a console while a line is busy, with the amount done
 *  when the work reports one. */
export function ProgressLine({ entry }: { entry: Entry }) {
  const figure = entry.amount && progressAmount(entry.amount);
  const percent = percentOf(entry);
  return (
    <div
      role="status"
      aria-live="polite"
      data-progress
      className="flex w-full flex-col gap-1.5 border-2 border-info bg-surface-1 px-2.5 py-2 font-sans text-fg-muted"
    >
      <div className="flex items-start gap-2">
        <Spinner className="mt-0.5" />
        <span className={cn(PROSE, "min-w-0 flex-1 wrap-break-word")}>
          {entry.title}
        </span>
        {figure && (
          // Not read out: the bar says it, and it changes all the time.
          <span
            aria-hidden
            className="shrink-0 text-caption tabular-nums text-fg-faint"
          >
            {figure}
          </span>
        )}
      </div>
      {percent !== undefined && (
        <div
          className="h-1 w-full overflow-hidden bg-surface-active"
          role="progressbar"
          aria-label={entry.title}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(percent)}
        >
          <div
            className="h-full bg-info motion-safe:transition-[width]"
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
    </div>
  );
}

/** The same work in one line, for a folded run's footer: what it is busy
 *  with, and how far along when that is known. */
export function ProgressSummary({ entry }: { entry: Entry }) {
  const percent = percentOf(entry);
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <Spinner />
      <span className="min-w-0 truncate">{entry.title}</span>
      {percent !== undefined && (
        <span className="shrink-0 tabular-nums">{Math.round(percent)}%</span>
      )}
    </span>
  );
}
