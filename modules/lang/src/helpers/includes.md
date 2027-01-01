---
title: "@lang:includes"
---

Check whether an array contains an element.

**On-chain (`@lang:includes!`)**: The element may be constant or live. Generic arrays compare canonical ABI values, preserving dynamic tuple and array boundaries.

**Returns**: `bool`

## Syntax

```evml
@lang:includes(value item)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `value` | `array` | Source array |
| `item` | `any` | Element to search for |

<!-- HAND-WRITTEN -->

## See Also

- [@find](find.md) — find the first matching element
- [@filter](filter.md) — keep all matching elements

## On-chain face (@includes!)

Search stops at the first match. The item can be a live value, including
a parameter of an enclosing callback. As with `==`, signed and unsigned
integers compare by value, and nested lists and tuples compare in order.
An integer array requires whole numbers. Text and bytes keep their kinds.

```evml
load lang
assert @lang:includes!([-1 5] 5)
assert @lang:includes!([[1 2] [3 4]] [3 4])
```

Use `@str.includes!` for substring membership.
