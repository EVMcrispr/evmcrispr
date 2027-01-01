---
title: "set"
---

Assign a value to a variable for use later in the script.

Supports runtime fields inside smart blocks. Use explicit `@helper!` expressions or captured outputs; other fields are evaluated at build time.

## Syntax

```evml
set <variable> <value>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `variable` | `variable` | Build time | Variable name |
| `value` | `any` | Runtime in smart blocks | Value to assign |

## Examples

```evml
# Set a simple value
set $amount 1e18

# Set a string
set $greeting "hello world"

# Set from a helper result
set $dai @token(DAI)

# Destructuring assignment
set [$a $b] ["hello" "world"]

# Skip values with _
set [_ $second] ["skip" "keep"]

# Nested destructuring
set [$a [_ $b]] ["x" ["skip" "y"]]
```

<!-- HAND-WRITTEN -->

## Where a variable can be read

What you `set` can be read by the rest of the script, wherever you set it: in a block of any command, or in the body of a [definition](def.md). Two things keep theirs inside:

- The definitions of a module: what they set ends with the call.
- A block that is decided on-chain, such as `if @bool!(...)`. It cannot set a variable that exists outside it either.

The variable of a `loop $x of` and the parameters of a definition end with their loop or call. A `set` of the same name inside is an error, since the new value would be hidden.

A configuration variable such as `$std:tokenlist` is set at build time.
In a destructuring assignment, each configuration value must match the
type its module declares. If any slot is invalid, none of the assignments
take effect.

## Live variables

In a smart block, `!(`, a variable whose value exists only while the transaction executes is written with a `!`, where it is set and where it is used:

```evml
load token
set $asset 0x1111111111111111111111111111111111111111
batch !(
  set $balance! @balance!($asset @sender)
  token:transfer $balance! $asset to 0x2222222222222222222222222222222222222222
)
```

`$balance` and `$balance!` are one name. `set $x!` also takes a value that is known already. See [Smart batches](/guides/smart-batches/).

## See Also

- [@get](../helpers/get.md) — read contract state into a variable
- [def](def.md) — define reusable commands/helpers
