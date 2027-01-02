import type { Phrase } from "@evmcrispr/sdk";
import { phrase, tokenAmount, tokenSymbol } from "@evmcrispr/sdk";

const MONTH = 2_592_000n;

/** "100 USDCx a month", read when it is shown: the symbol alone for a rate
 *  known only on chain. */
export const rateText = (token: unknown, rate: unknown): Phrase =>
  typeof rate === "bigint"
    ? phrase("$amount a month", { amount: tokenAmount(token, rate * MONTH) })
    : tokenSymbol(token);
