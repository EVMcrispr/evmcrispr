---
title: "giveth:lock"
---

Lock staked GIV for a number of GIVpower rounds (2 weeks each) to multiply its GIVpower. Pass `max` as the amount to lock all staked GIV that is not already locked; a zero amount does nothing. Locked GIV cannot be unstaked until the last round ends and it is unlocked.

Supports runtime fields inside smart blocks. Use explicit `@helper!` expressions or captured outputs; other fields are evaluated at build time.

## Syntax

```evml
giveth:lock <amount> <rounds>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `amount` | `command \| number` | Runtime in smart blocks | Amount of staked GIV to lock in base units (wei), or the keyword `max` for all staked GIV not already locked (see @giveth:lockable) |
| `rounds` | `number` | Runtime in smart blocks | Number of rounds to lock for (each round lasts 2 weeks) |

## Examples

```evml
# Lock 100 staked GIV for 26 rounds (a year) to multiply its GIVpower
giveth:lock 100e18 26

# Lock all staked GIV that is not already locked
giveth:lock max 26
```

<!-- HAND-WRITTEN -->

## In a smart block

`max` is what is staked and not locked when the block reaches the line, so it
counts what an earlier line staked. When there is nothing to lock then, the call
is skipped.

```evml
load safe
load giveth
safe:execute 0x1111111111111111111111111111111111111111 !(
  giveth:stake max
  giveth:lock max 26
)
```

## Power multiplier

Locking multiplies GIVpower: `amount * sqrt(rounds + 1)` instead of a 1x
weight. Each round lasts two weeks; the lock releases at the end of its last
round, after which [giveth:unlock](unlock.md) makes the tokens unstakeable
again.

## See Also

- [giveth:unlock](unlock.md)
- [@giveth:round](../helpers/round.md)
- [@giveth:givpower](../helpers/givpower.md)
