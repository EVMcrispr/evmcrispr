import { defineHelper, ErrorException, Num } from "@evmcrispr/sdk";
import type { Address } from "viem";
import type Cow from "..";
import { quoteOrder } from "../order/place";

export default defineHelper({
  name: "quote",
  batchable: false,
  description:
    "What CoW's orderbook quotes for selling an exact amount, in base units of tokenOut, after its fee: the basis of a cow:sell --min.",
  returnType: "number",
  args: [
    {
      name: "amountIn",
      type: "number",
      description: "Amount of tokenIn to sell, in base units (wei)",
    },
    { name: "tokenIn", type: "address", description: "ERC-20 token to sell" },
    { name: "tokenOut", type: "address", description: "Token to buy" },
  ],
  async run(
    module: Cow,
    { amountIn, tokenIn: { value: tokenIn }, tokenOut: { value: tokenOut } },
  ) {
    const amount = Num(amountIn).toBigInt();
    if (amount <= 0n) {
      throw new ErrorException("<amountIn> must be greater than zero");
    }
    let from: Address | undefined;
    try {
      from = await module.getSender();
    } catch {
      // The orderbook quotes without an owner too.
    }
    const quote = await quoteOrder(module, {
      chainId: await module.getChainId(),
      tokenIn,
      tokenOut,
      amount,
      kind: "exactIn",
      from,
    });
    return Num.fromBigInt(quote.amountOut);
  },
});
