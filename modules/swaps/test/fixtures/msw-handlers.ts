import { HttpResponse, http } from "@evmcrispr/test-utils/msw/server";

/** A pool route Uniswap's Trading API answers with (mainnet, recorded
 *  2026-12-03): 1 ETH to USDC, split between two V4 pools. */
export const UNISWAP_API_ROUTE = [
  [
    {
      type: "v4-pool",
      address:
        "0x00b9edc1583bf6ef09ff3a09f6c23ecb57fd7d0bb75625717ec81eed181e22d7",
      tokenIn: { address: "0x0000000000000000000000000000000000000000" },
      tokenOut: { address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
      fee: "100",
      tickSpacing: "1",
      hooks: "0x0000000000000000000000000000000000000000",
      amountIn: "300000000000000000",
      amountOut: "484332853",
    },
  ],
  [
    {
      type: "v4-pool",
      address:
        "0x21c67e77068de97969ba93d4aab21826d33ca12bb9f565d8496e8fda8a82ca27",
      tokenIn: { address: "0x0000000000000000000000000000000000000000" },
      tokenOut: { address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
      fee: "500",
      tickSpacing: "10",
      hooks: "0x0000000000000000000000000000000000000000",
      amountIn: "700000000000000000",
      amountOut: "1129103988",
    },
  ],
];

export const swapServiceHandlers = [
  http.post("https://trade-api.gateway.uniswap.org/v1/quote", ({ request }) =>
    request.headers.get("x-api-key")
      ? HttpResponse.json({
          routing: "CLASSIC",
          quote: { route: UNISWAP_API_ROUTE },
        })
      : HttpResponse.json({ detail: "Unauthorized" }, { status: 401 }),
  ),
];
