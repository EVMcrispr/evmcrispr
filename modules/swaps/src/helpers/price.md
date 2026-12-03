---
title: "@swaps:price"
---

Spot price of 1 whole tokenA, expressed in base units of tokenB (the quote for selling 1 tokenA). Compare it against @token:amount(tokenB ...) values.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

**Returns**: `number`

## Syntax

```evml
@swaps:price(tokenA tokenB only:<value> via:<value>)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `tokenA` | `address` | Token being priced |
| `tokenB` | `address` | Token the price is denominated in |
| `only:` | `array` | Sources to search, like [uniswap sushiswap] (default: every source on the chain) |
| `via:` | `array` | A route to quote instead of a searched one, as swap's --via takes it |

<!-- HAND-WRITTEN -->

## See Also

- [@swaps:quote](quote.md): the same quote for any amount.
