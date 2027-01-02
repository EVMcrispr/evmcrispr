---
title: "@lang:at"
---

Access an element by index in an array.

**On-chain (`@lang:at!`)**: Accepts a constant or live signed index; negative indices count from the end and out-of-range indices revert.

**Returns**: `any`

## Syntax

```evml
@lang:at(value index)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `value` | `array` | Source array |
| `index` | `number` | Zero-based index (negative counts from the end) |

<!-- HAND-WRITTEN -->

## See Also

- [@slice](slice.md) — extract a sub-array

## On-chain face (@at!)

Select one element of the array return of a call through a typed `nav`
step, on-chain. Negative indexes stay negative for dynamic arrays and
resolve from the end at assertion time; fixed-size arrays resolve (and
bounds-check) them at build time.

When a call returns several values, select the array explicitly. For example,
`@lang:at!($target::!{items()(uint256[],uint256[])}[_ $] 0)` reads the
first element of the second array.

### Examples

```evml
load lang

set $safe 0x44fA8E6f47987339850636F88629646662444217

# The second owner
assert [@lang:at!($safe::!{getOwners()(address[])} 1) == @me]

# The last owner, resolved against the live length
assert [@lang:at!($safe::!{getOwners()(address[])} -1) == @me]
```

### Notes

- Selecting a nested row preserves its ABI type. For example, use
  `@len!(@at!($c::!{items()(string[][],string[][])}[_ $] -1))` to count
  the entries in the last row of the second array.
- A lens on the call selects WHICH array first:
  `@at!($c::!{config()(uint256,address[])}[_ $] 0)`.
- An out-of-range index reverts with an index error at assertion time.
- A nested helper such as `@at!(@safe:owners!() -1)` is compiled once.
  The selected element retains its type.

### See Also

- `assert`, `@len!`
