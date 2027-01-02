---
title: "acl:accept-default-admin-transfer"
---

Accept the admin role of `contract`. Must be sent by the pending admin, once the schedule of the transfer has passed.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Supports runtime fields inside smart blocks. Use explicit `@helper!` expressions or captured outputs; other fields are evaluated at build time.

## Syntax

```evml
acl:accept-default-admin-transfer <contract>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `contract` | `address` | Runtime in smart blocks | AccessControlDefaultAdminRules contract address |

<!-- HAND-WRITTEN -->

## Examples

```evml
load acl

set $token 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb
acl:accept-default-admin-transfer $token
```

## Notes

- Must be sent by the pending default admin after the accept schedule has
  passed; it revokes the role from the previous admin in the same
  transaction.

## See Also

- [acl:begin-default-admin-transfer](begin-default-admin-transfer.md)
- [@acl:pendingDefaultAdmin](../helpers/pendingDefaultAdmin.md)
