# swaps module

Token swaps on Uniswap-compatible pools (Uniswap V2/V3/V4, SushiSwap, Honeyswap), routed on-chain through common tokens and ranked after gas, plus wrap/unwrap and quotes.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

```evml
load swaps
```

## Configuration variables

Config variables are set with `set` (fully qualified, including the module prefix) and are only readable by their own module and the user script.

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `$swaps:uniswapApiKey` | `string` | — | API key for Uniswap's Trading API, which @swaps:uniswapRoute asks for a route, from the Uniswap developer portal. |

## Commands

| Command | Description |
|---------|-------------|
| [swaps:swap](src/commands/swap.md) | Sell an exact amount of one token for another on the best route across the chain's Uniswap-compatible pools, approving the router automatically when needed. Slippage protection comes from --min, or --slippage applied to a quote (default 0.5%). |
| [swaps:swap-to](src/commands/swap-to.md) | Buy an exact amount of a token, spending as little as possible of another, on the best route across the chain's Uniswap-compatible pools. The input is capped by --max, or --slippage applied to a quote (default 0.5%). Unspent input is refunded by the router. |
| [swaps:unwrap](src/commands/unwrap.md) | Unwrap the canonical wrapped-native token back into the native token (WETH to ETH, WXDAI to xDAI...). |
| [swaps:wrap](src/commands/wrap.md) | Wrap the native token into its canonical wrapped form (ETH to WETH, xDAI to WXDAI...). |

## Helpers

| Helper | Returns | Description |
|--------|---------|-------------|
| [@swaps:price](src/helpers/price.md) | `number` | Spot price of 1 whole tokenA, expressed in base units of tokenB (the quote for selling 1 tokenA). Compare it against @token:amount(tokenB ...) values. |
| [@swaps:quote](src/helpers/quote.md) | `number` | Expected output of an exact-in swap, in base units of tokenOut. Quotes the route swap would take (or the one given), so it feeds --min directly. |
| [@swaps:uniswapRoute](src/helpers/uniswapRoute.md) | `array` | The route Uniswap's Trading API finds for a swap, which may split the input between paths, as the pools --via takes. Needs $swaps:uniswapApiKey. |

