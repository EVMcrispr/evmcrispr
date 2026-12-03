---
title: "@swaps:quote"
---

Expected output of an exact-in swap, in base units of tokenOut. Quotes the route swap would take (or the one given), so it feeds --min directly.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

**Returns**: `number`

## Syntax

```evml
@swaps:quote(amountIn tokenIn tokenOut only:<value> via:<value>)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `amountIn` | `number` | Amount of tokenIn to sell, in base units (wei) |
| `tokenIn` | `address` | Token to sell |
| `tokenOut` | `address` | Token to buy |
| `only:` | `array` | Sources to search, like [uniswap sushiswap] (default: every source on the chain) |
| `via:` | `array` | A route to quote instead of a searched one, as swap's --via takes it |

## Examples

```evml
# Print the expected GNO output for 100 WXDAI (on Gnosis)
print "GNO out:" @swaps:quote(100e18 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb)
```

<!-- HAND-WRITTEN -->

## Quoting a source or a route

`only:` and `via:` quote what `swaps:swap` would run with `--only` and
`--via`:

```evml
load swaps

# Honeyswap's quote alone, then the route through one SushiSwap pair (on Gnosis)
print @swaps:quote(100e18 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb only:[honeyswap])
print @swaps:quote(100e18 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb via:[[pool:0x0f9D54D9eE044220A3925f9b97509811924fD269]])
```

A split route is quoted path by path, each on its share of the amount.

## See Also

- [swaps:swap](../commands/swap.md)
- [@swaps:price](price.md)
