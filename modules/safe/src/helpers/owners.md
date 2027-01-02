---
title: "@safe:owners"
---

Owner addresses of a Safe.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

**Returns**: `array`

## Syntax

```evml
@safe:owners(safe?)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `[safe]` | `address` | Safe address (defaults to the context Safe or connected account) |

<!-- HAND-WRITTEN -->

## Pending executions

The value is the one the Safe will have once the Safe transactions the
script already collected have run: the earlier `safe:execute` of a
[batch](../../../std/src/commands/batch.md), or of a script that is only
built. After a batch has collected other actions, or inside the Safe's own
block after its first action, the read is refused like any build-time read:
take it into a variable with `set` before them.

## Examples

```evml
load safe

set $owners @safe:owners(0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67)
print $owners
```

## On-chain face (@owners!)

The Safe's `getOwners()` read happens on-chain at assertion time as an
ARRAY operand: the live owner words payload. It composes with the lang
array faces like any nested array face. A Safe given as an address is
fixed when the script is built.

The Safe may also be a `::!` call that returns its address, such as
`@safe:owners!($registry::!{safe()(address)})`: the read is then made against
whatever address that call returns when the assertion runs.

### Examples

```evml
load safe
load lang

set $safe 0x44fA8E6f47987339850636F88629646662444217

# Membership, live at judge time
assert @lang:includes!(@safe:owners!($safe) @me) --because "the next transactions need my signature"

# Owner-set size and a specific slot
assert [@lang:len!(@safe:owners!($safe)) >= 3]
assert [@lang:at!(@safe:owners!($safe) 0) != 0x0000000000000000000000000000000000000000]
```

### See Also

- `assert`, `@safe:threshold!`, `@safe:isOwner!`, `@safe:modules!`
