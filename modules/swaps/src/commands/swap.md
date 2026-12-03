---
title: "swaps:swap"
---

Sell an exact amount of one token for another on a DEX or aggregator, approving the venue automatically when needed. Slippage protection comes from --min, or --slippage applied to a quote (default 0.5%).

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Supports runtime fields inside smart blocks. Use explicit `@helper!` expressions or captured outputs; other fields are evaluated at build time.

## Syntax

```evml
swaps:swap <amount> <tokenIn> <to> <tokenOut>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `amount` | `number` | Runtime in smart blocks | Amount of tokenIn to sell, in base units (wei) |
| `tokenIn` | `address` | Build time | Token to sell (use @token(SYM); the native token resolves to the zero address) |
| `to` | `command` | Build time | Keyword `to` |
| `tokenOut` | `address` | Build time | Token to buy |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--fee` | `number` | Build time | Explicit single-pool V3/V4 fee tier; required when a runtime amount cannot be quoted |
| `--min` | `number` | Runtime in smart blocks | Minimum output in base units (overrides --slippage) |
| `--slippage` | `number` | Build time | Maximum slippage vs. the quote, in percent (default 0.5) |
| `--using` | `swap-venue` | Build time | Venue: Delora, UniswapV4, UniswapV3, UniswapV2, Honeyswap, SushiSwap, Balancer, or CoWSwap (default: the best venue available on the chain) |
| `--to` | `address` | Runtime in smart blocks | Recipient of the output (defaults to the connected account) |
| `--deadline` | `number` | Runtime in smart blocks | Unix timestamp after which the swap reverts (default: 20 minutes after the latest block) |
| `--no-approve` | `bool` | Build time | Skip the automatic allowance check and approve action |

## Examples

```evml
# Swap 100 WXDAI for GNO on Honeyswap (Gnosis)
swaps:swap 100e18 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d to 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb --using Honeyswap

# Swap using the chain default venue, capping slippage at 1% of the quote
swaps:swap 100e18 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d to 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb --slippage 1

# Swap 1 xDAI (native) for GNO, protected by @swaps:quote
swaps:swap 1e18 0x0000000000000000000000000000000000000000 to 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb --min @swaps:quote(1e18 0x0000000000000000000000000000000000000000 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb)
```

<!-- HAND-WRITTEN -->

## Inside a simulation

`sim:fork` picks the same venue a live run would. Delora and Balancer
quote against the live chain, not the fork, so their route does not see
the fork's own changes (balances set with `sim:set-balance`, earlier
swaps); it runs on the fork against the router's bounds like any call.

## See Also
