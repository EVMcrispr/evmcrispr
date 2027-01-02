import type { Step } from "@evmcrispr/sdk";
import type { Entry, EntryState } from "@evmcrispr/sdk/host";
import {
  CheckCircleIcon,
  ClockIcon,
  ExclamationTriangleIcon,
  NoSymbolIcon,
  XCircleIcon,
} from "@heroicons/react/24/solid";
import { Fragment } from "react";
import { cn } from "../ui/cn";
import { HexText } from "../ui/HexChip";
import { PROSE } from "../ui/prose";
import { ConsoleMarkdown, httpsUrl } from "./ConsoleMarkdown";
import { countdownText, type Segment, segments, useNow } from "./countdown";
import { ExactBlock } from "./ExactBlock";

// A box is a framed block in the tone of its state, like a card of
// @repo/ui (which this package cannot import): going on, done, failed,
// stopped. Written out in full for Tailwind to find.
const frames: Record<EntryState, string> = {
  pending: "border-info bg-info-surface",
  active: "border-info bg-info-surface",
  done: "border-success bg-success-surface",
  failed: "border-danger bg-danger-surface",
  stopped: "border-edge bg-surface-2",
};

const icons: Record<EntryState, typeof ClockIcon> = {
  pending: ClockIcon,
  active: ClockIcon,
  done: CheckCircleIcon,
  failed: XCircleIcon,
  // ⊘: stopped (by the user, a failed script or on-chain), not an error.
  stopped: NoSymbolIcon,
};

const iconClass: Record<EntryState, string> = {
  pending: "text-info",
  active: "text-info",
  done: "text-success",
  failed: "text-danger",
  stopped: "text-fg-faint",
};

const stateLabel: Record<EntryState, string> = {
  pending: "Not started",
  active: "In progress",
  done: "Done",
  failed: "Failed",
  stopped: "Cancelled",
};

export interface EntryCardProps {
  entry: Entry;
  /** The entry is of a run this page made: its text is rendered as
   *  markdown and its links are shown (see `ConsoleProps.markdown`).
   *  Off unless asked for. */
  markdown?: boolean;
}

/** An entry as a box: title, live detail, progress and links. What the
 *  detail said before (`history`) is kept in the record, not shown. */
export function EntryCard({ entry, markdown = false }: EntryCardProps) {
  const warned = entry.state === "done" && entry.severity === "warning";
  const IconComp = warned ? ExclamationTriangleIcon : icons[entry.state];
  // A link is shown only for a run this page made, only to an `https:`
  // address, and with the site it leads to in sight.
  const links = markdown
    ? Object.entries(entry.links ?? {}).flatMap(([label, href]) => {
        const url = httpsUrl(href);
        return url ? [[label, url] as const] : [];
      })
    : [];

  return (
    <div
      className={cn(
        "w-full border-2 px-2.5 py-2 font-sans text-fg",
        // What only describes says nothing of how it went.
        entry.describes ? "border-edge bg-surface-2" : frames[entry.state],
      )}
      data-entry-id={entry.id}
      data-entry-state={entry.state}
    >
      <div className="flex items-start gap-2">
        {/* The wrapper turns, on a layer of its own (`will-change`).
            Turned directly, or without the layer, the clock circles a
            point about a pixel beside its middle whenever it sits on
            whole pixels: measured in Chrome, 2px of travel against
            0.07px. */}
        {!entry.describes && (
          <span
            className={cn(
              "mt-0.5 block size-4 shrink-0",
              isActive(entry) && "animate-spin will-change-transform",
            )}
          >
            <IconComp
              className={`block size-4 ${warned ? "text-warning" : iconClass[entry.state]}`}
              aria-label={
                warned ? "Done, with a warning" : stateLabel[entry.state]
              }
            />
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-head text-body font-bold wrap-break-word">
              {/* Text from outside is shown as the characters it is. */}
              {markdown ? <HexText>{entry.title}</HexText> : entry.title}
            </span>
            {entry.simulated && (
              <span className="rounded-(--radius) border-2 border-edge px-1.5 text-caption font-medium text-fg-muted">
                simulated
              </span>
            )}
          </div>
          {entry.detail && (
            <div className={PROSE}>
              <ConsoleMarkdown markdown={markdown} chips>
                {entry.detail}
              </ConsoleMarkdown>
            </div>
          )}
          {entry.fields?.length ? (
            <FieldList fields={entry.fields} chips={markdown} />
          ) : null}
          {entry.exact && <ExactBlock text={entry.exact} />}
          {entry.listed && entry.steps?.length ? (
            <StepList steps={entry.steps} chips={markdown} />
          ) : entry.steps?.length || entry.amount?.total ? (
            <EntryProgress entry={entry} linked={markdown} />
          ) : null}
          {links.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {links.map(([label, url]) => (
                <a
                  key={label}
                  href={url.href}
                  title={url.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-(--radius) border-2 border-edge bg-surface-1 px-2 py-0.5 text-caption font-medium text-primary no-underline hover:bg-surface-hover"
                >
                  {label} ↗ <span className="text-fg-faint">{url.host}</span>
                </a>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const isActive = ({ state }: Entry) => state === "active";

/** How many steps a list shows: the latest, and every earlier one
 *  that is not done. */
const LISTED_STEPS = 8;

/** Values with their names. They come from the script or the chain, so they are
 *  shown as the characters they are. */
function FieldList({
  fields,
  chips,
}: {
  fields: NonNullable<Entry["fields"]>;
  chips: boolean;
}) {
  return (
    <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 text-caption">
      {fields.map(([name, value], index) => (
        <Fragment key={index}>
          <dt className="m-0 text-fg-muted">{name}</dt>
          <dd className="m-0 wrap-anywhere text-fg">
            {chips ? <HexText>{value}</HexText> : value}
          </dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** Steps that say what they are, one per line with how each went. The script's
 *  own code is shown as it was written. */
function StepList({ steps, chips }: { steps: Step[]; chips: boolean }) {
  const listed = steps
    .map((step, index) => ({ step, index }))
    .filter(
      ({ step, index }) =>
        step.state !== "done" || index >= steps.length - LISTED_STEPS,
    );
  const earlier = steps.length - listed.length;
  return (
    <ol className="m-0 flex list-none flex-col gap-1 p-0">
      {earlier > 0 && (
        <li className="m-0 p-0 text-caption text-fg-muted">
          {earlier} earlier
        </li>
      )}
      {listed.map(({ step, index }) => {
        const how = step.state === "skipped" ? "stopped" : step.state;
        const StepIcon = icons[how];
        return (
          <li key={index} className="m-0 flex items-start gap-1.5 p-0">
            <StepIcon
              // A step whose turn never came is grey.
              className={`mt-0.5 block size-3.5 shrink-0 ${iconClass[how === "pending" ? "stopped" : how]}`}
              aria-label={stateLabel[how]}
            />
            {step.code ? (
              <code className="min-w-0 font-mono text-caption wrap-anywhere text-fg">
                {step.title}
              </code>
            ) : (
              <span className="min-w-0 text-caption wrap-anywhere text-fg">
                {chips ? <HexText>{step.title ?? ""}</HexText> : step.title}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** How far along an entry is: a segment per step, or one bar for an amount
 *  too large to count. Done steps are full (and linked, when the entry's
 *  links are shown), the running one fills faintly until it is done, and
 *  the time left ticks under the bar. */
function EntryProgress({ entry, linked }: { entry: Entry; linked: boolean }) {
  const eta = isActive(entry) ? entry.eta : undefined;
  const now = useNow(eta !== undefined);
  const { steps = [], amount } = entry;
  const done = amount
    ? amount.done
    : steps.filter((step) => step.state === "done").length;
  const total = amount ? amount.total! : steps.length;
  const percent = Math.min(100, Math.max(0, (done / total) * 100));
  const parts = segments({ steps, amount, eta }, now);
  return (
    <div className="flex flex-col gap-1">
      {parts ? (
        // Each segment has a taller hit area than the 6px bar it draws, so
        // a linked one is easy to click, hover and focus.
        <ol
          className="-my-2 flex w-full list-none gap-1 p-0"
          aria-label={`${done} of ${total} done`}
        >
          {parts.map((part, i) => (
            <li key={i} className="m-0 flex-1 p-0">
              <SegmentBar part={part} step={i + 1} linked={linked} />
            </li>
          ))}
        </ol>
      ) : (
        <div
          className="h-2 w-full overflow-hidden bg-surface-active"
          role="progressbar"
          aria-label={entry.title}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={done}
        >
          <div
            className="h-full bg-success transition-[width]"
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
      {eta && (
        <p
          role="timer"
          aria-live="off"
          className="m-0 self-end text-caption tabular-nums text-fg-muted"
        >
          {countdownText(eta, now)}
        </p>
      )}
    </div>
  );
}

/** One step of the bar: its drawn width is its elapsed time, solid once
 *  done and faint while open; missed steps are hatched. A done step with a
 *  page is a link to it. */
function SegmentBar({
  part,
  step,
  linked,
}: {
  part: Segment;
  step: number;
  linked: boolean;
}) {
  const bar = (
    <span
      className={`block h-2 overflow-hidden ${
        part.kind === "missed"
          ? "bg-[repeating-linear-gradient(135deg,var(--unverified)_0_2px,transparent_2px_5px)] opacity-80"
          : "bg-surface-active"
      }`}
    >
      {(part.kind === "done" || part.kind === "open") && (
        <span
          className={`block h-full motion-safe:transition-[width] motion-safe:duration-1000 motion-safe:ease-linear ${
            part.kind === "done" ? "bg-success" : "bg-success-line"
          }`}
          style={{ width: `${part.fill * 100}%` }}
        />
      )}
    </span>
  );
  const url = linked && part.kind === "done" ? httpsUrl(part.href) : null;
  if (url)
    return (
      <a
        href={url.href}
        title={url.href}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Segment ${step}`}
        className="block py-2 hover:brightness-125 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
      >
        {bar}
      </a>
    );
  return (
    <span className="block py-2">
      {bar}
      {part.kind === "missed" && (
        <span className="sr-only">Segment {step} expired</span>
      )}
    </span>
  );
}
