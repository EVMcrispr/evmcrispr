import type { BoxHandle, WatchContext } from "@evmcrispr/sdk";
import { compactAmount } from "@evmcrispr/sdk";
import { formatUnits } from "viem";
import { averagePrice } from "../twap/watch";

/** Mutable so tests can shorten the interval. */
export const cowOrderWatchTiming = { every: 15_000 };

/** An order as the orderbook reports it. */
export interface CowOrderReading {
  status:
    | "presignaturePending"
    | "open"
    | "fulfilled"
    | "cancelled"
    | "expired";
  executedSellAmount: bigint;
  executedBuyAmount: bigint;
}

interface TokenMeta {
  symbol: string;
  decimals: number;
}

/** "100 WXDAI → 0.6 GNO (166.67 WXDAI/GNO)". */
function traded(
  sold: bigint,
  bought: bigint,
  tokens: { sell: TokenMeta; buy: TokenMeta } | undefined,
): string | undefined {
  if (!tokens) return undefined;
  const amount = (value: bigint, token: TokenMeta) =>
    `${compactAmount(formatUnits(value, token.decimals))} ${token.symbol}`;
  const price = averagePrice(sold, bought, tokens);
  return `${amount(sold, tokens.sell)} → ${amount(bought, tokens.buy)}${price ? ` (${price})` : ""}`;
}

/**
 * A CoWSwap order's box, from the transaction that makes it valid (the
 * approval, and a contract's pre-signature) until it is filled, cancelled
 * or expired. A queued transaction (a Safe proposal) is not the end: the
 * order waits on the orderbook for its pre-signature. In a simulation the
 * fork's stand-in solver filled it at its limit once its transaction ran.
 */
export async function watchCowOrder(
  box: BoxHandle,
  { outcome, simulated }: WatchContext,
  options: {
    read: () => Promise<CowOrderReading>;
    /** A contract's order, valid once pre-signed. */
    presign: boolean;
    /** What the box says when the transaction it follows fails. */
    failure?: string;
    validTo: number;
    /** The order's own amounts: what a simulated fill trades. */
    order: { sellAmount: bigint; buyAmount: bigint };
    tokens?: { sell: TokenMeta; buy: TokenMeta };
    every?: number;
  },
): Promise<void> {
  if (outcome.kind === "not-sent") return box.done("Prepared, not sent");
  if (outcome.kind !== "confirmed" && outcome.kind !== "unknown")
    return box.fail(
      `${options.failure ?? (options.presign ? "Not pre-signed" : "Approval failed")}: ${outcome.reason}`,
    );
  if (simulated) {
    const trade = traded(
      options.order.sellAmount,
      options.order.buyAmount,
      options.tokens,
    );
    // A fill at the limit trades the limit price: no average to show.
    return box.done(
      `Filled at its limit (simulated)${trade ? `: ${trade.replace(/ \(.*\)$/, "")}` : ""}`,
    );
  }

  const countdown = {
    label: "Expires in",
    due: "Expiring now",
    from: Math.floor(Date.now() / 1000),
    until: options.validTo,
  };
  await box.poll(
    async () => {
      const r = await options.read();
      switch (r.status) {
        case "fulfilled": {
          const trade = traded(
            r.executedSellAmount,
            r.executedBuyAmount,
            options.tokens,
          );
          box.update({ countdown: null });
          box.done(trade ? `Filled: ${trade}` : "Filled");
          return "stop";
        }
        case "cancelled":
          box.update({ countdown: null });
          box.cancel("Cancelled");
          return "stop";
        case "expired":
          box.update({ countdown: null });
          box.fail("Expired without a fill");
          return "stop";
        case "presignaturePending":
          box.update({
            detail: "Waiting for its owner to pre-sign it",
            countdown,
          });
          return "continue";
        default:
          box.update({ detail: "Open, waiting for a solver", countdown });
          return "continue";
      }
    },
    { every: options.every ?? cowOrderWatchTiming.every },
  );
}
