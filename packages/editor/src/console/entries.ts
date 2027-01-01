import type { Step } from "@evmcrispr/sdk";
import {
  type Entry,
  type EntryState,
  endEntry,
  type ProgressAmount,
  type Severity,
} from "@evmcrispr/sdk/host";

/** What a console shows, in order: a text the script printed, or an entry.
 *  `unverified`: it is of a console that arrived from outside (see
 *  `parseConsole`). Whoever draws it shows its text as text. */
export type ConsoleItem =
  | { kind: "output"; text: string; unverified?: true }
  | { kind: "entry"; entry: Entry; unverified?: true };

type Item = { kind: "output"; text: string } | { kind: "entry"; id: string };

export interface ConsoleState {
  /** The shape of this state: one saved in another is not read. */
  version: 2;
  items: Item[];
  entries: Record<string, Entry>;
  /** How many entries are going on. */
  live: number;
  /** `consoleSize` of this state, kept as it changes. */
  size?: number;
  /** How many of the oldest items were let go to stay within
   *  `CONSOLE_LIMITS.total`. */
  dropped?: number;
  /** The state arrived from outside this browser: set by `parseConsole`
   *  and by nothing else, and carried by every item read from it. */
  unverified?: true;
}

export type ConsoleEvent =
  | { kind: "output"; text: string }
  | { kind: "entry"; entry: Entry }
  /** The run died without ending its entries (e.g. its worker was killed):
   *  every one still going on ends stopped with `detail`. */
  | { kind: "end-live"; detail: string };

export const emptyConsole: ConsoleState = {
  version: 2,
  items: [],
  entries: {},
  live: 0,
};

/** A console as this browser saved it; empty when it was saved in a shape
 *  that is no longer read. */
export const storedConsole = (raw: unknown): ConsoleState =>
  (raw as ConsoleState | undefined)?.version === 2
    ? (raw as ConsoleState)
    : emptyConsole;

const isLive = ({ state }: Entry) => state === "active" || state === "pending";

/** An entry that is over and has nothing but its text: drawn as a line,
 *  where any other is a box. */
export const isLine = (entry: Entry): boolean =>
  !isLive(entry) &&
  !entry.detail &&
  !entry.history?.length &&
  !entry.steps?.length &&
  !entry.amount &&
  !entry.fields?.length &&
  !Object.keys(entry.links ?? {}).length;

/**
 * What a console may hold. A console is a record that is written to
 * storage as it grows and can be printed to in a loop, so its size is the
 * total of every character it keeps, and that total is what is capped:
 * where it grows for a console of this page (`reduceConsole` lets the
 * oldest entries go), and outright for one from outside (`parseConsole`
 * refuses it).
 */
export const CONSOLE_LIMITS = {
  /** Characters of all it keeps, together (`consoleSize`). */
  total: 1_000_000,
  /** Characters of one entry: its title, detail, history, links. */
  entry: 200_000,
  /** Characters of a printed text, of a line's title and its exact text,
   *  of a box's detail, of one of its earlier ones. */
  line: 20_000,
  /** Characters of a box's title, of a step's. */
  title: 500,
  history: 200,
  steps: 200,
  fields: 200,
  links: 20,
  /** Characters of a link's address. */
  href: 2_000,
  items: 5_000,
} as const;

const sum = (texts: readonly string[]) =>
  texts.reduce((total, text) => total + text.length, 0);

function entrySize(entry: Entry): number {
  const { eta, steps = [] } = entry;
  return (
    entry.id.length +
    (entry.parent?.length ?? 0) +
    entry.title.length +
    (entry.detail?.length ?? 0) +
    (entry.exact?.length ?? 0) +
    sum(entry.history ?? []) +
    sum(Object.entries(entry.links ?? {}).flat()) +
    sum((entry.fields ?? []).flat()) +
    sum(steps.map((step) => step.href ?? "")) +
    sum(steps.map((step) => step.title ?? "")) +
    steps.length +
    (eta ? eta.label.length + (eta.due?.length ?? 0) : 0)
  );
}

/** Everything a console state keeps, in characters (a step counts one). */
export function consoleSize(state: ConsoleState): number {
  return (
    sum(state.items.map((item) => (item.kind === "output" ? item.text : ""))) +
    Object.values(state.entries).reduce(
      (total, entry) => total + entrySize(entry),
      0,
    )
  );
}

const CUT = "… cut";
const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}${CUT}` : text;

/** An entry as a console of this page keeps it: every part of it within
 *  its limit, the latest of its history kept when there is too much. */
function bound(entry: Entry): Entry {
  const { detail, exact, fields, history, links, steps } = entry;
  const bounded: Entry = {
    ...entry,
    title: cut(
      entry.title,
      isLine(entry) ? CONSOLE_LIMITS.line : CONSOLE_LIMITS.title,
    ),
    ...(detail ? { detail: cut(detail, CONSOLE_LIMITS.line) } : {}),
    ...(exact ? { exact: cut(exact, CONSOLE_LIMITS.line) } : {}),
    ...(history
      ? {
          history: history
            .slice(-CONSOLE_LIMITS.history)
            .map((line) => cut(line, CONSOLE_LIMITS.line)),
        }
      : {}),
    ...(fields
      ? {
          fields: fields
            .slice(0, CONSOLE_LIMITS.fields)
            .map(([name, value]): [string, string] => [
              cut(name, CONSOLE_LIMITS.title),
              cut(value, CONSOLE_LIMITS.line),
            ]),
        }
      : {}),
    ...(links
      ? {
          links: Object.fromEntries(
            Object.entries(links)
              .filter(([, href]) => href.length <= CONSOLE_LIMITS.href)
              .slice(0, CONSOLE_LIMITS.links)
              .map(([label, href]) => [cut(label, CONSOLE_LIMITS.title), href]),
          ),
        }
      : {}),
    ...(steps
      ? {
          steps: steps
            .slice(0, CONSOLE_LIMITS.steps)
            .map(({ href, title, ...step }) => ({
              ...step,
              ...(href && href.length <= CONSOLE_LIMITS.href ? { href } : {}),
              ...(title ? { title: cut(title, CONSOLE_LIMITS.title) } : {}),
            })),
        }
      : {}),
  };
  const kept = bounded.history ?? [];
  let size = entrySize(bounded);
  let from = 0;
  while (size > CONSOLE_LIMITS.entry && from < kept.length)
    size -= kept[from++].length;
  return from ? { ...bounded, history: kept.slice(from) } : bounded;
}

const liveIn = (entries: Record<string, Entry>) =>
  Object.values(entries).filter(isLive).length;

/** Lets the oldest items go until the state is within the total: what was
 *  printed and what is over first, anything after that. */
function withinTotal(state: ConsoleState, size: number): ConsoleState {
  if (
    size <= CONSOLE_LIMITS.total &&
    state.items.length <= CONSOLE_LIMITS.items
  )
    return { ...state, size };
  const entries = { ...state.entries };
  const gone = new Set<number>();
  const over = () =>
    size > CONSOLE_LIMITS.total ||
    state.items.length - gone.size > CONSOLE_LIMITS.items;
  for (const sparing of [true, false]) {
    for (let i = 0; i < state.items.length - 1 && over(); i++) {
      const item = state.items[i];
      if (gone.has(i)) continue;
      if (item.kind === "output") size -= item.text.length;
      else if (sparing && isLive(entries[item.id])) continue;
      else {
        size -= entrySize(entries[item.id]);
        delete entries[item.id];
      }
      gone.add(i);
    }
  }
  return {
    ...state,
    items: state.items.filter((_, i) => !gone.has(i)),
    entries,
    live: liveIn(entries),
    size,
    dropped: (state.dropped ?? 0) + gone.size,
  };
}

/** The state stays within `CONSOLE_LIMITS` whatever is fed to it. An entry
 *  that is not `permanent` is not kept. */
export function reduceConsole(
  state: ConsoleState,
  event: ConsoleEvent,
): ConsoleState {
  const size = state.size ?? consoleSize(state);
  if (event.kind === "output") {
    const text = cut(event.text, CONSOLE_LIMITS.line);
    return withinTotal(
      { ...state, items: [...state.items, { kind: "output", text }] },
      size + text.length,
    );
  }
  if (event.kind === "end-live") {
    if (state.live === 0) return state;
    const entries = Object.fromEntries(
      Object.entries(state.entries).map(([id, entry]) => [
        id,
        isLive(entry) ? bound(endEntry(entry, "stopped", event.detail)) : entry,
      ]),
    );
    const next = { ...state, entries, live: 0 };
    return withinTotal(next, consoleSize(next));
  }
  if (!event.entry.permanent) return state;
  const entry = bound(event.entry);
  const known = Object.hasOwn(state.entries, entry.id)
    ? state.entries[entry.id]
    : undefined;
  const entries = { ...state.entries, [entry.id]: entry };
  const items = known
    ? state.items
    : [...state.items, { kind: "entry" as const, id: entry.id }];
  return withinTotal(
    { ...state, items, entries, live: liveIn(entries) },
    size - (known ? entrySize(known) : 0) + entrySize(entry),
  );
}

/** Items in the order they first appeared, after a line that says so when
 *  earlier ones were let go. An entry's `parent` (the transaction or
 *  proposal carrying it) decides which one ends after which, and is not
 *  shown. */
export function consoleItems(state: ConsoleState): ConsoleItem[] {
  const mark = state.unverified ? ({ unverified: true } as const) : {};
  const items = state.items.map(
    (item): ConsoleItem =>
      item.kind === "output"
        ? { ...item, ...mark }
        : { kind: "entry", entry: state.entries[item.id], ...mark },
  );
  return state.dropped
    ? [
        {
          kind: "output",
          text: `Earlier output dropped (${state.dropped} ${state.dropped === 1 ? "entry" : "entries"}): the console keeps the latest.`,
          ...mark,
        },
        ...items,
      ]
    : items;
}

const ENTRY_STATES: readonly EntryState[] = [
  "pending",
  "active",
  "done",
  "failed",
  "stopped",
];
const STEP_STATES: readonly Step["state"][] = [...ENTRY_STATES, "skipped"];
const SEVERITIES: readonly Severity[] = ["info", "warning", "error"];

/**
 * A console state that was not made by this page: the one in a run record
 * that arrived from outside (an export). It is checked field by field and
 * rebuilt from the fields known here; one of another version is empty.
 * Throws when it is not a console state, or holds more than
 * `CONSOLE_LIMITS` allows: each count is checked before what it counts is
 * read, and the total as it accumulates. What comes back is a record of
 * something that happened elsewhere and that nobody here follows, so:
 *  - nothing in it is going on: every entry that was ends stopped with
 *    `detail`;
 *  - it holds no link (`links`, a step's `href`): where one led is the
 *    export's word;
 *  - nothing in it ticks (`eta`).
 * The state is marked `unverified`, and so is every item read from it: its
 * text is someone else's, and is shown as text.
 */
export function parseConsole(raw: unknown, detail: string): ConsoleState {
  const fail = (): never => {
    throw new Error("Not a console state");
  };
  type Raw = Record<string, unknown>;
  const record = (x: unknown): Raw =>
    typeof x === "object" && x !== null && !Array.isArray(x)
      ? (x as Raw)
      : fail();
  const list = (x: unknown, max: number): unknown[] =>
    Array.isArray(x) && x.length <= max ? x : fail();
  const one = <T>(x: unknown, of: readonly T[]): T =>
    of.includes(x as T) ? (x as T) : fail();
  let kept = 0;
  /** A text of this page may carry the mark of its cut. */
  const text = (x: unknown, max: number): string => {
    if (typeof x !== "string" || x.length > max + CUT.length) return fail();
    kept += x.length;
    return kept > CONSOLE_LIMITS.total ? fail() : x;
  };
  const maybe = <T>(x: unknown, read: (x: unknown) => T): T | undefined =>
    x === undefined ? undefined : read(x);
  const flag = (x: unknown): boolean => (typeof x === "boolean" ? x : fail());
  /** Only the fields that are there. */
  const defined = <T extends object>(fields: T): T =>
    Object.fromEntries(
      Object.entries(fields).filter(([, value]) => value !== undefined),
    ) as T;

  const amount = (x: unknown): ProgressAmount => {
    const a = record(x);
    const count = (n: unknown): number =>
      typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : fail();
    return defined({
      done: count(a.done),
      total: maybe(a.total, count),
      unit: maybe(a.unit, (unit) => one(unit, ["bytes"] as const)),
    });
  };
  const step = (x: unknown): Step => {
    const { state, title, code } = record(x);
    return defined({
      state: one(state, STEP_STATES),
      title: maybe(title, (t) => text(t, CONSOLE_LIMITS.title)),
      code: maybe(code, flag),
    });
  };
  const field = (x: unknown): [string, string] => {
    const [name, value] = list(x, 2);
    return [text(name, CONSOLE_LIMITS.title), text(value, CONSOLE_LIMITS.line)];
  };
  const entry = (id: string, x: unknown): Entry => {
    const e = record(x);
    if (e.id !== id || e.permanent !== true) fail();
    const before = kept;
    const line = (t: unknown) => text(t, CONSOLE_LIMITS.line);
    const { title, ...checked } = defined({
      id: text(id, CONSOLE_LIMITS.title),
      parent: maybe(e.parent, (p) => text(p, CONSOLE_LIMITS.title)),
      title: line(e.title),
      detail: maybe(e.detail, line),
      history: maybe(e.history, (h) =>
        list(h, CONSOLE_LIMITS.history).map(line),
      ),
      exact: maybe(e.exact, line),
      state: one(e.state, ENTRY_STATES),
      severity: one(e.severity, SEVERITIES),
      permanent: true,
      amount: maybe(e.amount, amount),
      steps: maybe(e.steps, (s) => list(s, CONSOLE_LIMITS.steps).map(step)),
      listed: maybe(e.listed, flag),
      fields: maybe(e.fields, (f) => list(f, CONSOLE_LIMITS.fields).map(field)),
      describes: maybe(e.describes, flag),
      simulated: maybe(e.simulated, flag),
    });
    if (
      title.length > CONSOLE_LIMITS.title + CUT.length &&
      !isLine({ title, ...checked })
    )
      fail();
    return kept - before > CONSOLE_LIMITS.entry
      ? fail()
      : { title, ...checked };
  };

  const state = record(raw);
  if (state.version !== 2)
    return { ...emptyConsole, size: 0, unverified: true };
  const named = Object.entries(record(state.entries));
  if (named.length > CONSOLE_LIMITS.items) fail();
  // A map with no prototype: an entry is found only if the state holds it.
  const entries: Record<string, Entry> = Object.create(null);
  for (const [id, x] of named) entries[id] = entry(id, x);
  const items = list(state.items, CONSOLE_LIMITS.items).map((x): Item => {
    const item = record(x);
    if (item.kind === "output")
      return { kind: "output", text: text(item.text, CONSOLE_LIMITS.line) };
    if (
      item.kind !== "entry" ||
      typeof item.id !== "string" ||
      !Object.hasOwn(entries, item.id)
    )
      return fail();
    return { kind: "entry", id: item.id };
  });
  const ended = reduceConsole(
    { version: 2, items, entries: { ...entries }, live: liveIn(entries) },
    { kind: "end-live", detail },
  );
  return { ...ended, size: consoleSize(ended), unverified: true };
}
