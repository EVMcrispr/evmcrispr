import type { Reading, Stage } from "@evmcrispr/sdk";
import { compactAmount, phrase } from "@evmcrispr/sdk";
import { formatUnits } from "viem";
import { averagePrice } from "../twap/watch";
import type { CowOrder } from "./api";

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

export const PRESIGNING = "Waiting for its owner to pre-sign it";
export const OPEN = "Open, waiting for a solver";

/**
 * A CoWSwap order, from the transaction that makes it valid (the approval,
 * and a contract's pre-signature) until it is filled, cancelled or expired.
 * A queued transaction (a Safe proposal) is not the end: the order waits on
 * the orderbook for its pre-signature. In a simulation the fork's stand-in
 * solver filled it at its limit once its transaction ran.
 */
export function orderReading({
  read,
  failure,
  validTo,
  order,
  tokens,
}: {
  read: () => Promise<CowOrderReading>;
  /** What it says when the transaction it needs fails. */
  failure: string;
  validTo: number;
  /** The order's own amounts: what a simulated fill trades. */
  order: Pick<CowOrder, "kind" | "sellAmount" | "buyAmount">;
  tokens?: { sell: TokenMeta; buy: TokenMeta };
}): Reading {
  const eta = { label: "Expires in", due: "Expiring now", until: validTo };
  return {
    every: cowOrderWatchTiming.every,
    unconfirmed: (outcome) => {
      if (outcome.kind === "unknown") return "follow";
      if (outcome.kind === "confirmed") return undefined;
      return outcome.kind === "not-sent"
        ? phrase("Prepared, not sent")
        : phrase("$failure: $reason", { failure, reason: outcome.reason });
    },
    simulated: () => {
      const trade = traded(order.sellAmount, order.buyAmount, tokens);
      // A fill at the limit trades the limit price: no average to show.
      return phrase("Filled at its limit (simulated)$swapped", {
        swapped: trade ? `: ${trade.replace(/ \(.*\)$/, "")}` : "",
      });
    },
    read: () => async (): Promise<Stage> => {
      const { status, executedSellAmount, executedBuyAmount } = await read();
      // These orders cannot partially fill. A sell spends its exact input,
      // while a buy can spend less than its cap.
      const inconsistent =
        status === "fulfilled"
          ? executedBuyAmount < order.buyAmount ||
            executedSellAmount > order.sellAmount ||
            (order.kind === "sell" && executedSellAmount !== order.sellAmount)
          : executedBuyAmount !== 0n || executedSellAmount !== 0n;
      if (inconsistent)
        return {
          detail: phrase(
            "The orderbook reported inconsistent fill amounts. Check the order on CoW Explorer.",
          ),
          end: "failed",
          sure: true,
        };
      switch (status) {
        case "fulfilled": {
          const trade = traded(executedSellAmount, executedBuyAmount, tokens);
          return {
            over: 1,
            detail: trade
              ? phrase("Filled: $trade", { trade })
              : phrase("Filled"),
            end: "done",
          };
        }
        case "cancelled":
          return { detail: phrase("Cancelled"), end: "stopped" };
        case "expired":
          return {
            detail: phrase("Expired without a fill"),
            end: "failed",
            sure: true,
            skipped: true,
          };
        case "presignaturePending":
          return {
            over: 0,
            detail: phrase("$status", { status: PRESIGNING }),
            eta,
          };
        default:
          return { over: 0, detail: phrase("$status", { status: OPEN }), eta };
      }
    },
  };
}
