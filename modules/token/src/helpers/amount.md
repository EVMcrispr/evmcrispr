---
title: "@token:amount"
---

Convert a human-readable token amount to its base unit (applying decimals).

**On-chain (`@token:amount!`)**: Uses the input’s decimal scale and a live `decimals()` read, dropping any fraction of a base unit after conversion.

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

The token address and amount can both come from a live read. A raw unsigned
integer counts whole tokens. A scaled helper result carries its own unit.
For example, a value of 1.23456789 at 18 decimals becomes 1234567 base
units at six decimals. A single `mulDiv` drops only the final remainder.

An ERC-20 supplies its decimals at assertion time. Only the first word
is used and powers of ten above 10^77 cannot fit in one word. The chain
supplies native currency decimals, so a known native amount folds when
the script is built. A live token address that resolves to zero also
uses the native currency decimals.

#
