---
title: "@safe:threshold"
---

Signature threshold of a Safe.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

**Returns**: `number`

## Syntax

```evml
@safe:threshold(safe?)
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
# TODO: add examples
```

## See Also

## On-chain face (@threshold!)

Read getThreshold() at assertion time. A Safe given as an address, or
left to the enclosing propose/exec block or the connected account, is
fixed when the script is built.

The Safe may also be a `::!` call that returns its address, such as
`@safe:threshold!($registry::!{safe()(address)})`: the read is then made against
whatever address that call returns when the assertion runs.

### Examples

```evml
load safe

set $safe 0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2

assert [@safe:threshold!($safe) >= 3] --because "fewer signatures would not be enough protection"
```
