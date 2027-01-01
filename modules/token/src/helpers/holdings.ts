import {
  chainLabel,
  defineHelper,
  address as evmlAddress,
  fetchTokenHoldings,
  resolveChainId,
} from "@evmcrispr/sdk";
import type { Address } from "viem";
import type Token from "..";
import { HOLDINGS_ERRORS } from "../holdings/errors";

export default defineHelper({
  name: "holdings",
  batchable: false,
  experimental: true,
  description:
    "Addresses of the ERC-20 tokens an account holds with a nonzero balance, as indexed by the chain's explorer. Read live amounts with @balance before spending them. Needs a chain with a Blockscout instance: plain RPC cannot list what an address holds.",
  returnType: "array",
  args: [
    { name: "address", type: "address", description: "Account to inspect" },
    {
      name: "chain",
      type: "chain",
      optional: true,
      description: "Chain to look on (default: current chain)",
    },
  ],
  errors: HOLDINGS_ERRORS,
  async run(
    module: Token,
    { address: { value: address }, chain: chainArg },
    { fail },
  ) {
    const chain = chainArg?.toString();

    const chainId =
      chain !== undefined ? resolveChainId(chain) : await module.getChainId();
    // `null` is the only "this chain has no explorer" answer: a failing
    // request throws, and is no business of a NoExplorer capture.
    const holdings = await fetchTokenHoldings(
      chainId,
      address as Address,
      module.context.signal,
    );
    // `fail` never returns; `return` says so to the type checker too.
    if (holdings === null)
      return fail(
        "NoExplorer",
        { chainId },
        `could not list the tokens of ${address} on ${chainLabel(chainId)} — token holdings need a chain with a Blockscout instance`,
      );
    return holdings.map((holding) => evmlAddress(holding.token));
  },
});
