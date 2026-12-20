import { ErrorException, Num } from "@evmcrispr/sdk";
import { isRuntimeValue, type RuntimeValue } from "@evmcrispr/sdk/onchain";

/**
 * Parse an amount arg declared as ["command", "number"]: the bareword `max`
 * arrives as the raw string, anything else must interpret as a non-negative
 * number. Zero is allowed so commands can no-op on it — scripts like
 * `stake @giveth:claimable()` shouldn't need an `if` guard around them.
 */
export function parseAmountOrMax(
  value: unknown,
): bigint | "max" | RuntimeValue {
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
  const amount = number.toBigInt();
  if (amount < 0n) {
    throw new ErrorException("<amount> must not be negative");
  }
  return amount;
}

/** Parse `--tip` (a percentage, 0-100) into the tip amount for `amount`. */
export function tipAmount(amount: bigint, tip: unknown): bigint {
  const percent = Number(tip);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw new ErrorException("--tip must be a percentage between 0 and 100");
  }
  return (amount * BigInt(Math.round(percent * 100))) / 10000n;
}
