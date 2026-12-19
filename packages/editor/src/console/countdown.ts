import type { Eta } from "@evmcrispr/sdk";
import type { Entry } from "@evmcrispr/sdk/host";
import { useEffect, useState } from "react";

/** "30s", "4m 12s", "2h 05m", "3d 4h": the two most significant units. */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  if (s < 86400)
    return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

/** "Next segment in 4m 12s", then the countdown's `due` text once the
 *  time has come (the box updates on its next poll). */
export function countdownText(countdown: Eta, now: number): string {
  const left = countdown.until - now;
  if (left > 0) return `${countdown.label} ${formatDuration(left)}`;
  return countdown.due ?? countdown.label;
}

/** A segment of the bar: `fill` is how much of it is drawn (its elapsed
 *  time), in solid colour when done and faint while open. */
export type Segment =
  | { kind: "done"; fill: number; href?: string }
  | { kind: "open"; fill: number }
  | { kind: "missed" }
  | { kind: "pending" };

/** Past this many steps, segments get too thin to read: the host falls
 *  back to a continuous bar. */
export const MAX_SEGMENTS = 48;

const elapsed = (countdown: Eta | undefined, now: number) => {
  if (!countdown) return 0;
  const span = countdown.until - countdown.from;
  const fill = span > 0 ? (now - countdown.from) / span : 0;
  return Math.min(1, Math.max(0, fill));
};

/** Past this many, the parts of an amount are not counted one by one. */
const MAX_PARTS = 20;

/** One segment per step, or per part of an amount, which takes the place
 *  of the steps. The step being worked on, or the one the `eta` names,
 *  grows with its time (without one, it is as full as its `fill` says),
 *  solid once done and faint until then; skipped ones are hatched, later
 *  ones empty. Null when there are too many, or nothing to count. */
export function segments(
  { steps, amount, eta }: Pick<Entry, "steps" | "amount" | "eta">,
  now: number,
): Segment[] | null {
  const grown = elapsed(eta, now);
  if (amount) {
    const { done, total, unit } = amount;
    if (!total || unit || total > MAX_PARTS) return null;
    return Array.from({ length: total }, (_, i): Segment => {
      if (i < done) return { kind: "done", fill: 1 };
      return eta && i === eta.step
        ? { kind: "open", fill: grown }
        : { kind: "pending" };
    });
  }
  if (!steps?.length || steps.length > MAX_SEGMENTS) return null;
  return steps.map((step, i): Segment => {
    switch (step.state) {
      case "done":
        return {
          kind: "done",
          // A step done early keeps growing with its time; once that is
          // over (or gone), it is full.
          fill: eta && eta.step === i ? grown : 1,
          href: step.href,
        };
      case "active":
      case "failed":
      case "stopped":
        return {
          kind: "open",
          fill:
            eta && (eta.step ?? i) === i
              ? grown
              : Math.min(1, Math.max(0, step.fill ?? 0)),
        };
      case "skipped":
        return { kind: "missed" };
      default:
        return { kind: "pending" };
    }
  });
}

/** The current Unix time in seconds, re-rendering every second while
 *  `active`. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now() / 1000);
    const timer = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}
