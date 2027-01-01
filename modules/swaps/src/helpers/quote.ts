import { defineHelper, Num } from "@evmcrispr/sdk";
import { parseAmount } from "@evmcrispr/sdk/onchain";
import type Swaps from "..";
import { quoteFor } from "../utils/quote";

export default defineHelper({
  name: "quote",
  batchable: false,
  description:
    "Expected output of an exact-in swap, in base units of tokenOut. Quotes the route swap would take (or the one given), so it feeds --min directly.",
  returnType: "number",
  args: [
    {
      name: "amountIn",
      type: "number",
      description: "Amount of tokenIn to sell, in base units (wei)",
    },
    { name: "tokenIn", type: "address", description: "Token to sell" },
    { name: "tokenOut", type: "address", description: "Token to buy" },
    {
      name: "only",
      type: "array",
      namedOnly: true,
      description:
        "Sources to search, like [uniswap sushiswap] (default: every source on the chain)",
    },
    {
      name: "via",
      type: "array",
      namedOnly: true,
      description:
        "A route to quote instead of a searched one, as swap's --via takes it",
    },
  ],
  async run(
    module: Swaps,
    {
      amountIn,
      tokenIn: { value: tokenIn },
      tokenOut: { value: tokenOut },
      only,
      via,
    },
  ) {
    const amount = parseAmount(amountIn, undefined, "<amountIn>");
    const quote = await quoteFor(
      module,
      { tokenIn, tokenOut, amount },
      { only, via },
    );
    return Num.fromBigInt(quote.amountOut);
  },
});
