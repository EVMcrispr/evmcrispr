import { describe, expect, it } from "bun:test";
import type {
  ActionOutcome,
  Module,
  Phrase,
  Reading,
  Stage,
} from "@evmcrispr/sdk";
import { readPhrase } from "@evmcrispr/sdk/host";
import type { PublicClient } from "viem";
import { type CowOrderReading, orderReading } from "../../src/order/watch";

/** What a run shows of the order, given how its transactions ended. */
async function follow(
  reading: Reading,
  kind: ActionOutcome["kind"],
  simulated = false,
): Promise<{ log: string[]; etas: Stage["eta"][]; end?: Stage["end"] }> {
  const say = (text: Phrase) => readPhrase(text, {} as Module);
  const outcome = (
    kind === "confirmed" ? { kind } : { kind, reason: `because ${kind}` }
  ) as ActionOutcome;
  if (kind !== "confirmed") {
    const said = reading.unconfirmed!(outcome)!;
    if (said !== "follow") return { log: [await say(said)], etas: [] };
  }
  if (simulated) return { log: [await say(reading.simulated!())], etas: [] };
  const read = reading.read(undefined, {} as PublicClient);
  const log: string[] = [];
  const etas: Stage["eta"][] = [];
  for (;;) {
    const { detail, end, eta } = await read();
    log.push(await say(detail));
    etas.push(eta);
    if (end) return { log, etas, end };
  }
}

const VALID_TO = 1_900_000_000;
const tokens = {
  sell: { symbol: "WXDAI", decimals: 18 },
  buy: { symbol: "GNO", decimals: 18 },
};
const order = {
  kind: "sell" as const,
  sellAmount: 100n * 10n ** 18n,
  buyAmount: 5n * 10n ** 17n,
};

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

const placed = (
  read: () => Promise<CowOrderReading>,
  failure = "Approval failed",
) => orderReading({ read, failure, validTo: VALID_TO, order, tokens });

describe("Cow > CoWSwap order", () => {
  it("needs no fallback action when the placement is confirmed", () => {
    expect(
      placed(readings(reading("open"))).unconfirmed!({ kind: "confirmed" }),
    ).toBeUndefined();
  });

  it("checks a reported fill against both sides of the signed order", async () => {
    const { sellAmount: sold, buyAmount: bought } = order;
    for (const report of [
      reading("fulfilled", sold + 1n, bought),
      reading("fulfilled", sold, bought - 1n),
      reading("fulfilled", sold - 1n, bought),
      reading("expired", sold, bought),
    ]) {
      const result = await follow(placed(readings(report)), "confirmed");
      expect(result.end).toBe("failed");
      expect(result.log[0]).toContain("inconsistent");
    }
  });

  it("allows a buy to spend less than its maximum", async () => {
    const result = await follow(
      orderReading({
        read: readings(
          reading("fulfilled", order.sellAmount - 1n, order.buyAmount),
        ),
        failure: "Approval failed",
        validTo: VALID_TO,
        order: { ...order, kind: "buy" },
        tokens,
      }),
      "confirmed",
    );
    expect(result.end).toBe("done");
  });
  it("follows an order from open to filled, with what it sold and bought", async () => {
    const { log, end } = await follow(
      placed(
        readings(
          reading("open"),
          reading("fulfilled", 100n * 10n ** 18n, 6n * 10n ** 17n),
        ),
      ),
      "confirmed",
    );
    expect(log).toEqual([
      "Open, waiting for a solver",
      "Filled: 100 WXDAI → 0.6 GNO (166.67 WXDAI/GNO)",
    ]);
    expect(end).toBe("done");
  });

  it("counts down to the order's expiry while it is open, and stops when it ends", async () => {
    const { etas } = await follow(
      placed(readings(reading("open"), reading("cancelled"))),
      "confirmed",
    );
    expect(etas).toEqual([
      { label: "Expires in", due: "Expiring now", until: VALID_TO },
      undefined,
    ]);
  });

  it("waits for a contract's pre-signature, also when its transaction is only queued", async () => {
    const { log } = await follow(
      placed(
        readings(
          reading("presignaturePending"),
          reading("open"),
          reading("fulfilled", 100n * 10n ** 18n, 5n * 10n ** 17n),
        ),
        "Not pre-signed",
      ),
      "unknown",
    );
    expect(log).toEqual([
      "Waiting for its owner to pre-sign it",
      "Open, waiting for a solver",
      "Filled: 100 WXDAI → 0.5 GNO (200 WXDAI/GNO)",
    ]);
  });

  it("ends stopped or failed when the orderbook does", async () => {
    const cancelled = await follow(
      placed(readings(reading("cancelled"))),
      "confirmed",
    );
    expect(cancelled.end).toBe("stopped");
    expect(cancelled.log.at(-1)).toBe("Cancelled");

    const expired = await follow(
      placed(readings(reading("expired"))),
      "confirmed",
    );
    expect(expired.end).toBe("failed");
    expect(expired.log.at(-1)).toBe("Expired without a fill");
  });

  it("says what kept the order from being valid when its transaction did not go through", async () => {
    const ended = async (kind: ActionOutcome["kind"], failure?: string) =>
      (await follow(placed(readings(reading("open")), failure), kind)).log;
    expect(await ended("reverted", "Not pre-signed")).toEqual([
      "Not pre-signed: because reverted",
    ]);
    expect(await ended("rejected")).toEqual([
      "Approval failed: because rejected",
    ]);
    expect(await ended("not-sent", "Not pre-signed")).toEqual([
      "Prepared, not sent",
    ]);
  });

  it("reads a simulated order as filled at its limit, without the orderbook", async () => {
    let reads = 0;
    const { log } = await follow(
      placed(async () => {
        reads++;
        return reading("open");
      }),
      "confirmed",
      true,
    );
    expect(reads).toBe(0);
    expect(log).toEqual([
      "Filled at its limit (simulated): 100 WXDAI → 0.5 GNO",
    ]);
  });
});
