---
title: "@swaps:uniswapRoute"
---

The route Uniswap's Trading API finds for a swap, which may split the input between paths, as the pools --via takes. Needs $swaps:uniswapApiKey.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

**Returns**: `array`

## Syntax

```evml
@swaps:uniswapRoute(amount tokenIn tokenOut exactOut:<value>)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `amount` | `number` | Amount to swap, in base units: of tokenIn to sell, or of tokenOut to buy with exactOut:true |
| `tokenIn` | `address` | Token to sell |
| `tokenOut` | `address` | Token to buy |
| `exactOut:` | `bool` | Route an exact output (for swap-to) instead of an exact input |

<!-- HAND-WRITTEN -->

## Examples

```evml
load swaps
set $swaps:uniswapApiKey "<key>"

# Sell 20 ETH for WBTC on the route Uniswap's API finds (on Ethereum)
set $route @swaps:uniswapRoute(20e18 0x0000000000000000000000000000000000000000 0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599)
swaps:swap 20e18 0x0000000000000000000000000000000000000000 to 0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599 --via $route
```

## What is used from the API

Only the pools. The API's own transaction is not used: the swap is built
here from the route, every pool is checked on the chain (a V2 or V3 pool
must be its factory's, a V4 pool must exist), and the route is quoted on
the chain for the swap's bound. A route that splits the input comes back
as `[share:<weight> hops:[...]]` paths, the weight being what the API puts
through each; one path comes back as its pools. A split exact output
(`exactOut:true`) is refused, since a swap buys an exact amount on one
path.

The API routes on Ethereum, Optimism, Polygon, Base and Arbitrum. The key
comes from the Uniswap developer portal (developers.uniswap.org).

## See Also

- [swaps:swap](../commands/swap.md): `--via` and the records it takes.
