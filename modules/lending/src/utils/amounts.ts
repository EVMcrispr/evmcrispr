import { ErrorException, type Module } from "@evmcrispr/sdk";
import {
  boundedRuntimeAmount,
  isRuntimeValue,
  type SmartAmount,
} from "@evmcrispr/sdk/onchain";
import type { Address } from "viem";
import { maxUint256, zeroAddress } from "viem";

/** Reserve the all-ones word for intentional full-balance operations.
 * Comet treats it as repay-all on supply and withdraw-all on borrow. */
export function explicitAmount(
  module: Module,
  amount: SmartAmount,
): SmartAmount {
  if (isRuntimeValue(amount))
    return boundedRuntimeAmount(module, amount, 1n, maxUint256 - 1n);
  if (amount === maxUint256)
    throw new ErrorException(
      "An explicit lending amount must be below the maximum uint256. Use lending:repay max or lending:withdraw max for a full balance.",
    );
  return amount;
}

/** Lending pools take the wrapped token; the native token has no reserve. */
export function rejectNative(token: Address): void {
  if (token === zeroAddress) {
    throw new ErrorException(
      "lending markets take the wrapped token (WETH, WXDAI...); wrap the native token first with swaps:wrap",
    );
  }
}
