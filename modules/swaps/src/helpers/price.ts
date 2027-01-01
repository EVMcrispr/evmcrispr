import { defineHelper, Num } from "@evmcrispr/sdk";
import { parseAbiItem, zeroAddress } from "viem";
import type Swaps from "..";
import { quoteFor } from "../utils/quote";

const decimalsAbi = parseAbiItem("function decimals() view returns (uint8)");

export default defineHelper({
  name: "price",
  batchable: false,
  description:
    "Spot price of 1 whole tokenA, expressed in base units of tokenB (the quote for selling 1 tokenA). Compare it against @token:amount(tokenB ...) values.",
  returnType: "number",
  args: [
    { name: "tokenA", type: "address", description: "Token being priced" },
    {
      name: "tokenB",
      type: "address",
      description: "Token the price is denominated in",
    },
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
    { tokenA: { value: tokenA }, tokenB: { value: tokenB }, only, via },
  ) {
    let decimals: number;
    if (tokenA === zeroAddress) {
      const chain = await module.getChain();
      decimals = chain?.nativeCurrency.decimals ?? 18;
    } else {
      const client = await module.getClient();
      decimals = await client.readContract({
        address: tokenA,
        abi: [decimalsAbi],
        functionName: "decimals",
      });
    }
    const quote = await quoteFor(
      module,
      { tokenIn: tokenA, tokenOut: tokenB, amount: 10n ** BigInt(decimals) },
      { only, via },
    );
    return Num.fromBigInt(quote.amountOut);
  },
});
