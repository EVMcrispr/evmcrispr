---
title: "aragonos:new-dao"
---

Create a new Aragon DAO and register it with an ENS name.

Smart blocks: build-time inputs only. DAO name registration and deterministic configuration are prepared at build time.

## Syntax

```evml
aragonos:new-dao <daoName> [=> [$dao]]
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `daoName` | `string` | Build time | ENS name for the DAO |

## Outputs

Name them after the line with `=> [$name]`.

| Name | Type | Description |
|------|------|-------------|
| `dao` | `address` | The address the DAO gets |

## Examples

```evml
# Create a new DAO
aragonos:new-dao "my-dao" => [$dao]
```

<!-- HAND-WRITTEN -->

## See Also

- [connect](connect.md) — connect to a DAO
- [install](install.md) — install apps in a DAO
