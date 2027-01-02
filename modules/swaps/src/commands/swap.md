---
title: "swaps:swap"
---

Sell an exact amount of one token for another on the best route across the chain's Uniswap-compatible pools, approving the router automatically when needed. Slippage protection comes from --min, or --slippage applied to a quote (default 0.5%).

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
| `to` | `keyword` | Build time | Keyword `to` |
| `tokenOut` | `address` | Build time | Token to buy |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--min` | `number` | Runtime in smart blocks | Minimum output in base units (overrides --slippage) |
| `--slippage` | `number` | Build time | Maximum slippage vs. the quote, in percent (default 0.5) |
| `--only` | `array` | Build time | Sources to search, like [uniswap sushiswap] or [uniswap-v3]: a family name covers all its versions (default: every source on the chain) |
| `--via` | `array` | Build time | The route to swap through instead of a searched one: an array of pools ([pool:<address>] for a V2 or V3 pool, [out:<token> fee:<n> tickSpacing:<n> hooks:<address>] for a V4 pool), or of split paths [share:<weight> hops:[...]], as @swaps:uniswapRoute returns |
| `--to` | `address` | Runtime in smart blocks | Recipient of the output (defaults to the connected account) |
| `--deadline` | `number` | Runtime in smart blocks | Unix timestamp after which the swap reverts (default: 20 minutes after the latest block) |
| `--allowance` | `command \| number` | Runtime in smart blocks | What to do with the token allowance: `increase` (default) adds what is spent to it, `exact` makes it just that, an amount makes it that amount, `unlimited` has no limit, `keep` leaves it as it is |

## Examples

```evml
# Swap 100 WXDAI for GNO on Honeyswap only (Gnosis)
swaps:swap 100e18 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d to 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb --only [honeyswap]

# Swap on the best route across the chain's sources, capping slippage at 1% of the quote
swaps:swap 100e18 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d to 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb --slippage 1

# Swap 1 xDAI (native) for GNO, protected by @swaps:quote
swaps:swap 1e18 0x0000000000000000000000000000000000000000 to 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb --min @swaps:quote(1e18 0x0000000000000000000000000000000000000000 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb)
```

<!-- HAND-WRITTEN -->

## Where a swap finds its route

A swap searches every Uniswap-compatible source deployed on the chain:
Uniswap's V2, V3 and V4 pools, SushiSwap's V2 pairs and Honeyswap's. It
tries every path from the input to the output through the chain's common
tokens (on Ethereum WETH, USDC, USDT, DAI and WBTC), up to three hops, each
hop on the pool that gives the most, and ranks the paths by what they
deliver once their gas is paid. A pool that cannot take the whole amount
is skipped. Every quote is read from the chain, so a fork is routed like a
live chain, with its own balances and earlier swaps.

A route may mix Uniswap's versions: it then runs through the Universal
Router, which approves through Permit2. Any other route stays on one
source and runs through that source's own router: no router runs
SushiSwap's pairs and Uniswap's pools together.

`--only` narrows the search: `--only [sushiswap]` names a family (all its
versions), `--only [uniswap-v3]` one version. Without it, every source on
the chain is searched.

## A route given with `--via`

`--via` swaps through the pools it names instead of searching:

```evml
# A V3 pool, then a V4 pool with its hooks
swaps:swap 1e18 @token(WETH) to @token(WBTC) --via [[pool:0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640] [out:@token(WBTC) fee:500 tickSpacing:10 hooks:0x0000000000000000000000000000000000000000]]
```

A V2 pair or a V3 pool is given by its address (`[pool:<address>]`, or the
bare address); it must be the pool its factory knows, and the factory one
of the chain's sources. A V4 pool is given by its key: the token it pays
out, its fee, its tick spacing and its hooks (`in:` too, when it takes the
other form of the native currency than the one the path holds); it must
be initialised. A split route is an array of `[share:<weight> hops:[...]]`
paths. Weights must be positive whole numbers. Each path must receive at
least one base unit, and the last gets any remainder from rounding. The
recipient receives the combined output, subject to the minimum.
@swaps:uniswapRoute returns the route Uniswap's API finds in this form, so
its splits and hooked pools can be checked, quoted and run here (with no
bound, the given route is quoted for `--slippage`):

```evml
set $swaps:uniswapApiKey "<key>"
set $route @swaps:uniswapRoute(20e18 @token(ETH) @token(WBTC))
swaps:swap 20e18 @token(ETH) to @token(WBTC) --via $route --slippage 1
```

A pool with hooks runs the hooks contract during the swap: name only
hooks you trust.

## Amounts known when the script runs

Inside a smart batch, the amount, the bound, the recipient and the
deadline may come from earlier calls (`@balance!(...)`, captured
outputs). The route cannot be searched then: give it with `--via`, and
the bound with `--min`.

The minimum output must be at least one base unit, including after applying
slippage. A fixed deadline that has already passed on the chain stops the
command before approval. In a smart batch, live options are read before
approval and the router enforces the deadline when the swap runs.

## See Also

- [swaps:swap-to](swap-to.md)
- [@swaps:quote](../helpers/quote.md)
- [@swaps:uniswapRoute](../helpers/uniswapRoute.md)
- [cow:sell](../../../cow/src/commands/sell.md): an order on CoW Protocol instead of a swap in this transaction.
