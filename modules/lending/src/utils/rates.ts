import {
  add,
  div,
  pow,
  sub,
  type Value,
  type ValueInput,
} from "@evmcrispr/sdk/onchain";

const SECONDS_PER_YEAR = 31_536_000n;

/** What a rate per second grows to in a year, without the principal. The
 *  protocols accrue every second, in the decimals of the rate. */
export const compounded = (perSecond: ValueInput): Value =>
  sub(pow(add(1n, perSecond), SECONDS_PER_YEAR), 1n);

/** The same for a rate per year, as Aave quotes it. */
export const compoundedApr = (apr: ValueInput): Value =>
  compounded(div(apr, SECONDS_PER_YEAR));
