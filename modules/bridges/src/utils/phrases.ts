import type { Phrase } from "@evmcrispr/sdk";
import { chainName, explorerLink, phrase } from "@evmcrispr/sdk";
import type { SentTransfer } from "../adapters/types";

/** "Received 100 USDC", or where, when the amount is not known. */
export const received = ({ amount, dstChainId }: SentTransfer): Phrase =>
  amount
    ? phrase("Received $amount", { amount })
    : phrase("Received on $chain", { chain: chainName(dstChainId) });

/** A box's link to a transaction on `chainId`'s explorer, if both exist. */
export function txLink(
  label: string,
  chainId: number,
  hash: string | null | undefined,
): Record<string, string> | undefined {
  const link =
    hash && /^0x[0-9a-f]{64}$/i.test(hash)
      ? explorerLink(chainId, "tx", hash)
      : undefined;
  return link ? { [label]: link } : undefined;
}
