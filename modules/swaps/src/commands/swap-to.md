---
title: "swaps:swap-to"
---

Buy an exact amount of a token, spending as little as possible of another. The input is capped by --max, or --slippage applied to a quote (default 0.5%). Unspent input is refunded by the venue.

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
| `from` | `command` | Build time | Keyword `from` |
| `tokenIn` | `address` | Build time | Token to spend (use @token(SYM); the native token resolves to the zero address) |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--fee` | `number` | Build time | Explicit single-pool V3/V4 fee tier; required when a runtime amount cannot be quoted |
| `--max` | `number` | Runtime in smart blocks | Maximum input in base units (overrides --slippage) |
| `--slippage` | `number` | Build time | Maximum slippage vs. the quote, in percent (default 0.5) |
| `--using` | `swap-venue` | Build time | Venue: Delora, Uniswap, UniswapAPI, UniswapV4, UniswapV3, UniswapV2, Honeyswap, SushiSwap, or Balancer (default: the best venue available on the chain) |
| `--to` | `address` | Runtime in smart blocks | Recipient of the output (defaults to the connected account) |
| `--deadline` | `number` | Runtime in smart blocks | Unix timestamp after which the swap reverts (default: 20 minutes after the latest block) |
| `--no-approve` | `bool` | Build time | Skip the automatic allowance check and approve action |

## Examples

```evml
# Buy exactly 1 GNO with WXDAI on Honeyswap (Gnosis), spending at most the quote plus 0.5%
swaps:swap-to 1e18 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb from 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d --using Honeyswap
```

<!-- HAND-WRITTEN -->

## Uniswap routes

`--using Uniswap` routes the way the Uniswap app does, short of splitting
an order: every path from the input to the output through the chain's
common tokens (on Ethereum WETH, USDC, USDT, DAI and WBTC), up to three
hops, each hop on the pool that gives the most among the V2 pair, the V3
fee tiers and the hookless V4 pools. Paths are ranked by what they deliver
once their gas is paid. A route may mix versions: it then runs through the
Universal Router, which approves through Permit2. A route on V2 or V3 alone
runs through that version's own router. An exact-output swap stays on one
version. A pool that cannot take the whole amount is skipped: its quote is
what part of the input would fetch, and the router would leave the rest.
Every quote is read from the chain, so a fork is routed like a live chain.

`UniswapV2`, `UniswapV3` and `UniswapV4` search the same way within their
own version.

`--using UniswapAPI` asks Uniswap's Trading API, the router behind the
app, which may also split an order between routes. It needs an API key
from the Uniswap developer portal, set with `set $swaps:uniswapApiKey
"<key>"`. Its swaps are on-chain only (an order the API would fill off-chain
needs a signature and is refused) and use no Permit2 signature: the sender
approves the API's proxy, so a Safe or any other contract can swap through
it. `--min` and `--slippage` set the API's own bound, never looser than
asked.

## Inside a simulation

`sim:fork` picks the same venue a live run would. Delora, UniswapAPI and
Balancer quote against the live chain, not the fork, so their route does not see
the fork's own changes (balances set with `sim:set-balance`, earlier
swaps); it runs on the fork against the router's bounds like any call.

## See Also
