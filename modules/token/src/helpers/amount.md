---
title: "@token:amount"
---

Convert a human-readable token amount to its base unit (applying decimals).

**On-chain (`@token:amount!`)**: Scales against a live `decimals()` read rather than a build-time constant.

**Returns**: `number`

## Syntax

```evml
@token:amount(tokenSymbolOrAddress amount)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `tokenSymbolOrAddress` | `token-symbol` | Token symbol (e.g. `DAI`) or address |
| `amount` | `number` | Human-readable amount |

## Examples

```evml
# Convert 100 DAI to base units
set $amount @token:amount(DAI 100)
```

<!-- HAND-WRITTEN -->

## See Also

- [@token](../../../std/src/helpers/token.md) — resolve a token symbol to its address
- `@balance` — query token balance
- [@token:format](format.md) — format base units as a human-readable string
- [@num.parse](../../../lang/src/helpers/num.parse.md) — generic decimal parsing

## Amounts that do not divide evenly

What is smaller than a base unit is dropped, never rounded up:
`@token:amount($usdc @num(2 / 3))` is 666666 base units.

## On-chain face (@amount!)

Scale a human-readable amount into base units against the LIVE
decimals() read: `mul(amount, exp(10, decimals))`, or, for an amount with
decimals, one exact `mulDiv` that drops what is smaller than a base unit. The native token's decimals are a chain
constant, so a native @amount! folds at build time.

The token may also be a `::!` call that returns its address: the read
is then made against whatever address that call returns when the
assertion runs.

The amount may be live too, a `::!` call or an on-chain helper yielding
a whole number of tokens: base units are then `mul(amount, exp(10,
decimals))`. A fractional amount has to be written out.

#
