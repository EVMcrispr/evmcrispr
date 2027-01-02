---
title: "@bool"
---

Evaluate a boolean expression, or convert the text `true` or `false` to a boolean.

**On-chain (`@bool!`)**: Composes live comparisons with on-chain logic: `and`, `or`, `xor` and `not`.

**Returns**: `bool`

## Syntax

```evml
@bool(...tokens)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `[...tokens]` | `any` | Boolean expression (e.g. `$a > 0 and $b < 100`) |

## Examples

```evml
# Comparisons
set $a @bool(1 == 1)
set $b @bool(5 > 3)
set $c @bool(5 <= 3)

# Logical operators
set $e @bool(true and true)
set $f @bool(true or false)
set $g @bool(not false)

# Compound expression
set $x 10
set $h @bool($x > 0 and $x < 100)
```

<!-- HAND-WRITTEN -->

## Types

`@bool`, `@bool!` and `assert` use the same equality rules.

- Lists compare by length, order and value at every depth.
  `@bool([1 [2 3]] == [1 [2 3]])` returns true.
  A live array can be checked against a list, as in
  `@bool!($pool::!{values()(uint256[])} == [3 5])`.
  Two live arrays can mix fixed and dynamic lengths at any depth.
  For example, `uint256[2][]` can equal `uint256[][]` when each row
  has the same two values. Integer widths and signedness can differ.
  Other element types must match.
- Signed and unsigned numbers compare by value. Signed five equals
  unsigned five. Every negative number is less than every unsigned number.
  For a live integer `$x`, `@bool!($x >= 0.5)` means `@bool!($x >= 1)`.
- Both sides of a comparison are of one kind. `"2" == 2`, `true == 1` and an
  address beside a number are errors.
- A condition is a boolean: write `$x > 0`, not `$x`, also beside `and`, `or`
  and `not`.
- Text is converted only when asked: `@num("2") == 2`, and `@bool("true")`.
- Addresses and bytes are compared by value, whatever their capitals. Text and
  booleans have `==` and `!=` only.

## See Also

- [if](../commands/if.md) — conditional execution
- [loop](../commands/loop.md) — condition-based loop

## On-chain face (@bool!)

Compose live comparisons with on-chain logic (and, or, xor, not), evaluated at assertion time via the operators contract.

#
