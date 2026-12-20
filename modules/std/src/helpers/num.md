---
title: "@num"
---

Evaluate arithmetic exactly, as a rational number: nothing is rounded.

**Returns**: `number`

## Syntax

```evml
@num(...tokens)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `[...tokens]` | `any` | Arithmetic expression (e.g. `$a / $b * 2`) |

## Examples

```evml
# Basic arithmetic
set $sum @num(1 + 2)

# Division keeps the fraction
set $half @num(5 / 2)

# Exponentiation
set $pow @num(2 ^ 10)

# Expression with variables
set $a 10
set $b 3
set $result @num($a * $b + 1)

# Convert a string to number
set $n @num("42")
```

<!-- HAND-WRITTEN -->

## An exact number

`@num` keeps the value of an expression as a fraction, however long, so no
step and no result loses anything:

- `@num(5 / 2)` is 2.5, and `@num(1 / 3 * 3)` is exactly 1.
- `@num($n)` is `$n`: a number passed from one `@num` to another is still exact.
- A number has no size limit while it is being calculated.

[@calc](calc.md) is the other half: whole numbers of 256 bits, as in Solidity,
where `//` drops the remainder and an overflow is an error.

| | `@num` | `@calc` |
|---|---|---|
| Values | Exact fractions of any size | Whole numbers of 256 bits |
| Division | `5 / 2` is 2.5 | `5 // 2` is 2, and `/` is refused |
| Overflow | None | An error, at every step |
| On-chain | No | `@calc!` |

## When it reaches a contract

Contracts only take whole numbers, so decimals that hardly count are dropped at
the last moment, when the number goes into a contract call:

```evml
set $balance 1000e6
set $part @num($balance * 2 / 3)
exec 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d transfer(address,uint256) @me $part
```

The call sends 666666666, as Solidity would, and `$part` is still exact for any
other calculation. In the rare case where the direction matters, such as the
most you are willing to pay, [@ceil](ceil.md) rounds up.

Decimals that do count are an error, wherever the number comes from:
`token:transfer 2.5 $usdc` and `token:transfer @num(5 / 2) $usdc` both stop,
because 2 is not 2.5, and 2.5 tokens were most likely meant. Write
`@token:amount($usdc 2.5)`, or round on purpose with [@floor](floor.md). The
limit is one part in 100,000: 1000000.1 goes through as 1000000.

A fraction that does not end, such as `1 / 3`, is written with 18 decimals when
it is printed or turned into text. The value keeps all of it.

## Converting text

A text becomes the number it says: `@num("1.9")` is 1.9 and `@num("0xff")` is
255. Expressions never convert text by themselves, so this is how a number from
a web service is compared or calculated with. A boolean is not a number.

## Operators

`+ - * /`, `^` for powers, and `//` and `%`, which take whole numbers only.

### Modular powers and inverses

`a ^ e % m` (or `(a ^ e) % m`), with whole numbers, computes the modular power
without writing out `a ^ e`. A negative exponent uses the modular inverse:
`3 ^ -1 % 11` is 4, and `3 ^ -2 % 11` is 5. The inverse exists only when the
base and the modulus are coprime; otherwise the expression fails. A modulus of
zero fails, `1` or `-1` gives zero, and an exponent of zero gives `1 % m`, also
for `0 ^ 0`.

For a negative base, odd exponents (negative ones too) give a negative
remainder: `-3 ^ -1 % 11` is -4. The sign of the modulus is ignored.

Only a power right before the `%` is computed this way. Without a modulus,
`3 ^ -1` is the fraction 1/3. [@floor](floor.md) and [@ceil](ceil.md) read
expressions in the same way.

## See Also

- [@calc](calc.md) — whole numbers, as in Solidity
- [@floor](floor.md), [@ceil](ceil.md) — round to a whole number
- [@num.parse](../../../lang/src/helpers/num.parse.md) — a decimal text into base units (like `parseUnits`)
- [@num.format](../../../lang/src/helpers/num.format.md) — base units into a decimal text (like `formatUnits`)
