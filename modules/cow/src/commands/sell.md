---
title: "cow:sell"
---

Place a CoW order that sells an exact amount of one token for at least --min of another (or --slippage under CoW's quote, default 0.5%). Solvers fill it later, not in this transaction, and the script goes on then, or at once with --async true. An account signs it; a Safe, DAO or other contract pre-signs it on-chain. Approves CoW's vault relayer automatically.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: cannot be nested. Signed off-chain intent orders cannot execute within the atomic transaction.

## Syntax

```evml
cow:sell <amount> <tokenIn> <to> <tokenOut> [=> [$order $spent $received]]
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `amount` | `number` | Build time | Amount of tokenIn to sell, in base units (wei) |
| `tokenIn` | `address` | Build time | Token to sell; the zero address sells the native token through CoW's EthFlow contract |
| `to` | `keyword` | Build time | Keyword `to` |
| `tokenOut` | `address` | Build time | Token to buy (the zero address buys the native token) |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--min` | `number` | Build time | Minimum output in base units (overrides --slippage) |
| `--slippage` | `number` | Build time | Maximum shortfall from CoW's quote, in percent (default 0.5) |
| `--to` | `address` | Build time | Recipient of the output (defaults to the sender) |
| `--deadline` | `number` | Build time | Unix timestamp the order is valid until (default: 20 minutes after the latest block; 7 days for an order a contract pre-signs) |
| `--allowance` | `command \| number` | Runtime in smart blocks | What to do with the token allowance: `increase` (default) adds what is spent to it, `exact` makes it just that, an amount makes it that amount, `unlimited` has no limit, `keep` leaves it as it is |
| `--async` | `bool` | Build time | Go on once the order is placed, and not when it is filled. An atomic block and an order that is valid for more than an hour need it |

## Outputs

Name them after the line with `=> [$name]`.

| Name | Type | Description |
|------|------|-------------|
| `order` | `task` | The order, or its uid where a text is asked for. With --async true, `wait for` gives [$spent $received], and in a simulation it can fill (--received for a sell, --spent for a buy), expire or cancel |
| `spent` | `number` | What the order sold, in base units. Not with `--async true` |
| `received` | `number` | What it bought, in base units. Not with `--async true` |

## Errors

Failures this command declares. Capture them by name with the refusal arrows `=?!>` or `=!>` — see [Refusal captures](/language/captures/#refusal-captures).

| Error | Description |
|-------|-------------|
| `Expired()` | Nobody filled the order before its deadline |
| `Cancelled()` | The order was cancelled |

<!-- HAND-WRITTEN -->

## Examples

```evml
load cow

# Sell 100 WXDAI for at least 0.5 GNO (on Gnosis)
cow:sell 100e18 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d to 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb --min 5e17

# Sell 1 xDAI, the native token, through EthFlow
cow:sell 1e18 @token(XDAI) to @token(GNO) --min 5e15
```

## How an order is placed

The amount and `--min` must each fit a positive `uint256`. This also
applies when slippage rounds the minimum down to zero. An explicit
`--deadline` must fit a `uint32` and cannot precede the latest block.

The command checks chain time again before asking for approval, signing
and posting. If an order expires during signing, an approval already mined
remains in effect. Check the relayer allowance before retrying.

A dry run with `interpret()` can prepare a contract's pre-signature locally.
Execute the script to post the order. Sending only the prepared actions
leaves the orderbook without the order.

An order is not a swap in this transaction: it goes to the CoW orderbook,
and a solver settles it later, at the order's limit or better, or never.
An account signs its order off-chain when the script runs, so the command
cannot go inside a batch. CoW checks, when the order is posted, that the
relayer may move the sell token, so the account's approval of the relayer
is sent first, and the order is signed and posted once it is mined. It adds
what the order sells to what was allowed, which may be for another order; an
unlimited allowance is left as it is. `--allowance keep` skips the approval: the
order is then rejected unless the account has approved the relayer itself. A contract (a Safe in `safe:execute`, a DAO, a
smart wallet) cannot sign: its order is posted pre-signed, and the block
gains the relayer approval and a `setPreSignature` call on the settlement.
The order can only be filled once the contract has sent them, and it lapses
at its deadline if it never does. Without `--deadline`, a pre-signed order
stays valid for 7 days, not 20 minutes, so a Safe can collect its owners'
signatures and another owner can execute the proposal later; the orderbook
sets no limit to it.

## Selling the native token

The native token (the zero address) is sold through CoW's EthFlow contract,
by an account and a contract alike: the command is one `createOrder` call
that carries the amount, with nothing to approve, sign or post. EthFlow
holds the amount and owns the order; the orderbook indexes it from the
transaction, and a solver wraps the amount when it settles it. If the order
expires unfilled, EthFlow's `invalidateOrder`, which anyone may call once it
has expired, returns the amount to whoever created it. The deadline is the
same as for any other order: 20 minutes from an account, 7 days from a
contract. `cow:buy` cannot pay with the native token.

An order can also buy the native token (`--to` then receives the native
currency).

## Waiting for it

The next line of the script runs once the order is filled, so it has what
the order bought. `=> [$order $spent $received]` names the order and what it
traded. An order that expires or is cancelled stops the script, unless the
line captures it: `=!> Expired`, `=?!> Cancelled $cancelled`.

`--async true` goes on once the order is placed. `wait for $order` waits
for it later, and gives `[$spent $received]`. It is needed for an order that
is valid for more than an hour, which a contract's is without `--deadline`,
and inside a block that is sent as one transaction.

A simulation fills the order, so there a line that requires `=!> Expired`
fails. To simulate an expiry, use `--async true` and `sim:trigger $order expire`.

## The order's box

The order's status box ("CoWSwap 100 WXDAI → GNO") follows it on the
orderbook until it ends: waiting for its owner to pre-sign it, open with
the time left before it expires, then filled (what it sold and bought, and
the price), cancelled or expired. It links to the order on CoW Explorer.
If the reported fill amounts contradict the signed limits, the box reports
an error. Check the order on CoW Explorer before placing another one.

## Inside a simulation

Inside `sim:fork` nothing is signed or posted. The quote still comes from
the live orderbook and the account's own calls run on the fork. The order
is then filled at its limit before the next line. With `--async true` it
stays open until the script makes something of it:

- `wait for $order` fills it at its limit.
- `sim:trigger $order fill --received 0.6e18` says what it gets, within `--min`.
- `sim:trigger $order expire` lets its deadline pass.
- `sim:trigger $order cancel` takes it back.

```evml
load sim
load cow
sim:fork --on gnosis (
  cow:sell 100e18 @token(WXDAI) to @token(GNO) --min 0.5e18 --async true => [$order]
  sim:trigger $order fill --received 0.6e18
  wait for $order => [$spent $received]
  print $spent $received
)
```

A stand-in solver fills it through CoW's settlement contract, which checks
the authorisation, the allowance, the balance and the deadline. A script that
would leave its order unfillable fails in the simulation. An order that a
contract pre-signs can be filled once its `setPreSignature` has run.
[@cow:order](../helpers/order.md) tells where the order stands at any time.

## See Also

- [cow:buy](buy.md): the same order, buying an exact amount.
- [cow:twap](twap.md): an order sold in timed parts.
- [swaps:swap](../../../swaps/src/commands/swap.md): a swap that settles in this transaction.
