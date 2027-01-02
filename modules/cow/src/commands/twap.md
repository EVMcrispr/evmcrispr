---
title: "cow:twap"
---

Sell tokens in equal timed parts through CoW, from a Safe, which owns the order and keeps what it sells until each part fills: run it inside safe:execute. Requires --parts, --every and exactly one of --min, --min-price or --price-protection. Live preflight is required unless --offline is explicit.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: build-time inputs only. Only `max` is decided when the block runs: the schedule, the price and the tokens are set before.

## Syntax

```evml
cow:twap <amount> <tokenIn> <to> <tokenOut> [=> [$order]]
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `amount` | `command \| number` | Build time | Total sell amount in base units, or the keyword `max` for the Safe's whole balance (in a smart block, what it holds at that line); rounded down to a multiple of --parts, the remainder stays in the Safe |
| `tokenIn` | `address` | Build time | Token to sell; the zero address sells the native token, which the Safe wraps in the same transaction |
| `to` | `keyword` | Build time | Keyword `to` |
| `tokenOut` | `address` | Build time | ERC-20 token to buy |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--parts` | `number` | Build time | Required number of equal parts (at least 2) |
| `--every` | `number` | Build time | Required seconds between parts (1 to 31536000) |
| `--min` | `number` | Build time | Total minimum output if all parts fill; rounded up per part |
| `--min-price` | `number` | Build time | Minimum output in base units for each whole unit of the token sold; rounded up per part. The only limit for `max` in a smart block |
| `--price-protection` | `number` | Build time | Maximum decrease from a fresh per-part quote, in percent (0 to 99.99, exact basis points); freezes a fixed price limit |
| `--offline` | `bool` | Build time | Skip external quote, valuation and service checks; requires --min or --min-price and is mandatory inside sim:fork and for `max` in a smart block |
| `--allow-small-parts` | `bool` | Build time | Create the order even when a part is worth less than the network minimum order value; every other live check still runs |
| `--start` | `number` | Build time | Unix start timestamp; omitted or 0 starts when the registration transaction is mined |
| `--window` | `number` | Build time | Validity of each part in seconds; omitted or 0 uses the full interval |
| `--to` | `address` | Build time | Recipient of bought tokens (default: the Safe) |
| `--salt` | `bytes32` | Build time | Order salt (default: fresh random bytes32) |
| `--allowance` | `command \| number` | Runtime in smart blocks | What to do with the token allowance: `increase` (default) adds what is spent to it, `exact` makes it just that, an amount makes it that amount, `unlimited` has no limit, `keep` leaves it as it is |

## Outputs

Name them after the line with `=> [$name]`.

| Name | Type | Description |
|------|------|-------------|
| `order` | `bytes32` | The hash of the order |

## Errors

Failures this command declares. Capture them by name with the refusal arrows `=?!>` or `=!>` — see [Refusal captures](/language/captures/#refusal-captures).

| Error | Description |
|-------|-------------|
| `SameToken()` | The sell and buy token are the same |
| `NoBalance()` | The Safe holds none of the sell token |
| `Unfunded(uint256)` | The sell amount is below the requested number of parts, so a part would sell nothing |
| `BelowMinimum(uint256)` | A part is worth less than the network's minimum order value and --allow-small-parts is not set |
| `NoQuote()` | CoW declines to quote this token or order under a documented rejection code |

**`Unfunded(uint256)` fields**

| # | Field | Type | Description |
|---|-------|------|-------------|
| 1 | `parts` | `number` | Parts the order asks for, and its minimum base units |

**`BelowMinimum(uint256)` fields**

| # | Field | Type | Description |
|---|-------|------|-------------|
| 1 | `minimum` | `number` | Minimum value per part, in USDC base units |

<!-- HAND-WRITTEN -->

## Examples

```evml
load safe
load cow

set $safe 0x1111111111111111111111111111111111111111

# Sell 12 WXDAI of the Safe in three hourly parts; each filled part buys at
# least 0.01 GNO.
safe:execute $safe --allow-fallback-handler-to 0x2f55e8b20D0B9FEFA187AA7d00B6Cbe563605bF5 (
  cow:twap 12e18 @token(WXDAI) to @token(GNO) --parts 3 --every 3600 --min 3e16 => [$order]
)

print @cow:twapStatus($order)
```

## From a Safe

A TWAP is placed by a Safe, which owns the order and keeps what it sells: each
part is taken from the Safe only when it fills. Run the command inside
`safe:execute` or `safe:propose`, where `@sender` is the Safe. Anywhere else,
from an account or an Aragon agent, it is refused. An account that has no Safe
creates one once and funds it:

```evml
load safe
load cow

set $salt 1
set $safe @safe:address(@me $salt)
safe:new @me --salt $salt
exec @token(WXDAI) "transfer(address,uint256)" $safe 12e18

safe:execute $safe --allow-fallback-handler-to 0x2f55e8b20D0B9FEFA187AA7d00B6Cbe563605bF5 (
  cow:twap 12e18 @token(WXDAI) to @token(GNO) --parts 3 --every 3600 --min 3e16 => [$order]
)
```

A DAO places its TWAP from a Safe it controls, through that Safe.

If the Safe's fallback handler is not yet CoW's ExtensibleFallbackHandler, the
Safe transaction sets it and delegates the CoW settlement domain to
ComposableCoW; a Safe that already delegates that domain to another verifier is
refused. Replacing a Safe's fallback handler is reviewed before signing, so
the first TWAP of a Safe needs
`--allow-fallback-handler-to 0x2f55e8b20D0B9FEFA187AA7d00B6Cbe563605bF5` on `safe:execute` or `safe:propose`. The
transaction then adds the order's total to the allowance of CoW's vault relayer
and registers the order: what was allowed before may be for another CoW order
of the Safe. `--allowance exact` makes the allowance what the open orders of this
script sell, and `--allowance keep` leaves it as it is. Where the token has no
`increaseAllowance` and refuses to replace an allowance, like USDT, an approve
of zero comes first. Bought tokens go to `--to` or the Safe.

The order sells and buys ERC-20s. The native token (the zero address) is sold
as its wrapped token: the Safe deposits the amount in the same transaction
that registers the order, and `max` of the native token wraps all the Safe
holds of it.

The command reads quotes and service data but does not sign or submit child
orders: it returns ordinary calls of the Safe, so it works in proposals and
chain-fork simulations. CoW's watchtower observes the registration event and
submits the individual orders later. A successful simulation demonstrates
registration and validity, not future solver fills.

## Amounts and refusals

`--min` is the total minimum **if all parts fill**. It is divided by the number
of parts and rounded upward. Every part sells the same amount, so the sell
amount is rounded **down** to a multiple of the part count; the few base units
left over stay in the Safe, and the order's box says how many. The keyword `max`
sells the Safe's whole balance, read when the script builds: the balance
before the Safe transaction executes, so keep one `max` order per token.

`--min-price` is the least that **each whole unit sold** buys, in base units of
the bought token: `--min-price 3e15` asks for 0.003 GNO for each WXDAI. A part's
minimum is rounded upward, and never less than one base unit.

## All the Safe holds when it runs

In a smart block, `max` is what the Safe holds when the block reaches the line,
not when the script was written. Tokens that arrive before a proposal is
executed are sold too, and so is what an earlier line of the block brings:

```evml
load safe
load cow
set $safe 0x1111111111111111111111111111111111111111
safe:execute $safe --allow-fallback-handler-to 0x2f55e8b20D0B9FEFA187AA7d00B6Cbe563605bF5 !(
  cow:twap max @token(WXDAI) to @token(GNO) --parts 3 --every 3600 --min-price 3e15 --offline true => [$order!]
  assert [0xfdaFc9d1902f4e0b84f65F49f244b32b31013b74::!{singleOrders(address,bytes32)(bool) $safe $order!} == true]
)
```

The parts, the approval and the amount wrapped for the native token all follow
from that balance. The rest of the division stays in the Safe, and the whole
transaction reverts when there is not one base unit for each part.

- **Only `--min-price` can protect it.** A total minimum would ask for a worse
  price the more the Safe holds, and no quote is for an amount that is not
  known yet. So it requires `--offline true`, and nothing is checked with CoW.
- **The hash is live:** it is named `=> [$order!]`, for the lines after it in
  the block. Once the transaction is mined the order's box says it, read from
  its registration, for `@cow:twapStatus` and `cow:twap-cancel`.
- **It is the last order of its token until its transaction is mined.** An
  earlier order of a fixed amount keeps what it sells. A later one of the same
  Safe is refused, in this block or in another one that is prepared before
  the run has the receipt.

An order the command deliberately will not create fails before any action
exists, under one of the names in **Errors** above: `SameToken` for the buy
token itself, `NoBalance` for a token the Safe does not hold, `Unfunded` for
an amount below `--parts` base units, `BelowMinimum` for a part below the
network's minimum order value, and `NoQuote` when CoW declines to quote the
token or the order. Capturing those names skips exactly those orders and lets
everything else — a mistyped option, an RPC outage, a quote that does not
verify — stop the script. Together with [@token:holdings](../../../token/src/helpers/holdings.md)
this sells everything a Safe holds in one transaction:

```evml
load safe
load cow
load token

set $safe 0x1111111111111111111111111111111111111111
set $usdc @token(USDC)
set $tokens @token:holdings($safe)

safe:execute $safe (
  loop $token of $tokens (
    cow:twap max $token to $usdc --parts 4 --every 1800 --price-protection 1 => [$order] =?!> SameToken =?!> BelowMinimum =?!> NoBalance =?!> Unfunded =?!> NoQuote
  )
)
```

A refusal carries its fields, so a script can read the limit it missed:

```evml
load safe
load cow
safe:execute 0x1111111111111111111111111111111111111111 (
  cow:twap 12e18 @token(WXDAI) to @token(GNO) --parts 3 --every 3600 --price-protection 1 => [$order] =?!> BelowMinimum [$minimum]
)
```

Parts are sell orders and cannot be partially filled.
A part that misses its price limit or trading window expires rather than
accumulating into the next part. The conditional total is not a promise that
every part executes.

## Live validation and price protection

Specify exactly one of `--min`, `--min-price` or `--price-protection`. Online creation requires
a fresh, unexpired, verified CoW quote for **one part**, with the Safe as its
ERC-1271 owner and the selected recipient. Invalid quotes, unsupported
tokens, insufficient fee coverage, missing liquidity, unavailable valuations,
or unavailable service checks stop encoding before any action is returned.
This TWAP quote path does not change spot-swap quoting or wallet signing.

`NoQuote` is raised only for the documented rejection codes with which CoW
declines to quote a token or an order — `NoLiquidity`, `InsufficientLiquidity`,
`UnsupportedToken` and `SellAmountDoesNotCoverFee` in its
[orderbook API](https://github.com/cowprotocol/services/blob/main/crates/orderbook/openapi.yml).
An unknown code, a server error, a timeout, a malformed response, an
unavailable valuation, a temporarily suspended token and a quote that does not
verify or does not match the requested order are **not** declared: they stop
the script even under a `=?!> NoQuote` capture.

```evml
load safe
load cow
safe:execute 0x1111111111111111111111111111111111111111 (
  cow:twap 12e18 @token(WXDAI) to @token(GNO) --parts 3 --every 3600 --price-protection 0.50 => [$order]
)
```

Protection accepts 0–99.99 percent in exact basis points. Each part's minimum is
`ceil(quotedNetBuyAmount × (10000 − protectionBps) / 10000)`. That fixed minimum
is encoded on-chain; it does not follow later prices. A fixed `--min` above the
quote is permitted, and the
order's box says that no segment fills at today's price, since waiting for a better price is valid.

Online checks require intervals of at least five minutes and a minimum part
value of 1,000 USDC on Ethereum or 1 USDC on Gnosis, Polygon, Base, and Arbitrum.
Valuation uses CoW's native-token prices with rational arithmetic. These policies
are pinned to the [reviewed frontend revision](https://github.com/cowprotocol/cowswap/blob/ee249c2bf3a427765c602e83004f08a291c8d92f/apps/cowswap-frontend/src/modules/twap/const.ts).

The minimum part value is a rule of CoW's interface, not of its contracts.
**`--allow-small-parts true`** waives it and nothing else: the quote, its
verification, the valuation and the service checks still run, and
`--price-protection` still works. Whether solvers fill a small part is a
separate matter, most of all on Ethereum, where gas can outweigh it.

```evml
load safe
load cow
safe:execute 0x1111111111111111111111111111111111111111 (
  cow:twap 3e17 @token(WXDAI) to @token(GNO) --parts 3 --every 3600 --price-protection 1 --allow-small-parts true => [$order]
)
```

For deliberate offline encoding, use **`--offline true`** with `--min` or `--min-price`.
Boolean options in this DSL take an explicit value. This mode skips external
quote, valuation, and service checks and prints that fact. Contract, schedule,
network allowlist, and Safe checks still run against the selected chain.
Inside `sim:fork`, offline mode is mandatory and no production CoW API is
called. A Safe deployed after the fork's block is not on the fork, so the
example creates one inside it:

```evml
load safe
load cow
load sim
sim:fork --using anvil (
  sim:set-balance @me 100e18
  set $safe @safe:address(@me 1)
  safe:new @me --salt 1
  send $safe --value 12e18
  safe:execute $safe --allow-fallback-handler-to 0x2f55e8b20D0B9FEFA187AA7d00B6Cbe563605bF5 (
    cow:twap 12e18 @token(XDAI) to @token(GNO) --parts 3 --every 3600 --min 3e16 --offline true => [$order]
  )
)
```

The default start is the block that mines the registration transaction, not
the time the script is encoded or a proposal is signed. `--start` selects a fixed
Unix timestamp instead. `--window` limits each part's trading window; its default
of zero means the complete `--every` interval. All times are seconds.

Quotes neither reserve liquidity nor validate the Safe's future state.
Re-simulate delayed governance proposals immediately before execution, and
rebuild them if the Safe has changed.

## The order hash

`$order` is bound to the order's **hash** (a `bytes32`); `print $order` shows
it. The order's status box links to its owner's page on CoW Explorer,
where the parts appear as CoW's watchtower submits them. The hash is the only
thing `@cow:twapStatus`, `@cow:twapParts` and `cow:twap-cancel` take. In another session, set it again with
`set $order <the hash>` and switch to the order's chain.

Everything else is read back from the chain. The lookup asks CoW's
programmatic-order indexer first; an order it has not indexed yet, or any
order while it is unavailable, is found by scanning roughly the last six hours
of blocks. Either way the result is verified on-chain before use: the
parameters must hash to the order, the registration event must be in a
successful transaction, and its owner is the Safe that registered it. When
several Safes registered the same order, the one running the command is
chosen. An order that is older than six hours and missing
from the indexer cannot be found. Within the script that created it, the hash
resolves before the registration is mined. A successful encoding or proposal
is not proof that the order was registered.

`--salt` makes order encoding reproducible. Otherwise a cryptographically random
salt distinguishes otherwise identical orders.

## Following the order

In the terminal and the CLI, the order shows as a status box once its
registration transaction is confirmed (after that transaction's own box),
titled with what it sells, e.g. *TWAP 4 USDC → WETH*, and follows it to
the end: *Executed 0/4 → Executed 1/4 (avg 2,709.5 USDC/WETH) → … →
Executed 4/4 (avg 2,712 USDC/WETH)*, the average price of what executed so
far. Segments open on a fixed
schedule, whatever happens to the previous one. In the terminal the bar has
one segment per part: the running segment grows with its window's time,
faint until it executes and solid after, and the next one starts growing
when it opens. Executed segments link to their order on CoW Explorer;
expired ones are hatched. Under the bar a live countdown reads *First
segment starts in …*, then *Segment closes in …* while the running segment
has not executed and *Next segment starts in …* once it has. The run stays
open until the schedule ends; Cancel stops following, never the order. An
order that expires with parts unfilled ends as *Executed 3/4 (…), 1
expired*, and one removed with `cow:twap-cancel` ends cancelled (⊘) as
*Cancelled on-chain after executing 1/4 (…)*. When the order ended but its
fill history is still incomplete, the box reads *Ended; confirming fills…*
for a few more polls before giving the count or saying it could not be
verified.

Inside a Safe proposal the box appears when the Safe executes it. If the
registration is rejected, reverts or is replaced, the box never appears:
the transaction's own box says why. Neither does it when the registration
left the run without a confirmed outcome (queued in a Safe, sent by a host
that returned no receipt, or a dry run); check such an order later with
[@cow:twapStatus](../helpers/twapStatus.md). Inside `sim:fork` it appears
and ends at once as registered, since forks do not execute parts.

## What each observation proves

| Observation | Meaning |
| --- | --- |
| Quote verification | CoW verified the quoted trade under the conditions observed then. |
| Registration | The conditional order is authorized on-chain. |
| Indexer discovery | The programmatic-order service has a matching parent record. |
| Submission | The orderbook has a matching child order; this does not prove settlement. |
| Settlement | A canonical CoW settlement receipt contains the exact part's `Trade` event. |
| Finality | The evidence is at or below the RPC's finalized block; otherwise pending or unknown. |

Use `@cow:twapStatus($order)` and `@cow:twapParts($order 0 100)` to inspect
these separately. API outages do not prevent on-chain cancellation of an order
registered in the last six hours.
There is no scheduler, automatic submission, or background monitor in EVMcrispr.
Neither a quote nor a successful simulation guarantees future liquidity,
watchtower availability, or execution of every part.

New creation is limited to the five networks above, with separate deployment
and observed-service evidence. Maintainers run
`bun modules/cow/scripts/check-twap-services.ts` for an explicit read-only
release check. The support manifest records example registrations, fulfilled
ERC-1271 children, observation dates, and upstream revisions. Removing a network
from creation support preserves management of existing references. Bytecode
deployment alone is not service-availability evidence.

The integration remains experimental. The Safe configuration it writes
requires independent security review; tests and upstream audits do not audit
this integration.

## Protocol references

- [ComposableCoW architecture](https://docs.cow.fi/cow-protocol/reference/contracts/periphery/composable-cow)
- [TWAP order implementation](https://github.com/cowprotocol/composable-cow/blob/main/src/types/twap/libraries/TWAPOrder.sol)
- [Deployments and watchtower registration](https://github.com/cowprotocol/composable-cow#deployed-contracts)
