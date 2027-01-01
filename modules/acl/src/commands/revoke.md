---
title: "acl:revoke"
---

Revoke a role on an AccessControl contract (string roles, hashed with keccak256) or an AccessManager (numeric role ids).

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Supports runtime fields inside smart blocks. Use explicit `@helper!` expressions or captured outputs; other fields are evaluated at build time.

## Syntax

```evml
acl:revoke <role> <on> <target> <from> <account>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `role` | `number \| string \| bytes32` | Runtime in smart blocks | Role name (e.g. MINTER_ROLE), bytes32 value, or AccessManager role id; runtime roles must be bytes32 or integers |
| `on` | `keyword` | Build time | Keyword `on` |
| `target` | `address` | Runtime in smart blocks | AccessControl contract or AccessManager address |
| `from` | `keyword` | Build time | Keyword `from` |
| `account` | `address` | Runtime in smart blocks | Account to revoke from |

<!-- HAND-WRITTEN -->

## Examples

```evml
load acl

set $token 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb
set $manager 0xc0dbDcA66a0636236fAbe1B3C16B1bD4C84bB1E1

# AccessControl
acl:revoke MINTER_ROLE on $token from 0x4F2083f5fBede34C2714aFfb3105539775f7FE64

# AccessManager
acl:revoke 42 on $manager from 0x4F2083f5fBede34C2714aFfb3105539775f7FE64
```

## Notes

- Role resolution follows the same rules as [acl:grant](grant.md): string
  roles are AccessControl bytes32 roles, numeric ids are AccessManager roles.
- The sender must hold the role's admin role.

## See Also

- [acl:grant](grant.md) — grant a role
- [@acl:hasRole](../helpers/hasRole.md) — check membership
