import type { Entry } from "@evmcrispr/sdk/host";
import { useEffect, useMemo, useRef } from "react";
import { PROSE } from "../ui/prose";
import { EntryCard } from "./EntryCard";
import { EntryLine, Line, LineText } from "./EntryLine";
import { type ConsoleItem, isLine } from "./entries";
import { PrintedReport } from "./PrintedReport";
import { ProgressLine } from "./ProgressLine";

export interface ConsoleProps {
  /** What was printed and the entries, in order (`consoleItems`). */
  items: ConsoleItem[];
  errors: string[];
  /** Shown when there is nothing to show yet. */
  placeholder?: string;
  /** Render the output as markdown (see `ConsoleMarkdown` for what that
   *  allows). Off unless asked for: output is shown as plain text. Ask for
   *  it only for a run this page made. An item marked `unverified` (from
   *  a console that arrived from outside) is plain text whatever this
   *  says, and its boxes show no link. */
  markdown?: boolean;
  /** Shows the first `head` and the last `tail` items, and every box
   *  wherever it is, with one line in place of each stretch left
   *  out: "… 480 more lines", which calls `onOpen` (the whole log is
   *  somewhere else). For a console that must stay short, with no scroll
   *  of its own. */
  fold?: { head: number; tail: number; onOpen: () => void };
  /** `false`: new output does not scroll anything into view. For a
   *  console inside something else that scrolls. */
  follow?: boolean;
  /** What the running line is busy with, drawn as the last row until the
   *  call that reports it returns. Never part of `items`: it is not
   *  kept. */
  busy?: Entry;
}

/** An item to draw, or the place of `folded` of them left out. */
type Shown =
  | { item: ConsoleItem; index: number }
  | { folded: number; index: number };

/** What a folded console draws: see `ConsoleProps.fold`. Folding only
 *  happens where it leaves out more than a line or two. */
function folded(items: ConsoleItem[], fold: ConsoleProps["fold"]): Shown[] {
  const all = items.map((item, index) => ({ item, index }));
  if (!fold || items.length <= fold.head + fold.tail + 2) return all;
  const shown: Shown[] = [];
  for (const each of all) {
    const { item, index } = each;
    const kept =
      index < fold.head ||
      index >= items.length - fold.tail ||
      (item.kind === "entry" && !isLine(item.entry));
    const last = shown.at(-1);
    if (kept) shown.push(each);
    else if (last && "folded" in last) last.folded += 1;
    else shown.push({ folded: 1, index });
  }
  return shown;
}

export function Console({
  items,
  errors,
  placeholder = "Console output will appear here during the run.",
  markdown = false,
  fold,
  follow = true,
  busy,
}: ConsoleProps) {
  const bottomRef = useRef<HTMLDivElement>(null);

  const hasContent =
    items.length > 0 || errors.length > 0 || busy !== undefined;

  // Follow new output, including entries that change in place (a new `items`
  // array on every change). `block: "nearest"` keeps the scroll inside the
  // console's own container — never the embedding page.
  // Progress appearing scrolls too; its amount moving does not.
  const isBusy = busy !== undefined;
  useEffect(() => {
    if (!follow) return;
    if (items.length === 0 && errors.length === 0 && !isBusy) return;
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [items, errors.length, follow, isBusy]);

  const shown = useMemo(() => folded(items, fold), [items, fold]);

  return (
    <div
      className={
        fold
          ? "flex flex-col gap-2 px-4 py-3"
          : "flex h-full flex-col gap-2 overflow-y-auto px-4 py-3"
      }
    >
      {!hasContent && (
        <p className="m-0 p-3 font-sans text-body text-fg-faint">
          {placeholder}
        </p>
      )}
      {shown.map((each) => {
        if ("folded" in each)
          return (
            <button
              key={`fold-${each.index}`}
              type="button"
              onClick={fold?.onOpen}
              className="cursor-pointer self-center rounded-(--radius) border-0 bg-transparent px-2 py-0.5 font-sans text-caption text-primary outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              … {each.folded} more {each.folded === 1 ? "line" : "lines"}
            </button>
          );
        const { item, index } = each;
        // Decided from the item itself: no caller can ask for more.
        const rich = markdown && !item.unverified;
        if (item.kind === "output")
          return rich && /^\{\s*["}]/.test(item.text) ? (
            <PrintedReport key={index} text={item.text} />
          ) : (
            <Line key={index}>
              <LineText markdown={rich}>{item.text}</LineText>
            </Line>
          );
        const { entry } = item;
        return isLine(entry) ? (
          <EntryLine key={entry.id} entry={entry} markdown={rich} />
        ) : (
          <EntryCard key={entry.id} entry={entry} markdown={rich} />
        );
      })}
      {errors.map((e, i) => (
        <Line key={`err-${i}`} severity="error">
          <div className={PROSE}>{e}</div>
        </Line>
      ))}
      {busy && <ProgressLine entry={busy} />}
      <div ref={bottomRef} />
    </div>
  );
}
