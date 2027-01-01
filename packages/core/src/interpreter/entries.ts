import type { EntryHandle, WatchContext } from "@evmcrispr/sdk";
import { ErrorException, outsideText } from "@evmcrispr/sdk";
import type {
  Entry,
  EntryOptions,
  EntryUpdate,
  Progress,
  ProgressReporter,
  Severity,
} from "@evmcrispr/sdk/host";
import { endEntry } from "@evmcrispr/sdk/host";
import type { CallDetails } from "../clear-signing/details";
import type { OutcomeRegistry } from "./outcomes";

interface RegistryInput {
  outcomes: OutcomeRegistry;
  emit(entry: Entry): void;
  sleep?(ms: number, signal: AbortSignal): Promise<void>;
  /** Whether the run was cancelled: a watch then never starts, and its
   *  entry waits for the run to end it as stopped. */
  aborted?(): boolean;
  /** Before each reading of a poll. `background`: the script goes on
   *  meanwhile. */
  onPoll?(background: boolean): void;
}

type OpenOptions = EntryOptions & {
  simulated: boolean;
  realRun: () => boolean;
};

type EndState = "done" | "failed" | "stopped";

/** An entry that was opened, with what decides how it goes on. */
interface Open {
  entry: Entry;
  options: OpenOptions;
  controller: AbortController;
  holds: boolean;
  watching?: boolean;
  /** Its followed actions confirmed and its watch runs (e.g. a TWAP
   *  polling its order): what it follows exists whatever the script does. */
  following?: boolean;
  /** Opened `hidden` and not revealed yet: nothing is published. */
  hidden: boolean;
}

/** What one command or helper call says it is busy with. */
interface Call {
  progress: Progress | null;
}

/** Amounts move fast (bytes): at most about ten a second reach the host. */
const BUSY_EVERY_MS = 100;

const sameProgress = (a: Progress | null, b: Progress | null) =>
  a === b ||
  (a !== null &&
    a.text === b?.text &&
    a.done === b.done &&
    a.total === b.total);

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

const abortableSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    // Remove the listener when the timer fires: a long poll reuses one
    // signal and would otherwise pile up a closure per iteration.
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });

/** Shown only once its followed actions are confirmed (and so after the
 *  entry of whatever carries them); never, if they are not. */
const showWhenConfirmed = (options: EntryOptions) =>
  options.showWhenConfirmed === true && (options.follows?.length ?? 0) > 0;

const DEFAULT_MAX_BACKOFF = 5 * 60_000;

/** An entry the run stopped following: its own work was not cancelled (a
 *  Safe proposal or a TWAP order still exists). */
export const STOPPED_FOLLOWING = "Stopped following";

/**
 * The entries of one run: what each says, how it ends, what it follows and
 * whether it holds the run open. What the calls are busy with is one
 * transient entry: every command and helper call has its own place in it,
 * which ends with the call, so nothing stays behind; when several are busy
 * (a helper inside a command, calls side by side) the host is shown the one
 * that spoke last.
 */
export class EntryRegistry {
  #input: RegistryInput;
  #opened = new Map<string, Open>();
  /** Ids stay unique across runs feeding one console. */
  #prefix = crypto.randomUUID().slice(0, 8);
  #next = 0;
  #changed: (() => void)[] = [];

  /** The busy calls, the one that spoke last at the end. */
  #busy: Call[] = [];
  #busyShown: Progress | null = null;
  #busyShownAt = 0;
  #busyTimer: ReturnType<typeof setTimeout> | undefined;
  #closed = false;

  /** The last line said while one before it still reads its words. */
  #saying: Promise<void> | undefined;

  constructor(input: RegistryInput) {
    this.#input = input;
    input.outcomes.onChange(() => this.#reparent());
  }

  liveCount(): number {
    return this.#live().length;
  }

  open(options: OpenOptions): EntryHandle {
    const id = this.#id();
    const parent =
      options.follows && this.#input.outcomes.parentBox(options.follows);
    const open: Open = {
      entry: {
        id,
        ...(parent ? { parent } : {}),
        ...(options.of ? { of: options.of } : {}),
        title: options.title,
        ...(options.detail ? { detail: options.detail } : {}),
        state: "active",
        severity: "info",
        permanent: true,
        ...(options.fields?.length ? { fields: options.fields } : {}),
        ...(options.links ? { links: options.links } : {}),
        ...(options.steps ? { steps: options.steps } : {}),
        ...(options.listed ? { listed: true } : {}),
        simulated: options.simulated,
      },
      options,
      controller: new AbortController(),
      holds: !options.simulated && options.holds === true,
      hidden: options.hidden === true || showWhenConfirmed(options),
    };
    this.#opened.set(id, open);
    this.#publish(open);
    if (showWhenConfirmed(options) && options.follows)
      void this.#input.outcomes.outcomeOf(options.follows).then((outcome) => {
        if (outcome.kind === "confirmed") this.#reveal(open);
      });
    return {
      id,
      signal: open.controller.signal,
      simulated: options.simulated,
      update: (update) => this.#update(open, update),
      done: (detail) => this.#end(open, "done", detail),
      fail: (detail) => this.#end(open, "failed", detail),
      stop: (detail) => this.#end(open, "stopped", detail),
      reveal: () => this.#reveal(open),
      follow: (actions) => {
        open.options = { ...open.options, follows: actions };
        this.#reparent();
      },
      watch: (fn) => {
        if (!options.simulated && options.realRun()) open.holds = true;
        // Without a followed action the first poll can start synchronously.
        open.watching = true;
        void this.#runWatch(open, fn);
      },
      poll: (step, pollOptions) => this.#poll(open, step, pollOptions),
    };
  }

  /** Says something that is over as it is said. */
  line(
    title: string,
    { severity = "info", exact }: { severity?: Severity; exact?: string } = {},
  ): void {
    this.#input.emit({
      id: this.#id(),
      title,
      state: severity === "error" ? "failed" : "done",
      severity,
      permanent: true,
      ...(exact ? { exact } : {}),
    });
  }

  /** Says what a transaction does, in a box that has no state. */
  describe({ title, detail, fields }: CallDetails): void {
    this.#input.emit({
      id: this.#id(),
      title,
      ...(detail ? { detail } : {}),
      ...(fields.length ? { fields } : {}),
      state: "done",
      severity: "info",
      permanent: true,
      describes: true,
    });
  }

  /** A line whose words may still have to be read: the lines said after it
   *  wait for it, so they come in the order they were said. */
  say(
    title: string | Promise<string>,
    options?: { severity?: Severity; exact?: string },
  ): void {
    if (typeof title === "string" && !this.#saying) {
      this.line(title, options);
      return;
    }
    const said = Promise.all([title, this.#saying]).then(([text]) => {
      if (this.#saying === said) this.#saying = undefined;
      if (!this.#closed) this.line(text, options);
    });
    this.#saying = said;
  }

  /** Resolves once everything said so far was shown. */
  async said(): Promise<void> {
    if (!this.#input.aborted?.()) await this.#saying;
  }

  /** Runs one call with its own reporter, and forgets what it was busy with
   *  when it is over. What it reports after that goes nowhere. What it said
   *  is shown before what comes next. */
  async during<T>(run: (busy: ProgressReporter) => Promise<T>): Promise<T> {
    const call: Call = { progress: null };
    let over = false;
    try {
      return await run((text, amount) => {
        if (!over)
          this.#sayBusy(call, text === null ? null : { text, ...amount });
      });
    } finally {
      over = true;
      this.#sayBusy(call, null);
      await this.said();
    }
  }

  /** The run is over: nothing is busy, and nobody is listened to any more. */
  close(): void {
    this.#busy = [];
    this.#updateBusy();
    this.#closed = true;
  }

  /** Resolves once no entry that holds the run is going on. On abort, ends
   *  those going on as stopped and rejects with "Execution cancelled". */
  waitForHolding(signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const detach = () => {
        this.#changed = this.#changed.filter((c) => c !== check);
        signal?.removeEventListener("abort", onAbort);
      };
      const check = () => {
        const holding = this.#live().some(
          (open) => open.holds && open.options.realRun(),
        );
        if (!holding) {
          detach();
          resolve();
        }
      };
      // Detach before ending entries: ending publishes, which would run
      // `check` and resolve before the rejection.
      const onAbort = () => {
        detach();
        reject(new ErrorException("Execution cancelled"));
        this.endLive("stopped", () => STOPPED_FOLLOWING);
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
      this.#changed.push(check);
      check();
    });
  }

  endLive(state: EndState, detail: (entry: Entry) => string): void {
    for (const open of this.#live()) this.#end(open, state, detail(open.entry));
  }

  /** The script failed: entries whose own work already succeeded (a posted
   *  proposal, a registered order being followed) end stopped, since what
   *  they follow still exists; the rest fail with the error. */
  stopOnFailure(message: string): void {
    for (const open of this.#live()) {
      const succeeded =
        open.following || (open.options.holds && !open.options.follows);
      if (succeeded)
        this.#end(open, "stopped", `${STOPPED_FOLLOWING}: the script failed`);
      else
        this.#end(
          open,
          "failed",
          `Script stopped: ${outsideText(message, 500)}`,
        );
    }
  }

  /** A simulation starts: gives what ends the simulated entries opened in
   *  it once it is over, after a tick so watches see the outcomes that just
   *  settled. Those of a simulation around it go on. */
  simulationBoxes(): (detail: string) => Promise<void> {
    const around = new Set(this.#live());
    return async (detail) => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      for (const open of this.#live())
        if (open.entry.simulated && !around.has(open))
          this.#end(open, "done", detail);
    };
  }

  #id(): string {
    return `entry-${this.#prefix}-${++this.#next}`;
  }

  #live(): Open[] {
    return [...this.#opened.values()].filter(
      ({ entry }) => entry.state === "active",
    );
  }

  #reveal(open: Open): void {
    if (!open.hidden) return;
    open.hidden = false;
    this.#publish(open);
  }

  async #runWatch(open: Open, fn: (ctx: WatchContext) => Promise<void>) {
    try {
      const outcome = open.options.follows
        ? await this.#input.outcomes.outcomeOf(open.options.follows)
        : ({ kind: "confirmed" } as const);
      if (open.entry.state !== "active" || this.#input.aborted?.()) return;
      if (outcome.kind === "confirmed") {
        open.following = true;
        // Before the watch runs, so its first update is already visible.
        if (showWhenConfirmed(open.options)) this.#reveal(open);
      }
      await fn({
        outcome,
        signal: open.controller.signal,
        simulated: open.options.simulated,
      });
      if (open.entry.state === "active")
        this.#end(open, "done", open.entry.detail ?? "");
    } catch (err) {
      if (open.controller.signal.aborted) return;
      this.#end(
        open,
        "failed",
        outsideText(err instanceof Error ? err.message : String(err), 500),
      );
    }
  }

  /** The script waited: what it reads next is of a new block. */
  passed(): void {
    this.#input.onPoll?.(false);
  }

  async #poll(
    open: Open,
    step: () => Promise<"continue" | "stop">,
    {
      every,
      maxBackoff = DEFAULT_MAX_BACKOFF,
    }: { every: number; maxBackoff?: number },
  ): Promise<void> {
    const sleep = this.#input.sleep ?? abortableSleep;
    const signal = open.controller.signal;
    let wait = every;
    const background = open.watching === true;
    while (open.entry.state === "active" && !signal.aborted) {
      try {
        this.#input.onPoll?.(background);
        if ((await step()) === "stop") return;
        wait = every;
      } catch {
        if (signal.aborted) return;
        this.#update(open, { detail: "Reconnecting…" });
        wait = Math.min(wait * 2, maxBackoff);
      }
      try {
        await sleep(wait, signal);
      } catch {
        return;
      }
    }
  }

  #update(open: Open, update: EntryUpdate): void {
    if (open.entry.state !== "active") return;
    const { links, ...fields } = update;
    const next: Entry = { ...open.entry };
    for (const [key, value] of Object.entries(fields))
      if (value === null) delete next[key as "eta" | "amount"];
      else if (value !== undefined) Object.assign(next, { [key]: value });
    if (links) next.links = { ...next.links, ...links };
    // Pollers repeat the same update every tick: only a change is published.
    if (same(next, open.entry)) return;
    const { detail, history = [] } = open.entry;
    if (detail && next.detail !== detail) next.history = [...history, detail];
    open.entry = next;
    this.#publish(open);
  }

  #end(open: Open, state: EndState, detail: string): void {
    if (open.entry.state !== "active") return;
    open.entry = endEntry(open.entry, state, detail);
    open.controller.abort(new ErrorException(detail));
    this.#publish(open);
  }

  #reparent(): void {
    for (const open of this.#opened.values()) {
      if (!open.options.follows) continue;
      const parent = this.#input.outcomes.parentBox(open.options.follows);
      if (parent && parent !== open.entry.parent && parent !== open.entry.id) {
        open.entry = { ...open.entry, parent };
        this.#publish(open);
      }
    }
  }

  #publish(open: Open): void {
    // Holding and state still count; only what hosts see waits.
    if (!open.hidden) this.#input.emit(open.entry);
    for (const check of [...this.#changed]) check();
  }

  #sayBusy(call: Call, progress: Progress | null): void {
    if (this.#closed || (!progress && !call.progress)) return;
    call.progress = progress;
    this.#busy = this.#busy.filter((other) => other !== call);
    if (progress) this.#busy.push(call);
    this.#updateBusy();
  }

  /** New words, and the end, are shown at once; an amount that moves waits
   *  for its turn, and the last one always gets it. */
  #updateBusy(): void {
    const shown = this.#busyShown;
    const next = this.#busy.at(-1)?.progress ?? null;
    if (sameProgress(next, shown)) return;
    const wait = this.#busyShownAt + BUSY_EVERY_MS - Date.now();
    if (next && next.text === shown?.text && wait > 0) {
      this.#busyTimer ??= setTimeout(() => {
        this.#busyTimer = undefined;
        this.#updateBusy();
      }, wait);
      return;
    }
    clearTimeout(this.#busyTimer);
    this.#busyTimer = undefined;
    this.#busyShown = next;
    this.#busyShownAt = Date.now();
    const { text, done, total, unit } = (next ?? shown)!;
    this.#input.emit({
      id: `busy-${this.#prefix}`,
      title: text,
      state: next ? "active" : "done",
      severity: "info",
      permanent: false,
      ...(next && done !== undefined
        ? {
            amount: {
              done,
              ...(total === undefined ? {} : { total }),
              ...(unit ? { unit } : {}),
            },
          }
        : {}),
    });
  }
}
