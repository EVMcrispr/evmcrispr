import type { Entry, Severity } from "@evmcrispr/sdk/host";
import {
  ExclamationTriangleIcon,
  XCircleIcon,
} from "@heroicons/react/24/solid";
import type { ReactNode } from "react";
import { cn } from "../ui/cn";
import { PROSE } from "../ui/prose";
import { ConsoleMarkdown } from "./ConsoleMarkdown";
import { ExactBlock } from "./ExactBlock";

// A line is a framed block like a box (see EntryCard). A plain one has no
// colour and no icon. Written out in full for Tailwind to find.
const frames: Record<Severity, string> = {
  info: "border-edge bg-surface-2",
  warning: "border-warning bg-warning-surface",
  error: "border-danger bg-danger-surface",
};

/** One framed line of output, in the tone of its severity. */
export function Line({
  severity = "info",
  children,
}: {
  severity?: Severity;
  children: ReactNode;
}) {
  return (
    <div
      data-line-status={severity}
      className={cn(
        "flex w-full items-start gap-2 border-2 px-2.5 py-2 font-sans text-fg",
        frames[severity],
      )}
    >
      {severity === "warning" && (
        <ExclamationTriangleIcon
          className="mt-0.5 size-4 shrink-0 text-warning"
          aria-label="Warning"
        />
      )}
      {severity === "error" && (
        <XCircleIcon
          className="mt-0.5 size-4 shrink-0 text-danger"
          aria-label="Failed"
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-2">{children}</div>
    </div>
  );
}

/** Text of a line, as markdown when its run was made by this page. */
export function LineText({
  markdown,
  chips,
  children,
}: {
  markdown: boolean;
  /** Addresses and hashes are short, with a button that copies them. */
  chips?: boolean;
  children: string;
}) {
  return (
    <div className={PROSE}>
      <ConsoleMarkdown markdown={markdown} chips={chips}>
        {children}
      </ConsoleMarkdown>
    </div>
  );
}

/** An entry that is only its text (`isLine`), and the exact text under it
 *  when it has one. */
export function EntryLine({
  entry,
  markdown,
}: {
  entry: Entry;
  markdown: boolean;
}) {
  return (
    <Line severity={entry.severity}>
      <LineText markdown={markdown} chips>
        {entry.title}
      </LineText>
      {entry.exact && <ExactBlock text={entry.exact} />}
    </Line>
  );
}
