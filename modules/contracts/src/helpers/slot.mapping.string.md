---
title: "@contracts:slot.mapping.string"
---

Derive the storage slot of mapping[key] for a mapping with string keys declared at a base slot.

**On-chain (`@contracts:slot.mapping.string!`)**: The base slot must be a constant; the key may be live. Reading the slot needs an extsload-style getter.

**Returns**: `bytes32`

## Syntax

```evml
@contracts:slot.mapping.string(base key)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `base` | `bytes32` | Declared slot of the mapping |
| `key` | `string` | Mapping key, whose characters are hashed as they are |

## Examples

```evml
# Slot of records[name] for a mapping(string => ...) at slot 7
set $slot @contracts:slot.mapping.string(7 "alice")
```

<!-- HAND-WRITTEN -->

The characters of the key are hashed, also when it reads as hex:
`"0x1234"` is six characters and not two bytes. For any other type of key,
use [@contracts:slot.mapping](slot.mapping.md).

## On-chain face (@contracts:slot.mapping.string!)

The base slot must be a constant. The key may be live, and must then be a
`string`: `@contracts:slot.mapping.string!(7 $registry::!{name()(string)})`.
The slot is the keccak of its characters followed by the base slot.

## See Also
