---
title: "@hash"
---

Hash UTF-8 text or raw bytes with keccak256 (default) or sha256. An address contributes its 20 bytes.

**On-chain (`@hash!`)**: The ABI type determines the input. Strings and bytes use their payload, addresses and bytesN use their exact width. Encode numbers explicitly.

**Returns**: `bytes32`

## Syntax

```evml
@hash(text algorithm?)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `text` | `string \| bytes` | Text, bytes or an address to hash |
| `[algorithm]` | `string` | `keccak256` (default) or `sha256` |

## Examples

```evml
# Compute a function selector
set $sel @hash("transfer(address,uint256)")

# Hash the ABI encoding of an address as bytes
set $leaf @hash(@abi.encode("address" 0xd0Dd6cEF72143E22cCED4867eb0d5F2328715533))

# Hash with sha256 instead of keccak256
set $digest @hash("an example" sha256)
```

<!-- HAND-WRITTEN -->

## See Also

- [@namehash](../../../ens/src/helpers/namehash.md) — ENS namehash
- [@abi.encodeCall](abi.encodeCall.md) — encode a full function call

## What gets hashed

The first argument determines the bytes. The optional second argument
selects `keccak256` (the default) or `sha256`.

| Input | Bytes hashed |
|---|---|
| `"abc"` | UTF-8 bytes `0x616263` |
| `0x1234` or `"0x1234"` | Two bytes, `0x12` and `0x34` |
| `@str(0x1234)` | The six characters `0x1234` in UTF-8 |
| An ABI `string` that contains `0x1234` | The same six characters |
| An address or a fixed `bytesN` | Exactly 20 or N bytes |
| ABI `bytes` | The payload without its offset, length or padding |

Choose an encoding for numbers, booleans and lists. For example,
`@hash(@str(42))` hashes two decimal digits, `@hash(@abi.encodePacked("uint8" 42))`
hashes one byte, and `@hash(@abi.encode("uint256" 42))` hashes a 32-byte word.

## On-chain face (@hash!)

Live values follow the same rules. Choose the algorithm when building
the script. A live address and its packed encoding produce the same digest.

```evml
set $registry 0x44fA8E6f47987339850636F88629646662444217

assert [@hash!($registry::!{owner()(address)}) == @hash!(@abi.encodePacked!("address" $registry::!{owner()(address)}))]
assert [@hash!($registry::!{name()(string)} sha256) == @hash("Registry" sha256)]
```

## Migrating scripts

Remove the old `bytes` argument and replace `bytes-sha256` with `sha256`.
If a previous script hashed the spelling of a hex value, wrap that value
in `@str(...)` to preserve the digest. Quoting the hex alone still gives
bytes. Check stored commitments and salts before reusing a script.
