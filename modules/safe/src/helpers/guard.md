---
title: "@safe:guard"
---

Transaction guard address of a Safe, or with module:true its module guard (the zero address when none is set; module guards need Safe v1.5.0 or later, so it is always zero on older Safes).

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

**Returns**: `address`

## Syntax

```evml
@safe:guard(safe? module:<value>)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `[safe]` | `address` | Safe address (defaults to the context Safe or connected account) |
| `module:` | `bool` | `module:true` — read the module guard instead |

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

set $mySafe 0x5afe3855358e112b5647b952709e6165e1c1eeee
print @safe:guard($mySafe)
print @safe:guard($mySafe module:true)
```

## See Also

- [safe:set-guard](../commands/set-guard.md)
- [safe:remove-guard](../commands/remove-guard.md)

## On-chain face (@guard!)

Read the guard slot at assertion time through the Safe's own
getStorageAt(slot, 1) view — the slot value's word is unwrapped from
the returned bytes envelope with a core pick, so no raw
eth_getStorageAt is needed. `module:true` reads the module guard slot
instead; the choice is fixed when the script is built. On a Safe below
v1.5.0 the module guard slot is always empty, so the assertion reads the
zero address there.

The Safe may also be a `::!` call that returns its address, such as
`@safe:guard!($registry::!{safe()(address)})`: the read is then made against
whatever address that call returns when the assertion runs.

### Examples

```evml
load safe

set $safe 0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2

assert [@safe:guard!($safe) == 0x0000000000000000000000000000000000000000] --because "a guard could block the Safe's transactions"
assert [@safe:guard!($safe module:true) == 0x0000000000000000000000000000000000000000] --because "a guard could block what the modules do"
```
