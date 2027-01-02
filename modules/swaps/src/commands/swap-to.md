---
title: "swaps:swap-to"
---

Buy an exact amount of a token, spending as little as possible of another, on the best route across the chain's Uniswap-compatible pools. The input is capped by --max, or --slippage applied to a quote (default 0.5%). Unspent input is refunded by the router.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Supports runtime fields inside smart blocks. Use explicit `@helper!` expressions or captured outputs; other fields are evaluated at build time.

## Syntax

```evml
swaps:swap-to <amountOut> <tokenOut> <from> <tokenIn>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `amountOut` | `number` | Runtime in smart blocks | Exact amount of tokenOut to buy, in base units (wei) |
| `tokenOut` | `address` | Build time | Token to buy |
| `from` | `keyword` | Build time | Keyword `from` |
| `tokenIn` | `address` | Build time | Token to spend (use @token(SYM); the native token resolves to the zero address) |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--max` | `number` | Runtime in smart blocks | Maximum input in base units (overrides --slippage) |
| `--slippage` | `number` | Build time | Maximum slippage vs. the quote, in percent (default 0.5) |
| `--only` | `array` | Build time | Sources to search, like [uniswap sushiswap] or [uniswap-v3]: a family name covers all its versions (default: every source on the chain) |
| `--via` | `array` | Build time | The route to swap through instead of a searched one: an array of pools ([pool:<address>] for a V2 or V3 pool, [out:<token> fee:<n> tickSpacing:<n> hooks:<address>] for a V4 pool), or of split paths [share:<weight> hops:[...]], as @swaps:uniswapRoute returns |
| `--to` | `address` | Runtime in smart blocks | Recipient of the output (defaults to the connected account) |
| `--deadline` | `number` | Runtime in smart blocks | Unix timestamp after which the swap reverts (default: 20 minutes after the latest block) |
| `--allowance` | `command \| number` | Runtime in smart blocks | What to do with the token allowance: `increase` (default) adds what is spent to it, `exact` makes it just that, an amount makes it that amount, `unlimited` has no limit, `keep` leaves it as it is |

## Examples

```evml
# Buy exactly 1 GNO with WXDAI on Honeyswap (Gnosis), spending at most the quote plus 0.5%
swaps:swap-to 1e18 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb from 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d --only [honeyswap]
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
SushiSwap's pairs and Uniswap's pools together. An exact output stays on
one source and, on Uniswap, one version, and takes one path.

`--only` narrows the search: `--only [sushiswap]` names a family (all its
versions), `--only [uniswap-v3]` one version. Without it, every source on
the chain is searched.

## A route given with `--via`

`--via` swaps through the pools it names instead of searching:

```evml
# Buy WETH through a V4 pool that pays ETH
swaps:swap-to 1e15 @token(WETH) from @token(USDC) --via [[out:@token(ETH) fee:500 tickSpacing:10]] --max 100e6
```

A V2 pair or a V3 pool is given by its address (`[pool:<address>]`, or the
bare address); it must be the pool its factory knows, and the factory one
of the chain's sources. A V4 pool is given by its key: the token it pays
out, its fee, its tick spacing and its hooks (`in:` too, when it takes the
other form of the native currency than the one the path holds); it must
be initialised. A split route sells an exact input only: `swap-to` takes one path.

If a V4 pool takes the other form of the native currency, the router
converts the maximum input and refunds the unspent amount in the original
currency. When the pool pays the other form, the router converts the output
before paying the recipient.

A pool with hooks runs the hooks contract during the swap: name only
hooks you trust.

## Amounts known when the script runs

Inside a smart batch, the amount, the bound, the recipient and the
deadline may come from earlier calls (`@balance!(...)`, captured
outputs). The route cannot be searched then: give it with `--via`, and
the bound with `--max`.

The maximum input must be at least one base unit, including after applying
slippage. A fixed deadline that has already passed on the chain stops the
command before approval. In a smart batch, live options are read before
approval and the router enforces the deadline when the swap runs.

## See Also

- [swaps:swap](swap.md)
- [@swaps:quote](../helpers/quote.md)
- [@swaps:uniswapRoute](../helpers/uniswapRoute.md)
- [cow:buy](../../../cow/src/commands/buy.md): an order on CoW Protocol instead of a swap in this transaction.
