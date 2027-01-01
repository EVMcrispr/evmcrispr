---
title: "@giveth:lockable"
---

Staked GIV an account can lock or unstake now: what it staked minus its locks, ended ones not yet unlocked included (see @giveth:unlockable). It is what `lock max` locks.

**On-chain (`@giveth:lockable!`)**: Reads the stake and the locks on-chain when the block or the assertion runs, so it also counts what runs before it there. The account can be live.

**Returns**: `number`

## Syntax

```evml
@giveth:lockable(account?)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `[account]` | `address` | Account to inspect (defaults to the connected account) |

## Examples

```evml
# Print the staked GIV you could lock right now
print "Lockable GIV:" @giveth:lockable()
```

<!-- HAND-WRITTEN -->

## Lockable vs unstakable

Both [giveth:lock](../commands/lock.md) and
[giveth:unstake](../commands/unstake.md) are gated by the same contract
check — staked balance minus `totalAmountLocked` — which is what this
helper returns. [@giveth:unstakable](unstakable.md) differs by following
the round clock instead: it already counts locks whose round ended but
that still need a [giveth:unlock](../commands/unlock.md)
([@giveth:unlockable](unlockable.md) shows that portion).

## See Also

- [giveth:lock](../commands/lock.md)
- [@giveth:unlockable](unlockable.md)
- [@giveth:unstakable](unstakable.md)
- [@giveth:staked](staked.md)
