import { ErrorException } from "@evmcrispr/sdk";
import type { Address } from "viem";
import { zeroAddress } from "viem";

/** Lending pools take the wrapped token; the native token has no reserve. */
export function rejectNative(token: Address): void {
  if (token === zeroAddress) {
    throw new ErrorException(
      "lending markets take the wrapped token (WETH, WXDAI...); wrap the native token first with swaps:wrap",
    );
  }
}
