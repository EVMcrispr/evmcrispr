import type { PublicClient } from "viem";
import type { EntryHandle, Eta, Reading, Stage, Step } from "../types";
import { type Phrase, phrase } from "./phrase";

/** The longest wait a box sits through. A longer one ends with its date. */
export const LONGEST_WAIT_SECONDS = 3_600;

/** Whether `until` (Unix seconds) is near enough to wait for. */
export const isNear = (until: number): boolean =>
  until - Date.now() / 1000 <= LONGEST_WAIT_SECONDS;

/** "21 Dec 2026, 15:52 UTC". */
export function utcLabel(seconds: number): string {
  const d = new Date(seconds * 1000);
  const month = d.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  const time = d.toISOString().slice(11, 16);
  return `${d.getUTCDate()} ${month} ${d.getUTCFullYear()}, ${time} UTC`;
}

/** How often a stage is read, in ms; `dated` when a date far enough is
 *  known, since nothing happens before it. Mutable so tests can shorten
 *  it. */
export const stageTiming = { every: 15_000, dated: 60_000 };

/** Readings that may fail before the first one that works. */
const FIRST_TRIES = 4;

/** A stage with its text read, as it is shown. */
export type ReadStage<R = unknown> = Omit<Stage<R>, "detail"> & {
  detail: string;
};

/** How a wait ended. */
export interface StageEnd<R = unknown> {
  end: "done" | "failed" | "stopped";
  detail: string;
  value?: R;
  /** It is only not followed to its end: the next step is too far to wait
   *  for, or it could never be read. */
  unsure?: boolean;
}

/** How a wait ends with `stage`, if it does. */
export function stageEnd<R>(stage: ReadStage<R>): StageEnd<R> | undefined {
  const { end, detail, eta, value } = stage;
  if (end) return { end, detail, value };
  if (typeof eta === "object" && eta.dated && !isNear(eta.until))
    return {
      end: "done",
      detail: `${detail}. ${eta.dated} ${utcLabel(eta.until)}`,
      unsure: true,
    };
  return undefined;
}

const stepsOf = (
  done: number,
  total: number,
  { skipped }: ReadStage,
  ended: boolean,
): Step[] =>
  Array.from({ length: total }, (_, i): Step => {
    if (i < done) return { state: "done" };
    if (i > done) return { state: "pending" };
    if (skipped) return { state: "skipped" };
    return { state: ended ? "pending" : "active" };
  });

export interface ReadStages<R = unknown>
  extends Pick<
    Reading,
    "unread" | "every" | "atMost" | "deadline" | "stillThere"
  > {
  /** Where it stands now. Throws when that could not be read. */
  read(): Promise<ReadStage<R> | undefined>;
  /** Steps of the entry before those of the wait. */
  before: number;
  total: number;
  /** Steps known to be over, `before` by default: a reading that says
   *  fewer is of a node that has not seen the last transaction yet. */
  atLeast?: number;
  /** The steps to draw, given them by their states alone. */
  steps?(steps: Step[]): Step[];
  /** A failure is believed at once: nothing it reads was just sent. */
  sure?: boolean;
  onStage?(stage: ReadStage<R>): void;
  timing?: { every: number; dated: number };
}

/** Reads a wait in its entry, and gives how it ended, for the caller to end
 *  the entry: undefined when that ended by itself (the run was cancelled),
 *  or when a reading gave nothing. */
export async function readStages<R>(
  entry: Pick<EntryHandle, "update" | "poll">,
  {
    read,
    before,
    total,
    atLeast = before,
    steps = (all) => all,
    sure = false,
    onStage,
    unread,
    atMost,
    deadline = Number.POSITIVE_INFINITY,
    stillThere,
    timing = stageTiming,
    every = timing.every,
  }: ReadStages<R>,
): Promise<StageEnd<R> | undefined> {
  const started = Date.now();
  let nextRead = 0;
  let counting: { from: number; what: string | number } | undefined;
  let failedOnce = sure;
  let last = before;
  let tries = 0;
  let wasRead = false;
  let ended: StageEnd<R> | undefined;

  const etaOf = (eta: NonNullable<Stage["eta"]>, step: object): Eta => {
    const what = typeof eta === "number" ? eta : eta.label;
    if (counting?.what !== what)
      counting = { from: Math.floor(Date.now() / 1000), what };
    const { from } = counting;
    if (typeof eta === "number")
      return {
        label: "About",
        due: "Taking longer than usual",
        from,
        until: from + eta,
        ...step,
      };
    const { label, due, until } = eta;
    return { label, ...(due ? { due } : {}), from, until, ...step };
  };

  await entry.poll(
    async () => {
      if (Date.now() >= deadline) {
        ended = {
          end: "stopped",
          detail: `Stopped following${stillThere ? `. ${stillThere}` : ""}`,
        };
        return "stop";
      }
      if (Date.now() < nextRead) return "continue";
      let stage: ReadStage<R> | undefined;
      try {
        stage = await read();
        wasRead = true;
      } catch (err) {
        tries += 1;
        if (wasRead || unread === undefined || tries < FIRST_TRIES) throw err;
        ended = { end: "done", detail: unread, unsure: true };
        return "stop";
      }
      if (!stage) return "stop";
      const done =
        stage.over === undefined ? last : Math.min(before + stage.over, total);
      // A node behind the others can miss what just happened: a failure
      // counts once two readings agree.
      if (stage.end === "failed" && !stage.sure && !failedOnce) {
        failedOnce = true;
        return "continue";
      }
      if (stage.end !== "failed") {
        failedOnce = sure;
        if (done < atLeast) return "continue";
      }
      last = done;
      onStage?.(stage);

      const { eta, amount, detail, links } = stage;
      ended = stageEnd(stage);
      if (
        !ended &&
        !eta &&
        atMost !== undefined &&
        Date.now() - started > atMost * 1000
      )
        ended = {
          end: "stopped",
          detail: `Stopped following. ${stillThere ?? detail}`,
        };
      if (
        !ended &&
        typeof eta === "object" &&
        eta.dated &&
        eta.until * 1000 - Date.now() > timing.dated
      )
        nextRead = Date.now() + timing.dated;

      entry.update({
        ...(amount
          ? { amount: { done: Math.min(...amount), total: amount[1] } }
          : {
              amount: null,
              // One transaction and nothing after it has no steps to show.
              ...(total > 1
                ? { steps: steps(stepsOf(done, total, stage, !!ended)) }
                : {}),
            }),
        ...(links ? { links } : {}),
        eta: eta && !ended ? etaOf(eta, amount ? {} : { step: done }) : null,
        ...(ended ? {} : { detail }),
      });
      return ended ? "stop" : "continue";
    },
    { every: Math.min(every, Math.max(deadline - Date.now(), 1)) },
  );
  return ended;
}

/** When, on the clock on the wall, a chain's own clock reads `at`. They
 *  differ on a chain whose time was moved forward (a devnet); one that just
 *  mined nothing for a while is not behind. */
export async function wallTime(
  client: PublicClient,
  at: number,
): Promise<number> {
  const { timestamp } = await client.getBlock();
  const ahead = Math.round(Number(timestamp) - Date.now() / 1000);
  return ahead > 120 ? at - ahead : at;
}

/** A read that a contract may not have. */
export async function optionalRead<T>(
  read: Promise<T>,
): Promise<T | undefined> {
  try {
    return await read;
  } catch {
    return undefined;
  }
}

/** How many readings may miss what was just sent. */
const UNSEEN = 3;

/** Tells what a node has not seen yet from what is gone. Call `seen` when a
 *  reading finds it and `gone` when one does not: it is gone once it had
 *  been seen, or after three readings without it. */
export function sighting(): { seen(): void; gone(): boolean } {
  let seen = false;
  let missed = 0;
  return {
    seen() {
      seen = true;
    },
    gone() {
      missed += 1;
      return seen || missed >= UNSEEN;
    },
  };
}

/** The time from which something is so: "Executable in 2 days", "Executable
 *  now", "Executable from 18 May". */
export const etaFrom = (what: string, until: number) => ({
  label: `${what} in`,
  due: `${what} now`,
  dated: `${what} from`,
  until,
});

/** A vote weighed by tokens, as its contract says it is. */
export interface TokenVote {
  /** What the texts call it ("Vote 42"), where its entry does not. */
  name?: string;
  open: boolean;
  /** Whether the contract says it can be executed. */
  passed: boolean;
  yes: bigint;
  no: bigint;
  /** The share of yes and no that yes has to exceed, out of `one`. */
  threshold: bigint;
  one: bigint;
  /** What counts for the quorum, of what is needed. */
  turnout: bigint;
  minTurnout: bigint;
  quorum: boolean;
  /** When it ends, by the chain's clock. */
  ends: bigint;
  /** What follows "Passed with 58% support". */
  next: Phrase;
}

/** Where a token vote that was not executed yet stands. */
export async function tokenVoteStage(
  client: PublicClient,
  vote: TokenVote,
): Promise<Stage> {
  const { name, yes, threshold, one, quorum } = vote;
  const cast = yes + vote.no;
  const verdict = (named: string, alone: string) =>
    name ? `${name} ${named}` : alone;
  // Rounded down: 49.96% is not the 50% it needs.
  const percent = (part: bigint, whole: bigint) =>
    `${whole ? Number((part * 1000n) / whole) / 10 : 0}%`;
  const support = percent(yes, cast);
  const met = (part: bigint, needed: bigint) =>
    needed ? Math.min(Number((part * 1000n) / needed) / 1000, 1) : 1;
  // What it lacks most, support or turnout, fills the bar.
  const amount: [number, number] = [
    Math.round(
      100 *
        Math.min(
          met(yes * one, threshold * cast || threshold),
          met(vote.turnout, vote.minTurnout),
        ),
    ),
    100,
  ];
  if (vote.passed)
    return {
      detail: phrase("$verdict with $support support. $next", {
        verdict: verdict("passed", "Passed"),
        support,
        next: vote.next,
      }),
      amount: [100, 100],
      end: "done",
    };
  const until = await wallTime(client, Number(vote.ends));
  // The chain says it: its last block can be from before the end.
  if (Date.now() / 1000 >= until && !vote.open)
    return {
      detail: quorum
        ? phrase("$verdict with $support support", {
            verdict: verdict("was rejected", "Rejected"),
            support,
          })
        : phrase("$verdict: quorum not reached", {
            verdict: verdict("was rejected", "Rejected"),
          }),
      amount,
      end: "failed",
    };
  return {
    detail: phrase("$which$standing$missing", {
      which: name ? phrase("$name: ", { name }) : "",
      standing:
        yes * one > threshold * cast
          ? phrase("$support support", { support })
          : phrase("$support of the $needed support needed", {
              support,
              needed: percent(threshold, one),
            }),
      missing: quorum ? "" : phrase(", quorum not reached yet"),
    }),
    amount,
    eta: {
      label: "Vote ends in",
      due: "Vote ending now",
      dated: "The vote ends",
      until,
    },
  };
}
