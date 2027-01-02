import type { Address } from "viem";
import { ErrorException } from "../errors";
import type { Module } from "../Module";
import { asNum } from "./compare";
import type { Num } from "./Num";

const BPS = 10_000n;

/** Round the exact percentage to the nearest basis point, halves up. */
export function pctToBps(pct: number | Num, name = "--slippage"): number {
  const n = asNum(pct);
  if (!n || n.num < 0n || n.num > 100n * n.den) {
    throw new ErrorException(
      `${name} must be a percentage between 0 and 100, got ${n && !n.isInteger() ? n.toFractionString() : pct}`,
    );
  }
  return Number((100n * n.num + n.den / 2n) / n.den);
}

/** Lower an expected output by a slippage tolerance (rounds down). */
export function applySlippageDown(amount: bigint, bps: number): bigint {
  return (amount * (BPS - BigInt(bps))) / BPS;
}

/** Raise an expected input by a slippage tolerance (rounds up). */
export function applySlippageUp(amount: bigint, bps: number): bigint {
  return (amount * (BPS + BigInt(bps)) + BPS - 1n) / BPS;
}

const DEADLINE_SECONDS = 1200n;

/** When an order without a `--deadline` expires: 20 minutes after the latest
 *  block, whose time is also right on a fork that was moved on. */
export async function defaultDeadline(module: Module): Promise<bigint> {
  const { timestamp } = await (await module.getClient()).getBlock();
  return timestamp + DEADLINE_SECONDS;
}

/** Canonical wrapped-native token per chain (WETH, WXDAI, WPOL...). */
export const WRAPPED_NATIVE: Record<number, Address> = {
  1: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", // WETH
  10: "0x4200000000000000000000000000000000000006", // WETH (OP Stack predeploy)
  100: "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d", // WXDAI
  137: "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270", // WPOL (ex-WMATIC)
  8453: "0x4200000000000000000000000000000000000006", // WETH (OP Stack predeploy)
  42161: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1", // WETH
};
