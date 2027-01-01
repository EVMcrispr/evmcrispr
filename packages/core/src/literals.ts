import { ErrorException, Num } from "@evmcrispr/sdk";
import type { NumericLiteralNode } from "@evmcrispr/sdk/host";

const SECONDS: Record<string, bigint> = {
  s: 1n,
  m: 60n,
  h: 3600n,
  d: 86400n,
  w: 604800n,
  mo: 2592000n,
  y: 31536000n,
};

/** A number of more digits is of no use, and could take minutes to compute. */
const MAX_POWER = 10_000;

export const outOfLimits = (n: NumericLiteralNode): boolean =>
  (n.power ?? 0) > MAX_POWER;

/** The exact value of a number literal: `1.5e18`, `2.5d`, `1000e18/mo`. */
export function literalNumber(n: NumericLiteralNode): Num {
  if (outOfLimits(n))
    throw new ErrorException(
      `${n.value}e${n.power} is out of limits: the largest exponent is ${MAX_POWER}`,
    );
  let value = Num.fromDecimalString(String(n.value));
  if (n.power) value = value.mul(Num(10n ** BigInt(n.power)));
  const seconds = Num.fromBigInt(SECONDS[n.timeUnit ?? "s"]);
  return n.perTime ? value.div(seconds) : value.mul(seconds);
}
