import { describe, expect, it } from "bun:test";
import type { EntryHandle, WatchContext } from "@evmcrispr/sdk";
import type { EntryUpdate } from "@evmcrispr/sdk/host";
import { readPhrase } from "@evmcrispr/sdk/host";
import {
  averagePrice,
  partStep,
  twapCountdown,
  watchTwap,
} from "../../src/twap/watch";

function fakeBox() {
  const log: string[] = [];
  const links: Record<string, string> = {};
  let progress: [number, number] | undefined;
  let state = "live";
  let revealed = false;
  const controller = new AbortController();
  const box: EntryHandle = {
    id: "b",
    signal: controller.signal,
    simulated: false,
    update: (u: EntryUpdate) => {
      if (u.detail) log.push(u.detail);
      if (u.amount) progress = [u.amount.done, u.amount.total!];
      Object.assign(links, u.links);
    },
    done: (d) => {
      state = "done";
      log.push(d);
    },
    fail: (d) => {
      state = "failed";
      log.push(d);
    },
    stop: (d) => {
      state = "stopped";
      log.push(d);
    },
    follow: () => {},
    reveal: () => {
      revealed = true;
    },
    watch: () => {},
    poll: async (step) => {
      while (state === "live") {
        try {
          if ((await step()) === "stop") return;
        } catch {
          log.push("Reconnecting…");
        }
      }
    },
  };
  return {
    box,
    log,
    links,
    state: () => state,
    progress: () => progress,
    revealed: () => revealed,
  };
}
const ctx = (kind: WatchContext["outcome"]["kind"]): WatchContext => ({
  outcome:
    kind === "confirmed"
      ? { kind }
      : ({ kind, reason: `because ${kind}` } as WatchContext["outcome"]),
  signal: new AbortController().signal,
  simulated: false,
});
// 2026-09-24 14:05 UTC, four hourly parts.
const START = Date.UTC(2026, 8, 24, 14, 5) / 1000;
/** The watcher's UTC format: "2026-01-01 14:05 UTC". */
const _AT_START = `${new Date(START * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const HOURLY = {
  start: String(START),
  end: String(START + 4 * 3600),
};
const ref = {
  chainId: 100,
  account: "0x1c5b66503ed58070f6b0a53472cca49ce533df02",
} as any;

describe("watchTwap", () => {
  it("fails with the carrier's reason when the registration never happened", async () => {
    const { box, log, state } = fakeBox();
    await watchTwap(box, {} as any, {} as any, ctx("rejected"));
    expect(state()).toBe("failed");
    expect(log.at(-1)).toBe("Not registered: because rejected");
  });

  it("reports progress, then finishes when every part is filled", async () => {
    const { box, log, links, state, progress } = fakeBox();
    const statuses = [
      {
        registered: true,
        schedule: "active",
        filledParts: 0,
        totalParts: 4,
        filled: "none",
        submission: { partIndex: 0, explorer: "https://part/0" },
        ...HOURLY,
      },
      {
        registered: true,
        schedule: "active",
        filledParts: 1,
        totalParts: 4,
        filled: "partial",
        submission: { partIndex: 1, explorer: "https://part/1" },
      },
      {
        registered: true,
        schedule: "expired",
        filledParts: 4,
        totalParts: 4,
        filled: "complete",
        submission: { partIndex: 3 },
      },
    ];
    let i = 0;
    await watchTwap(box, {} as any, ref, ctx("confirmed"), {
      status: async () => statuses[i++] as any,
    });
    expect(log).toEqual(["Executed 0/4", "Executed 1/4", "Executed 4/4"]);
    expect(state()).toBe("done");
    expect(progress()).toEqual([4, 4]);
    // No visible links: settlements are linked from the bar's segments.
    expect(links).toEqual({});
  });

  it("says what the order was created with, while it still matters", async () => {
    const notes = [
      { text: "2 base units of USDC stay in the Safe" },
      { text: "No segment fills at today's price", untilFilled: true },
    ];
    const status = (filledParts: number) => ({
      registered: true,
      schedule: "active",
      filledParts,
      totalParts: 2,
      filled: filledParts === 2 ? "complete" : "none",
      submission: { partIndex: filledParts },
      ...HOURLY,
    });
    const { box, log } = fakeBox();
    let i = 0;
    await watchTwap(box, {} as any, ref, ctx("confirmed"), {
      status: async () => status(i++) as any,
      notes,
    });
    expect(log).toEqual([
      "Executed 0/2\n\n2 base units of USDC stay in the Safe\n\nNo segment fills at today's price",
      "Executed 1/2\n\n2 base units of USDC stay in the Safe",
      "Executed 2/2\n\n2 base units of USDC stay in the Safe",
    ]);

    // Queued in a Safe, the box is never seen: the notes are logged.
    const logged: string[] = [];
    await watchTwap(
      fakeBox().box,
      {} as any,
      ref,
      {
        ...ctx("not-sent"),
        outcome: { kind: "unknown", reason: "Queued" },
      },
      {
        notes,
        note: (text) => logged.push(readPhrase(text, {} as any) as string),
      },
    );
    expect(logged).toEqual([
      "TWAP: 2 base units of USDC stay in the Safe.",
      "TWAP: No segment fills at today's price.",
    ]);
  });

  it("says when the order started, without naming parts", async () => {
    const { box, log } = fakeBox();
    const statuses = [
      {
        registered: true,
        schedule: "active",
        filledParts: 0,
        totalParts: 4,
        filled: "none",
        submission: { partIndex: 1 },
        ...HOURLY,
      },
      {
        registered: true,
        schedule: "expired",
        filledParts: 4,
        totalParts: 4,
        filled: "complete",
        submission: { partIndex: 3 },
      },
    ];
    let i = 0;
    await watchTwap(box, {} as any, ref, ctx("confirmed"), {
      status: async () => statuses[i++] as any,
    });
    expect(log[0]).toBe("Executed 0/4");
  });

  it("ends with the executed count when the schedule expires unfilled", async () => {
    const { box, log, progress } = fakeBox();
    await watchTwap(box, {} as any, ref, ctx("confirmed"), {
      status: async () =>
        ({
          registered: true,
          schedule: "expired",
          filledParts: 3,
          totalParts: 4,
          filled: "partial",
          submission: { partIndex: 3 },
        }) as any,
    });
    expect(log.at(-1)).toBe("Executed 3/4, 1 expired");
    expect(progress()).toEqual([3, 4]);
  });

  it("stops, cancelled on-chain, when the order was removed", async () => {
    const { box, log, state } = fakeBox();
    let polls = 0;
    await watchTwap(box, {} as any, ref, ctx("confirmed"), {
      status: async () => {
        polls++;
        return {
          registered: false,
          cancelled: true,
          schedule: "unregistered",
          filledParts: 1,
          totalParts: 4,
          filled: "partial",
          submission: { partIndex: null },
        } as any;
      },
    });
    expect(polls).toBe(1);
    expect(log.at(-1)).toBe("Cancelled on-chain after executing 1/4");
    expect(state()).toBe("stopped");
  });

  it("finishes when every part filled even if the order was removed afterwards", async () => {
    const { box, log } = fakeBox();
    await watchTwap(box, {} as any, ref, ctx("confirmed"), {
      status: async () =>
        ({
          registered: false,
          cancelled: true,
          schedule: "unregistered",
          filledParts: 4,
          totalParts: 4,
          filled: "complete",
          submission: { partIndex: null },
        }) as any,
    });
    expect(log.at(-1)).toBe("Executed 4/4");
  });

  const unknown = (overrides: Record<string, unknown>) =>
    ({
      registered: true,
      cancelled: null,
      schedule: "expired",
      filledParts: 0,
      totalParts: 4,
      filled: "unknown",
      evidence: {
        complete: false,
        reasons: ["History request budget exhausted"],
      },
      submission: { partIndex: 3 },
      ...overrides,
    }) as any;

  it("retries instead of ending when fills are unknown at expiry", async () => {
    const { box, log, progress } = fakeBox();
    const statuses = [
      unknown({}),
      {
        registered: true,
        schedule: "expired",
        filledParts: 3,
        totalParts: 4,
        filled: "partial",
        evidence: { complete: true, reasons: [] },
        submission: { partIndex: 3 },
      },
    ];
    let i = 0;
    await watchTwap(box, {} as any, ref, ctx("confirmed"), {
      status: async () => statuses[i++] as any,
    });
    expect(log).toEqual([
      "Ended; confirming fills…",
      "Executed 3/4, 1 expired",
    ]);
    expect(progress()).toEqual([3, 4]);
  });

  it("ends saying the fill count is unverified when fills stay unknown", async () => {
    const { box, log, state } = fakeBox();
    await watchTwap(box, {} as any, ref, ctx("confirmed"), {
      status: async () => unknown({}),
    });
    expect(log).not.toContain("Reconnecting…");
    expect(log.filter((l) => l === "Ended; confirming fills…").length).toBe(4);
    expect(log.at(-1)).toBe(
      "Ended; fill count could not be verified: History request budget exhausted",
    );
    expect(state()).toBe("done");
  });

  it("shows unknown fills while live instead of a start detail", async () => {
    const { box, log } = fakeBox();
    const statuses = [
      unknown({ schedule: "active", submission: { partIndex: 1 } }),
      {
        registered: true,
        schedule: "expired",
        filledParts: 4,
        totalParts: 4,
        filled: "complete",
        submission: { partIndex: 3 },
      },
    ];
    let i = 0;
    await watchTwap(box, {} as any, ref, ctx("confirmed"), {
      status: async () => statuses[i++] as any,
    });
    expect(log[0]).toBe("Fills unknown: History request budget exhausted");
  });

  it("ends when a seen order is no longer registered without history", async () => {
    const { box, log, state } = fakeBox();
    const statuses = [
      {
        registered: true,
        schedule: "active",
        filledParts: 1,
        totalParts: 4,
        filled: "partial",
        evidence: { complete: true, reasons: [] },
        submission: { partIndex: 1 },
      },
      ...Array.from({ length: 6 }, () =>
        unknown({ registered: false, schedule: "unregistered" }),
      ),
    ];
    let i = 0;
    await watchTwap(box, {} as any, ref, ctx("confirmed"), {
      status: async () => statuses[Math.min(i++, statuses.length - 1)] as any,
    });
    expect(log.at(-1)).toBe(
      "No longer registered on-chain; fill count could not be verified: History request budget exhausted",
    );
    expect(log).toContain("No longer registered on-chain; confirming fills…");
    expect(state()).toBe("stopped");
  });

  it("stops waiting for an order that never appears after a grace period", async () => {
    const { box, log, state } = fakeBox();
    await watchTwap(box, {} as any, ref, ctx("confirmed"), {
      status: async () =>
        ({
          registered: false,
          cancelled: null,
          schedule: "unregistered",
          filledParts: 0,
          totalParts: 4,
          filled: "none",
          evidence: { complete: true, reasons: [] },
          submission: { partIndex: null },
        }) as any,
    });
    expect(log.at(-1)).toBe(
      "No longer registered on-chain after executing 0/4",
    );
    expect(state()).toBe("done");
  });

  it("ends immediately in a simulation", async () => {
    const { box, log, state } = fakeBox();
    await watchTwap(box, {} as any, {} as any, {
      ...ctx("confirmed"),
      simulated: true,
    });
    expect(log.at(-1)).toBe(
      "Registered (simulated; nothing settles in a fork)",
    );
    expect(state()).toBe("done");
  });

  const notSent = (reason: string): WatchContext => ({
    ...ctx("not-sent"),
    outcome: { kind: "not-sent", reason },
  });

  it("ends as prepared when nothing was sent", async () => {
    for (const reason of ["Not sent (dry run)", "Not sent"]) {
      const { box, log, state } = fakeBox();
      await watchTwap(box, {} as any, {} as any, notSent(reason));
      expect(log.at(-1)).toBe("Prepared, not sent");
      expect(state()).toBe("done");
    }
  });

  it("points to twapStatus when the registration went out unfollowed", async () => {
    const { box, log, state } = fakeBox();
    await watchTwap(box, {} as any, {} as any, {
      ...ctx("not-sent"),
      outcome: {
        kind: "unknown",
        reason: `Queued in the Safe as 0x${"ab".repeat(32)}`,
      },
    });
    expect(log.at(-1)).toBe(
      `Queued in the Safe as 0x${"ab".repeat(32)}; check it later with @cow:twapStatus`,
    );
    expect(state()).toBe("done");
  });
});

describe("watchTwap reveal and amounts", () => {
  it("reads the average price of what executed", async () => {
    const { box, log } = fakeBox();
    const statuses = [
      {
        registered: true,
        schedule: "active",
        filledParts: 1,
        totalParts: 4,
        filled: "partial",
        executedSellAmount: "1000000",
        executedBuyAmount: "400000000000000",
        submission: { partIndex: 1 },
      },
      {
        registered: true,
        schedule: "expired",
        filledParts: 4,
        totalParts: 4,
        filled: "complete",
        executedSellAmount: "4000000",
        executedBuyAmount: "1600000000000000",
        submission: { partIndex: 3 },
      },
    ];
    let i = 0;
    await watchTwap(box, {} as any, {} as any, ctx("confirmed"), {
      status: async () => statuses[i++] as any,
      tokens: {
        sell: { symbol: "USDC", decimals: 6 },
        buy: { symbol: "WETH", decimals: 18 },
      },
    });
    expect(log).toEqual([
      "Executed 1/4 (avg 2,500 USDC/WETH)",
      "Executed 4/4 (avg 2,500 USDC/WETH)",
    ]);
  });
});

describe("twapCountdown", () => {
  // Four segments of 60 s from t=1000: they open at 1000, 1060, 1120, 1180.
  const status = (over: Record<string, unknown>) =>
    ({
      start: "1000",
      end: "1240",
      totalParts: 4,
      schedule: "active",
      submission: { partIndex: 1 },
      filledParts: 0,
      ...over,
    }) as any;
  const steps = (current: "active" | "done") =>
    [
      { state: "done" },
      { state: current },
      { state: "pending" },
      { state: "pending" },
    ] as const;

  it("counts down to the first opening before the start", () => {
    expect(twapCountdown(status({ schedule: "scheduled" }))).toEqual({
      label: "First segment starts in",
      due: "First segment opening now",
      from: 1000,
      until: 1000,
    });
  });

  it("counts down to the running segment's close while it has not executed", () => {
    expect(twapCountdown(status({}), [...steps("active")])).toEqual({
      label: "Segment closes in",
      due: "Segment closing now",
      from: 1060,
      until: 1120,
      step: 1,
    });
  });

  it("distinguishes a shorter trading window from the interval between openings", () => {
    const short = status({ end: "1195" });
    const timing = { t: 60n, span: 15n };
    expect(twapCountdown(short, [...steps("active")], timing)).toMatchObject({
      label: "Segment closes in",
      from: 1060,
      until: 1075,
    });
    expect(twapCountdown(short, [...steps("done")], timing)).toMatchObject({
      label: "Next segment starts in",
      from: 1060,
      until: 1120,
    });
  });

  it("after an early execution, counts down to the next opening", () => {
    // Segments open on schedule: executing early does not open the next one.
    expect(twapCountdown(status({}), [...steps("done")])).toEqual({
      label: "Next segment starts in",
      due: "Next segment opening now",
      from: 1060,
      until: 1120,
      step: 1,
    });
  });

  it("has nothing left once the last segment executed, or the order ended", () => {
    const last = status({ submission: { partIndex: 3 } });
    expect(
      twapCountdown(last, [
        { state: "done" },
        { state: "done" },
        { state: "done" },
        { state: "done" },
      ]),
    ).toBeNull();
    expect(twapCountdown(status({ schedule: "expired" }))).toBeNull();
    expect(twapCountdown(status({ start: null }))).toBeNull();
  });
});

describe("partStep", () => {
  const item = (window: string, filled: string) => ({
    window,
    filled,
    explorer: "https://explorer.cow.fi/gc/orders/0xabc",
  });

  it("maps each part to its own step", () => {
    expect(partStep(item("expired", "complete"))).toEqual({
      state: "done",
      href: "https://explorer.cow.fi/gc/orders/0xabc",
    });
    // Executed early, while its window still runs.
    expect(partStep(item("active", "complete"))).toEqual({
      state: "done",
      href: "https://explorer.cow.fi/gc/orders/0xabc",
    });
    expect(partStep(item("active", "none"))).toEqual({ state: "active" });
    expect(partStep(item("expired", "none"))).toEqual({ state: "skipped" });
    expect(partStep(item("scheduled", "none"))).toEqual({ state: "pending" });
  });

  it("never calls a part skipped while its fill history is incomplete", () => {
    expect(partStep(item("expired", "unknown"))).toEqual({ state: "pending" });
  });
});

describe("averagePrice", () => {
  const usdc = { symbol: "USDC", decimals: 6 };
  const weth = { symbol: "WETH", decimals: 18 };

  it("reads the price the way that gives a number of at least 1", () => {
    // Selling 1 USDC for 0.000369077 WETH: USDC per WETH.
    expect(
      averagePrice(1_000000n, 369077182443993n, { sell: usdc, buy: weth }),
    ).toBe("2,709.5 USDC/WETH");
    // Selling WETH for USDC: still USDC per WETH.
    expect(
      averagePrice(369077182443993n, 1_000000n, { sell: weth, buy: usdc }),
    ).toBe("2,709.5 USDC/WETH");
  });

  it("has nothing to say before anything executed", () => {
    expect(averagePrice(0n, 0n, { sell: usdc, buy: weth })).toBeUndefined();
  });
});

describe("an order known only from its registration", () => {
  const confirmed = (receipt?: unknown): WatchContext => ({
    outcome: { kind: "confirmed", receipt },
    signal: new AbortController().signal,
    simulated: true,
  });
  const follow = async (
    watch: WatchContext,
    order: Parameters<typeof watchTwap>[2],
  ) => {
    const { box, log, state } = fakeBox();
    await watchTwap(box, {} as never, order, watch);
    return [state(), log.at(-1)];
  };

  it("is read from the receipt, and its hash is said", async () => {
    const receipt = { logs: [] };
    const [state, said] = await follow(confirmed(receipt), async (given) => {
      expect(given).toBe(receipt);
      return ref as never;
    });
    expect(state).toBe("done");
    expect(said).toContain(`Order ${ref.orderHash}`);
  });

  it("fails when the transaction registered no such order", async () => {
    expect(
      await follow(confirmed({ logs: [] }), async () => undefined),
    ).toEqual(["failed", "Not registered: its transaction has no such order"]);
  });

  it("is not looked for when nothing was mined, or no receipt came", async () => {
    const never = async () => {
      throw new Error("looked for");
    };
    expect((await follow(ctx("reverted"), never))[0]).toBe("failed");
    expect((await follow(ctx("unknown"), never))[0]).toBe("done");
    expect((await follow(confirmed(), never))[1]).toContain(
      "without a receipt",
    );
  });
});
