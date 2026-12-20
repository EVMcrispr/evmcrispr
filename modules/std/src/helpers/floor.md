---
title: "@floor"
---

Evaluate arithmetic exactly, like @num, and round the result toward negative infinity, to a 256-bit integer.

**Returns**: `number`

## Syntax

```evml
@floor(...tokens)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `[...tokens]` | `any` | Arithmetic expression (e.g. `$a + $b * 2`) |

<!-- HAND-WRITTEN -->

## Exact expression evaluation

Evaluate an arbitrary-precision rational expression, then round its final result
toward negative infinity. Positive results must fit uint256 and negative results int256.
Intermediate values are unbounded. Nested helpers introduce separate rounding boundaries.
This helper has no on-chain face; use `calcFloor!` or `calcCeil!` for supported
checked integer quotient expressions.
