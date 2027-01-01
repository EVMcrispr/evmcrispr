---
title: "giveth:unstake"
---

Unstake GIV from GIVpower: unwrap gGIV on Gnosis, withdraw from the staking contract on Optimism and Polygon zkEVM. Pass `max` as the amount to unstake everything the contract allows right now — staked GIV minus locks, where locks whose round already ended still count until giveth:unlock frees them (see @giveth:unlockable). A zero amount does nothing.

Supports runtime fields inside smart blocks. Use explicit `@helper!` expressions or captured outputs; other fields are evaluated at build time.

## Syntax

```evml
giveth:unstake <amount>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `amount` | `command \| number` | Runtime in smart blocks | Amount of GIV to unstake in base units (wei), or the keyword `max` for everything not locked |

## Examples

```evml
# Unstake 100 GIV from GIVpower
giveth:unstake 100e18

# Unstake everything that is not locked
giveth:unstake max
```

<!-- HAND-WRITTEN -->

## In a smart block

`max` is what is not locked when the block reaches the line, so it counts what
an earlier line staked, locked or unlocked. When nothing can be unstaked then,
the call is skipped.

## See Also

- [giveth:stake](stake.md)
- [giveth:unlock](unlock.md)
