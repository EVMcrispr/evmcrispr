---
title: "@ens:fuses.of"
experimental: true
sidebar:
  label: "@ens:fuses.of ⚗️"
---

Burned fuse names of a wrapped ENS name.

**On-chain (`@ens:fuses.of!`)**: Mainnet only; reads the raw fuse bitmap (compare against @ens:fuses) rather than decoded names, and an unwrapped name reads as 0 instead of erroring.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

**Returns**: `array`

## Syntax

```evml
@ens:fuses.of(name)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `name` | `string` | Wrapped ENS name |

<!-- HAND-WRITTEN -->

## On-chain face (@ens:fuses.of!)

Mainnet only. Reads the fuses of `NameWrapper.getData(uint256(node))`, the
raw uint32 bitmap the chain holds, where the plain face decodes it into fuse
names. The plain `@ens:fuses` encoder maps names
back to the bitmap, so the two compose into readable assertions:

```evml novalidate
assert [@ens:fuses.of!(myname.eth) == @ens:fuses([CANNOT_UNWRAP])]
```

A name that is not wrapped when the assertion runs reads as 0, where the plain
face errors. That is asked of the registry, as the NameWrapper keeps the fuses
of a name that has left it. An ENSv2 name has roles instead of fuses, and is
refused when the script is built.

## Examples

```evml
# TODO: add examples
```

## See Also
