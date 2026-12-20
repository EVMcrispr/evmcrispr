import { describe, expect, it } from "bun:test";
import type { Eta, Step } from "@evmcrispr/sdk";
import {
  countdownText,
  formatDuration,
  MAX_SEGMENTS,
  segments,
} from "../../src/console/countdown";

const bar = (eta: Eta | undefined, now: number, steps: Step[]) =>
  segments({ eta, steps }, now);

describe("countdown", () => {
  it("formats the two most significant units", () => {
    expect(formatDuration(30)).toBe("30s");
    expect(formatDuration(252)).toBe("4m 12s");
    expect(formatDuration(7500)).toBe("2h 05m");
    expect(formatDuration(3 * 86400 + 4 * 3600 + 59)).toBe("3d 4h");
    expect(formatDuration(0.2)).toBe("1s");
    expect(formatDuration(-5)).toBe("0s");
  });

  it("reads the label with the time left, then its due text", () => {
    const next = {
      label: "Segment 2 opens in",
      due: "Segment 2 opening now",
      from: 1000,
      until: 1060,
    };
    expect(countdownText(next, 1030)).toBe("Segment 2 opens in 30s");
    expect(countdownText(next, 1060)).toBe("Segment 2 opening now");
    // Without a due text, the label stays.
    expect(countdownText({ label: "Ends in", from: 0, until: 10 }, 10)).toBe(
      "Ends in",
    );
  });

  const window = { label: "Segment 2 closes in", from: 100, until: 160 };

  it("grows the running step with its time, faint until it executes", () => {
    expect(
      bar(window, 130, [
        { state: "done" },
        { state: "active" },
        { state: "pending" },
        { state: "pending" },
      ]),
    ).toEqual([
      { kind: "done", fill: 1, href: undefined },
      { kind: "open", fill: 0.5 },
      { kind: "pending" },
      { kind: "pending" },
    ]);
  });

  it("keeps growing a step executed early, in solid colour, until its time is up", () => {
    const opens = {
      label: "Segment 3 opens in",
      from: 100,
      until: 160,
      step: 1,
    };
    const early = bar(opens, 130, [
      { state: "done", href: "https://explorer.cow.fi/gc/orders/0x1" },
      {
        state: "done",
        href: "https://explorer.cow.fi/gc/orders/0x2",
      },
      { state: "pending" },
      { state: "pending" },
    ]);
    expect(early?.[1]).toEqual({
      kind: "done",
      fill: 0.5,
      href: "https://explorer.cow.fi/gc/orders/0x2",
    });
    // The next step has not opened: it waits empty.
    expect(early?.[2]).toEqual({ kind: "pending" });
    // Once the countdown is gone (the box ended), done steps are full.
    expect(bar(undefined, 0, [{ state: "done" }])?.[0]).toEqual({
      kind: "done",
      fill: 1,
      href: undefined,
    });
  });

  it("fills an open step as far as it says, when no time is running", () => {
    const at = (fill?: number) =>
      bar(undefined, 0, [
        { state: "done" },
        { state: "active", fill },
        { state: "pending" },
      ])?.[1];
    expect(at(0.45)).toEqual({ kind: "open", fill: 0.45 });
    expect(at()).toEqual({ kind: "open", fill: 0 });
    expect(at(7)).toEqual({ kind: "open", fill: 1 });
  });

  it("hatches missed steps, whatever order steps complete in", () => {
    expect(
      bar(window, 130, [
        { state: "done" },
        { state: "skipped" },
        { state: "done" },
        { state: "active" },
      ])?.map((s) => s.kind),
    ).toEqual(["done", "missed", "done", "open"]);
  });

  it("without steps, an amount fills the first ones and the time the next", () => {
    const amount = { done: 1, total: 3 };
    expect(segments({ amount, eta: { ...window, step: 1 } }, 130)).toEqual([
      { kind: "done", fill: 1 },
      { kind: "open", fill: 0.5 },
      { kind: "pending" },
    ]);
    expect(segments({ amount }, 0)?.map((s) => s.kind)).toEqual([
      "done",
      "pending",
      "pending",
    ]);
  });

  it("draws the amount in place of the steps", () => {
    const steps: Step[] = [{ state: "active" }];
    expect(segments({ steps, amount: { done: 1, total: 2 } }, 0)).toHaveLength(
      2,
    );
  });

  it("falls back to a plain bar with too many steps, or parts to count", () => {
    const steps = Array.from(
      { length: MAX_SEGMENTS + 1 },
      (): Step => ({ state: "pending" }),
    );
    expect(segments({ steps }, 0)).toBeNull();
    expect(segments({ amount: { done: 62, total: 100 } }, 0)).toBeNull();
    expect(
      segments({ amount: { done: 1, total: 2, unit: "bytes" } }, 0),
    ).toBeNull();
    expect(segments({ amount: { done: 1 } }, 0)).toBeNull();
  });
});
