import { describe, expect, it } from "bun:test";
import type {
  BoxCountdown,
  BoxHandle,
  BoxUpdate,
  WatchContext,
} from "@evmcrispr/sdk";
import {
  type CowOrderReading,
  watchCowOrder,
} from "../../src/venues/lib/cowWatch";

function fakeBox() {
  const log: string[] = [];
  const countdowns: (BoxCountdown | null)[] = [];
  let state = "live";
  const box: BoxHandle = {
    id: "b",
    signal: new AbortController().signal,
    simulated: false,
    update: (u: BoxUpdate) => {
      if (u.detail) log.push(u.detail);
      if (u.countdown !== undefined) countdowns.push(u.countdown);
    },
    done: (d) => {
      state = "done";
      log.push(d);
    },
    fail: (d) => {
      state = "failed";
      log.push(d);
    },
    cancel: (d) => {
      state = "cancelled";
      log.push(d);
    },
    reveal: () => {},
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
  return { box, log, state: () => state, countdowns };
}

const ctx = (
  kind: WatchContext["outcome"]["kind"],
  simulated = false,
): WatchContext => ({
  outcome:
    kind === "confirmed"
      ? { kind }
      : ({ kind, reason: `because ${kind}` } as WatchContext["outcome"]),
  signal: new AbortController().signal,
  simulated,
});

const VALID_TO = 1_900_000_000;
const tokens = {
  sell: { symbol: "WXDAI", decimals: 18 },
  buy: { symbol: "GNO", decimals: 18 },
};
const order = { sellAmount: 100n * 10n ** 18n, buyAmount: 5n * 10n ** 17n };

/** An orderbook that answers each read with the next reading. */
const readings = (...items: CowOrderReading[]) => {
  let i = 0;
  return async () => items[Math.min(i++, items.length - 1)];
};
const reading = (
  status: CowOrderReading["status"],
  sold = 0n,
  bought = 0n,
): CowOrderReading => ({
  status,
  executedSellAmount: sold,
  executedBuyAmount: bought,
});

const options = (read: () => Promise<CowOrderReading>, presign = false) => ({
  read,
  presign,
  validTo: VALID_TO,
  order,
  tokens,
  every: 0,
});

describe("Swaps > CoWSwap order box", () => {
  it("follows an order from open to filled, with what it sold and bought", async () => {
    const b = fakeBox();
    await watchCowOrder(
      b.box,
      ctx("confirmed"),
      options(
        readings(
          reading("open"),
          reading("fulfilled", 100n * 10n ** 18n, 6n * 10n ** 17n),
        ),
      ),
    );
    expect(b.log).toEqual([
      "Open, waiting for a solver",
      "Filled: 100 WXDAI → 0.6 GNO (166.67 WXDAI/GNO)",
    ]);
    expect(b.state()).toBe("done");
  });

  it("counts down to the order's expiry while it is open, and stops when it ends", async () => {
    const b = fakeBox();
    await watchCowOrder(
      b.box,
      ctx("confirmed"),
      options(readings(reading("open"), reading("cancelled"))),
    );
    expect(b.countdowns[0]).toMatchObject({
      label: "Expires in",
      due: "Expiring now",
      until: VALID_TO,
    });
    expect(b.countdowns.at(-1)).toBeNull();
  });

  it("waits for a contract's pre-signature, also when its transaction is only queued", async () => {
    const b = fakeBox();
    await watchCowOrder(
      b.box,
      ctx("unknown"),
      options(
        readings(
          reading("presignaturePending"),
          reading("open"),
          reading("fulfilled", 100n * 10n ** 18n, 5n * 10n ** 17n),
        ),
        true,
      ),
    );
    expect(b.log).toEqual([
      "Waiting for its owner to pre-sign it",
      "Open, waiting for a solver",
      "Filled: 100 WXDAI → 0.5 GNO (200 WXDAI/GNO)",
    ]);
  });

  it("ends cancelled or failed when the orderbook does", async () => {
    const cancelled = fakeBox();
    await watchCowOrder(
      cancelled.box,
      ctx("confirmed"),
      options(readings(reading("cancelled"))),
    );
    expect(cancelled.state()).toBe("cancelled");
    expect(cancelled.log.at(-1)).toBe("Cancelled");

    const expired = fakeBox();
    await watchCowOrder(
      expired.box,
      ctx("confirmed"),
      options(readings(reading("expired"))),
    );
    expect(expired.state()).toBe("failed");
    expect(expired.log.at(-1)).toBe("Expired without a fill");
  });

  it("says what kept the order from being valid when its transaction did not go through", async () => {
    const reverted = fakeBox();
    await watchCowOrder(
      reverted.box,
      ctx("reverted"),
      options(readings(reading("presignaturePending")), true),
    );
    expect(reverted.state()).toBe("failed");
    expect(reverted.log.at(-1)).toBe("Not pre-signed: because reverted");

    const approval = fakeBox();
    await watchCowOrder(
      approval.box,
      ctx("rejected"),
      options(readings(reading("open"))),
    );
    expect(approval.state()).toBe("failed");
    expect(approval.log.at(-1)).toBe("Approval failed: because rejected");

    const notSent = fakeBox();
    await watchCowOrder(
      notSent.box,
      ctx("not-sent"),
      options(readings(reading("presignaturePending")), true),
    );
    expect(notSent.state()).toBe("done");
    expect(notSent.log.at(-1)).toBe("Prepared, not sent");
  });

  it("reads a simulated order as filled at its limit, without the orderbook", async () => {
    const b = fakeBox();
    let reads = 0;
    await watchCowOrder(
      b.box,
      ctx("confirmed", true),
      options(async () => {
        reads++;
        return reading("open");
      }),
    );
    expect(reads).toBe(0);
    expect(b.log).toEqual([
      "Filled at its limit (simulated): 100 WXDAI → 0.5 GNO",
    ]);
  });
});
