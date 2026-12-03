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
| `--using` | `swap-venue` | Build time | Venue: Delora, Uniswap, UniswapAPI, UniswapV4, UniswapV3, UniswapV2, Honeyswap, SushiSwap, Balancer, or CoWSwap (default: the best venue available on the chain) |
| `--to` | `address` | Runtime in smart blocks | Recipient of the output (defaults to the connected account) |
| `--deadline` | `number` | Runtime in smart blocks | Unix timestamp after which the swap reverts (default: 20 minutes after the latest block; 7 days for a CoWSwap order a contract pre-signs) |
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

## CoWSwap orders

`--using CoWSwap` places an order on the CoW orderbook instead of
swapping in a transaction. An account signs its order off-chain when the
script runs, so its swap cannot go inside a batch. A contract (a Safe in
`safe:execute`, a DAO, a smart wallet) cannot sign: its order is posted
pre-signed, and the block gains the relayer approval and a
`setPreSignature` call on the settlement. The order can only be filled once
the contract has sent them, and it lapses at its deadline if it never does.
Without `--deadline`, a pre-signed order stays valid for 7 days, not 20
minutes, so a Safe can collect its owners' signatures and another owner can
execute the proposal later; the orderbook sets no limit to it.

The order's status box ("CoWSwap 100 WXDAI → GNO") follows it on the
orderbook until it ends: waiting for its owner to pre-sign it, open with
the time left before it expires, then filled (what it sold and bought, and
the price), cancelled or expired. It links to the order on CoW Explorer.

Inside `sim:fork` nothing is signed or posted. The quote still comes from
the live orderbook, the account's own calls run on the fork as they would
live, and a stand-in solver fills the order through the settlement
contract, at its limit: the worst price the order accepts. A contract's
order is filled once its `setPreSignature` has run on the fork; an
account's right after its approval. The settlement checks what it checks
live (the pre-signature, the relayer allowance, the balance, `--deadline`),
so a script that would leave its order unfillable fails in the simulation.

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
