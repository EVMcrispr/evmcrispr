import type { Action } from "@evmcrispr/sdk";
import { chainLabel, ErrorException, encodeAction } from "@evmcrispr/sdk";
import type { Address } from "viem";
import { zeroAddress } from "viem";

/** The wrapped native token on each chain CoW serves (checksum, code and
 *  symbol checked on-chain). A CoW order sells ERC-20s only, so the native
 *  token is sold as this. */
export const WRAPPED_NATIVE: Record<number, Address> = {
  1: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", // WETH
  100: "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d", // WXDAI
  137: "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270", // WPOL
  8453: "0x4200000000000000000000000000000000000006", // WETH
  42161: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1", // WETH
};

export const isNative = (token: Address) => token === zeroAddress;

export function wrappedNative(chainId: number): Address {
  const wrapped = WRAPPED_NATIVE[chainId];
  if (!wrapped)
    throw new ErrorException(
      `no wrapped native token is known on ${chainLabel(chainId)}`,
    );
  return wrapped;
}

/** Deposits `amount` of the native token into its wrapped token. */
export const wrapAction = (chainId: number, amount: bigint): Action =>
  encodeAction(wrappedNative(chainId), "deposit()", [], { value: amount });

/** Whether `address` is a contract (a Safe, a DAO), not an account. An
 *  EIP-7702-delegated account (code 0xef0100…) is still an account. */
export async function isContract(
  client: { getCode(args: { address: Address }): Promise<string | undefined> },
  address: Address,
): Promise<boolean> {
  const code = await client.getCode({ address });
  return !!code && code !== "0x" && !code.startsWith("0xef0100");
}
