import {
  bytes,
  chainLabel,
  defineHelper,
  ErrorException,
  fetchAddressTransactions,
  hasEtherscanAccess,
  resolveChainId,
} from "@evmcrispr/sdk";
import type { Address } from "viem";
import type Receipts from "..";

export default defineHelper({
  name: "txs",
  batchable: false,
  experimental: true,
  description:
    "Most recent transaction hashes sent to or from an address, newest first. Inspect individual entries with @receipts:tx. Needs an explorer API (Etherscan key or a chain with a Blockscout instance): plain RPC cannot list per-address history.",
  returnType: "array",
  args: [
    { name: "address", type: "address", description: "Address to list" },
    {
      name: "chain",
      type: "chain",
      optional: true,
      description: "Chain to look on (default: current chain)",
    },
    {
      name: "limit",
      type: "number",
      optional: true,
      description: "Maximum number of transactions (default 10, max 50)",
    },
  ],
  async run(
    module: Receipts,
    { address: { value: address }, chain: chainArg, limit },
  ) {
    const chain = chainArg?.toString();

    const chainId =
      chain !== undefined ? resolveChainId(chain) : await module.getChainId();
    const count = Math.min(Number(limit ?? 10), 50);
    if (count < 0)
      throw new ErrorException("Transaction history limit cannot be negative");

    // TODO(backlog): probe the RPC for ots_* (Otterscan) / trace_filter
    // support before falling back to explorer APIs, so @txs works keylessly
    // against Erigon-family nodes.
    const txs = await fetchAddressTransactions(
      chainId,
      address as Address,
      count,
      module.context.signal,
    );
    if (txs === null) {
      throw new ErrorException(
        hasEtherscanAccess()
          ? `could not fetch the transaction history of ${address} on ${chainLabel(chainId)} — the explorer request failed`
          : `no explorer available for ${chainLabel(chainId)} — transaction history needs an Etherscan API key or a chain with a Blockscout instance`,
      );
    }
    return txs.map((tx) => bytes(tx.hash));
  },
});
