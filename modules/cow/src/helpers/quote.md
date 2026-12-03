---
title: "@cow:quote"
---

What CoW's orderbook quotes for selling an exact amount, in base units of tokenOut, after its fee: the basis of a cow:sell --min.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

**Returns**: `number`

## Syntax

```evml
@cow:quote(amountIn tokenIn tokenOut)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `amountIn` | `number` | Amount of tokenIn to sell, in base units (wei) |
| `tokenIn` | `address` | ERC-20 token to sell |
| `tokenOut` | `address` | Token to buy |

<!-- HAND-WRITTEN -->

## Examples

```evml
load cow

# A sell order at most 1% under CoW's quote for 100 WXDAI (on Gnosis)
set $min @calc(@cow:quote(100e18 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb) * 99 / 100)
cow:sell 100e18 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d to 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb --min $min
```

## See Also

- [cow:sell](../commands/sell.md)
