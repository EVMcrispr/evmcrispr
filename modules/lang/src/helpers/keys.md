---
title: "@lang:keys"
---

Entry names of a record (`[a:1 b:2]` or `[name value]` pairs), as an array. On-chain, the names keep their type from `@zip!` or `@enumerate!`.

**Returns**: `array`

## Syntax

```evml
@lang:keys(record)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `record` | `record` | Record (entries array) to read the names from |

<!-- HAND-WRITTEN -->

## On-chain face (@keys!)

Lane 0 of an on-chain record, selected through `unzipWords`.

THE ON-CHAIN RECORD REPRESENTATION: a record whose names and values are
words is a zipped key/value word-pair payload — the interleaved words
`k0 v0 k1 v1 …` that `zipWords` and `@enumerate!` produce. One with a
longer type, such as `string[]`, is an array of pairs that keep their
type. In words, string keys are looked up by their keccak digests (keccak256 of the key's UTF-8 bytes): a build-time
literal key hashes at composition time, a live key hashes on-chain
through `hash`, and both land on the same word, so key equality is
digest equality.

The result is the array of the names, composable with the array
faces (`@len!`, `@includes!`, `@sort!`, …).

### Examples

```evml
load lang

set $amm 0x44fA8E6f47987339850636F88629646662444217

# Every pair key (lane 0) is nonzero
def @pos! [x!: number] bool @bool!($x! > 0)
assert @lang:all!(@lang:keys!($amm::!{reservePairs()(uint256[])}) @pos!)
```

### Notes

- The record argument is a nested @zip!/@enumerate! face or a `::`
  call returning the interleaved pairs as single-word elements.
- An odd word count leaves the extra word in lane 0 (unzipWords
  semantics).

### See Also

- `assert`, `@values!`, `@lookup!`, `@enumerate!`, `@unzip!`
