import { defineCommand, ErrorException, fieldItem } from "@evmcrispr/sdk";
import type Swaps from "..";
import { runSwap } from "../utils/swap";

export default defineCommand<Swaps>({
  smartSupport: { kind: "runtime" },
  name: "swap-to",
  primaryCall: -1,
  description:
    "Buy an exact amount of a token, spending as little as possible of another, on the best route across the chain's Uniswap-compatible pools. The input is capped by --max, or --slippage applied to a quote (default 0.5%). Unspent input is refunded by the router.",
  args: [
    {
      name: "amountOut",
      runtime: true,
      snapshot: true,
      type: "number",
      description: "Exact amount of tokenOut to buy, in base units (wei)",
    },
    { name: "tokenOut", type: "address", description: "Token to buy" },
    { name: "from", type: "command", description: "Keyword `from`" },
    {
      name: "tokenIn",
      type: "address",
      description:
        "Token to spend (use @token(SYM); the native token resolves to the zero address)",
    },
  ],
  opts: [
    {
      name: "max",
      runtime: true,
      type: "number",
      description: "Maximum input in base units (overrides --slippage)",
    },
    {
      name: "slippage",
      type: "number",
      description: "Maximum slippage vs. the quote, in percent (default 0.5)",
    },
    {
      name: "only",
      type: "array",
      description:
        "Sources to search, like [uniswap sushiswap] or [uniswap-v3]: a family name covers all its versions (default: every source on the chain)",
    },
    {
      name: "via",
      type: "array",
      description:
        "The route to swap through instead of a searched one: an array of pools ([pool:<address>] for a V2 or V3 pool, [out:<token> fee:<n> tickSpacing:<n> hooks:<address>] for a V4 pool), or of split paths [share:<weight> hops:[...]], as @swaps:uniswapRoute returns",
    },
    {
      name: "to",
      type: "address",
      runtime: true,
      description:
        "Recipient of the output (defaults to the connected account)",
    },
    {
      name: "deadline",
      runtime: true,
      type: "number",
      description:
        "Unix timestamp after which the swap reverts (default: 20 minutes after the latest block)",
    },
    {
      name: "no-approve",
      type: "bool",
      description: "Skip the automatic allowance check and approve action",
    },
  ],
  completions: {
    from: () => [fieldItem("from")],
  },
  async run(
    module,
    { amountOut, tokenOut, from, tokenIn },
    { opts, interpreters, report },
  ) {
    if (from !== "from")
      throw new ErrorException(`expected keyword "from", got "${from}"`);
    return runSwap(
      module,
      { kind: "exactOut", amount: amountOut, tokenIn, tokenOut },
      opts,
      interpreters,
      report,
    );
  },
});
