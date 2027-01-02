---
title: Control Flow
---

Control-flow commands take [blocks](blocks-and-batching.md) — groups of
sub-commands in parentheses — and run them conditionally or repeatedly.

## Conditionals

`if` takes a condition and a block, and `else` gives the block that runs when
the condition is false. `else if` tries another condition:

```evml
load token

set $balance @balance(DAI @me)
if @bool($balance > 0) (
  print "Has balance"
) else (
  print "No balance"
)
```

`else` goes on the line that closes the block before it. Two blocks without the
word between them, `) (`, mean the same: older scripts are written that way.

## Loops

Loop over an array with `loop $var of`:

```evml
loop $item of @arr(0 10) (
  print $item
)
```

Or repeat until a condition becomes true:

```evml
set $i 0
loop until @bool($i >= 5) (
  print $i
  set $i @num($i + 1)
)
```

## User-Defined Commands and Helpers

Use `def` to define reusable commands and helpers:

```evml
# Define a helper — the body is a single expression, not a block
def @double [x: number] number @num($x * 2)

# Define a command — the body is a block
def transfer [token: address  to: address  amount: number] (
  exec $token "transfer(address,uint256)" $to $amount
)

# Use them
set $result @double(21)
transfer @token(DAI) 0x4F2083f5fBede34C2714aFfb3105539775f7FE64 100e18
```

A parameter may have a default, `fee: number = 1`, and a command may have
options. See [def](../reference/std/commands/def.md).

Groups of defs can be bundled into an inline module with
`def module <name> ( ...defs )` — see [Modules & Imports](modules.md).

## Next Steps

- [Blocks & Batching](blocks-and-batching.md) — how blocks work and atomic execution
- [Values & Variables](values-and-variables.md) — the expressions that drive conditions
