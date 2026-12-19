import type { Words } from "@evmcrispr/sdk";
import { words } from "@evmcrispr/sdk";

const MONTH = 2_592_000n;

/** "100 USDCx a month", read when it is shown: the symbol alone for a rate
 *  known only on chain. */
export const rateText = (token: unknown, rate: unknown): Words =>
  typeof rate === "bigint"
    ? words`${words.amount(token, rate * MONTH)} a month`
    : words.token(token);
