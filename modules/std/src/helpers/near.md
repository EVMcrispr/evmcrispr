---
title: "@near"
---

Whether two numbers differ by at most a given amount: |a - b| <= delta.

**On-chain (`@near!`)**: Reads the numbers on-chain; the delta may be read there too.

**Returns**: `bool`

## Syntax

```evml
@near(a b delta)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `a` | `number` | First number |
| `b` | `number` | Second number |
| `delta` | `number` | The most they may differ by, not negative |

<!-- HAND-WRITTEN -->

## Examples

```evml
set $oracle 0x0102030405060708090a0b0c0d0e0f1011121314

# The price is 2000, give or take 50
assert @near!($oracle::!{price()(uint256)} 2000e8 50e8) --because "a price this far from 2000 is a mistake"

# The delta can be named, and the answer used like any other boolean
if @near(2010 2000 delta:50) (
  print "close enough"
)
```

## Notes

- The two limits are included: `@near(5 7 2)` is true.
- On-chain, the delta and a known number are whole numbers of the unit the
  other side is read in. Outside them, decimals are compared exactly.
- Signed and unsigned numbers are compared by value.
