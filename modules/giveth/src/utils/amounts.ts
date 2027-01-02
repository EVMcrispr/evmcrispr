import { ErrorException, Num, pctToBps } from "@evmcrispr/sdk";
import { isRuntimeValue, type Live } from "@evmcrispr/sdk/onchain";
import { maxUint256 } from "viem";

/**
 * Parse an amount arg declared as ["command", "number"]: the bareword `max`
 * arrives as the raw string, anything else must interpret as a non-negative
 * number. Zero is allowed so commands can no-op on it — scripts like
 * `stake @giveth:claimable()` shouldn't need an `if` guard around them.
 */
export function parseAmountOrMax(value: unknown): bigint | "max" | Live {
  if (isRuntimeValue(value)) return value;
  if (value === "max") return "max";
  let number: Num;
  try {
    number = Num(value as string);
  } catch {
    throw new ErrorException(
      `<amount> must be a number or the keyword \`max\`, got ${value}`,
    );
  }
  if (number.num < 0n) {
    throw new ErrorException("<amount> must not be negative");
  }
  const amount = number.toBigInt();
  if (amount > maxUint256)
    throw new ErrorException("<amount> must fit in a uint256");
  return amount;
}

/** Parse `--tip` (a percentage, 0-100) into the tip amount for `amount`. */
export function tipAmount(amount: bigint, tip: Num): bigint {
  return (amount * BigInt(pctToBps(tip, "--tip"))) / 10000n;
}
