---
title: "@aragonos:aragonEns"
---

Resolve an Aragon ENS name to its address.

**Returns**: `address`

## Syntax

```evml
@aragonos:aragonEns(ensName extra?)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `ensName` | `string` | ENS name to resolve to an address |
| `[extra]` | `string` | Additional ENS path segment |

## Examples

```evml
# Resolve an Aragon ENS name
set $addr @aragonos:aragonEns("test.aragonid.eth")
print $addr
```

<!-- HAND-WRITTEN -->

The optional second argument is a suffix. `@aragonos:aragonEns(test aragonid.eth)`
resolves the same name as `@aragonos:aragonEns(test.aragonid.eth)`.

## See Also

- [@app](app.md) — resolve app addresses within a DAO
- [@ens](../../../std/src/helpers/ens.md) — resolve general ENS names
