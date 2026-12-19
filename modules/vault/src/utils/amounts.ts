import { ErrorException } from "@evmcrispr/sdk";
import type { Address } from "viem";
import { zeroAddress } from "viem";

/** ERC-4626 vaults hold ERC-20 assets; the native token has no vault. */
export function rejectNative(vault: Address): void {
  if (vault === zeroAddress) {
    throw new ErrorException(
      "ERC-4626 vaults hold ERC-20 assets; the native token has no vault. Wrap it first with swaps:wrap (WETH, WXDAI...)",
    );
  }
}
