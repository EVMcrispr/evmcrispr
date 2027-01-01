---
title: "@contracts:slot.mapping"
---

Derive the storage slot of mapping[key] for a mapping declared at a base slot: keccak256(h(key) . base).

**On-chain (`@contracts:slot.mapping!`)**: The base slot must be a constant; the key may be a live word. Reading the slot needs an extsload-style getter.

**Returns**: `bytes32`

## Syntax

```evml
@contracts:slot.mapping(base key)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `base` | `bytes32` | Declared slot of the mapping |
| `key` | `any` | Mapping key, of any type but string |

## Examples

```evml
# Slot of balanceOf[account] for a mapping at slot 3
set $slot @contracts:slot.mapping(3 0x64c007ba4ab6184753dc1e8e7263e8d06831c5f6)
```

<!-- HAND-WRITTEN -->

## Keys of type string and bytes

For a `mapping(string => ...)`, use
[@contracts:slot.mapping.string](slot.mapping.string.md). For a
`mapping(bytes => ...)`, hash the key and the slot together: here hex of up
to 32 bytes is a number or an address, and is padded.

```evml
load lang

# Slot of data[0x1234] for a mapping(bytes => ...) at slot 7
set $slot @hash(@lang:bytes.concat(0x1234 @bytes32(7)) bytes)
```

## On-chain face (@contracts:slot.mapping!)

The base slot must be a constant — it names a position in a declared
storage layout, which only exists in source. The key may be live: a word
value is ABI left-padded exactly as `encodeKey` pads value types (signed
words are already two's-complement). A live string or `bytes` key is refused.

The computed slot is only readable on-chain through a contract that
exposes an `extsload`-style getter (Uniswap v4 style) reached with `::` —
there is no opcode for reading another contract's storage, which is the
same reason `@contracts:storageAt` has no on-chain face at all.

## See Also
