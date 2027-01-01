---
title: "aragonos:new-token"
---

Create a new MiniMe token with configurable name, symbol, and decimals.

Supports runtime fields inside smart blocks. Use explicit `@helper!` expressions or captured outputs; other fields are evaluated at build time.

## Syntax

```evml
aragonos:new-token <name> <symbol> <controller> [decimals] [transferable] [=> [$token]]
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `name` | `string` | Runtime in smart blocks | Token name |
| `symbol` | `string` | Runtime in smart blocks | Token symbol |
| `controller` | `address` | Runtime in smart blocks | Token controller address |
| `[decimals]` | `number` | Runtime in smart blocks | Decimal places |
| `[transferable]` | `bool` | Runtime in smart blocks | Whether the token is transferable |

## Outputs

Name them after the line with `=> [$name]`.

| Name | Type | Description |
|------|------|-------------|
| `token` | `address` | The address the token gets |

## Examples

```evml
# Create a standard MiniMe token
aragonos:new-token "My Token" "TKN" @me => [$token]
```

<!-- HAND-WRITTEN -->

## See Also

- [new-dao](new-dao.md) — create a DAO
- [install](install.md) — install apps
