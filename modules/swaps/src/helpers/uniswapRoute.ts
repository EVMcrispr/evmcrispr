import {
  chainLabel,
  dataOf,
  defineHelper,
  ErrorException,
  Num,
} from "@evmcrispr/sdk";
import type Swaps from "..";
import { fetchUniswapRoute, UNISWAP_API_CHAINS } from "../route/uniswap-api";

export default defineHelper({
  name: "uniswapRoute",
  batchable: false,
  description:
    "The route Uniswap's Trading API finds for a swap, which may split the input between paths, as the pools --via takes. Needs $swaps:uniswapApiKey.",
  returnType: "array",
  args: [
    {
      name: "amount",
      type: "number",
      description:
        "Amount to swap, in base units: of tokenIn to sell, or of tokenOut to buy with exactOut:true",
    },
    { name: "tokenIn", type: "address", description: "Token to sell" },
    { name: "tokenOut", type: "address", description: "Token to buy" },
    {
      name: "exactOut",
      type: "bool",
      namedOnly: true,
      description:
        "Route an exact output (for swap-to) instead of an exact input",
    },
  ],
  async run(
    module: Swaps,
    {
      amount,
      tokenIn: { value: tokenIn },
      tokenOut: { value: tokenOut },
      exactOut,
    },
  ) {
    const value = Num(amount).toBigInt();
    if (value <= 0n)
      throw new ErrorException("<amount> must be greater than zero");
    const chainId = await module.getChainId();
    if (!UNISWAP_API_CHAINS.has(chainId))
      throw new ErrorException(
        `Uniswap's API does not route on ${chainLabel(chainId)}`,
      );
    return (
      await fetchUniswapRoute(module, {
        chainId,
        tokenIn,
        tokenOut,
        amount: value,
        kind: exactOut === true ? "exactOut" : "exactIn",
      })
    ).map(dataOf);
  },
});
