import type { Action } from "@evmcrispr/sdk";
import {
  chainLabel,
  ErrorException,
  encodeAction,
  WRAPPED_NATIVE,
} from "@evmcrispr/sdk";
import type { SmartAmount } from "@evmcrispr/sdk/onchain";
import type { Address } from "viem";
import { zeroAddress } from "viem";

export const isNative = (token: Address) => token === zeroAddress;

/** What a CoW order sells for the native token: it sells ERC-20s only. */
export function wrappedNative(chainId: number): Address {
  const wrapped = WRAPPED_NATIVE[chainId];
  if (!wrapped)
    throw new ErrorException(
      `no wrapped native token is known on ${chainLabel(chainId)}`,
    );
  return wrapped;
}

/** Deposits `amount` of the native token into its wrapped token. */
export const wrapAction = (chainId: number, amount: SmartAmount): Action =>
  encodeAction(wrappedNative(chainId), "deposit()", [], { value: amount });
