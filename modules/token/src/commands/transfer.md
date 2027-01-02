---
title: "token:transfer"
---

Transfer `amount` to `recipient`. Sends ERC20 tokens of the connected account.

Supports runtime fields inside smart blocks. Use explicit `@helper!` expressions or captured outputs; other fields are evaluated at build time.

## Syntax

```evml
token:transfer <amount> <token> <to> <recipient>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `amount` | `number` | Runtime in smart blocks | Amount in token units (wei) |
| `token` | `address` | Runtime in smart blocks | Token address |
| `to` | `keyword` | Build time | Keyword `to` |
| `recipient` | `address` | Runtime in smart blocks | Recipient |

<!-- HAND-WRITTEN -->

## Examples

```evml
load token

set $token 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb
set $recipient 0x4F2083f5fBede34C2714aFfb3105539775f7FE64

token:transfer 100e18 $token to $recipient

# Transfer using a human-readable amount
token:transfer @token:amount(DAI 50) @token(DAI) to $recipient
```

## See Also

- [token:transfer-from](transfer-from.md) / [token:disperse](disperse.md)
- `@balance`
