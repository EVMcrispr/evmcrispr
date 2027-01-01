---
title: "acl:transfer-ownership"
---

Transfer the ownership of `contract` to `newOwner`. On Ownable2Step contracts this stages the pending owner, who must then accept.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Supports runtime fields inside smart blocks. Use explicit `@helper!` expressions or captured outputs; other fields are evaluated at build time.

## Syntax

```evml
acl:transfer-ownership <of> <contract> <to> <newOwner>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `of` | `keyword` | Build time | Keyword `of` |
| `contract` | `address` | Runtime in smart blocks | Ownable contract address |
| `to` | `keyword` | Build time | Keyword `to` |
| `newOwner` | `address` | Runtime in smart blocks | New owner address |

<!-- HAND-WRITTEN -->

## Examples

```evml
load acl

# Hand over a token contract to the DAO treasury
acl:transfer-ownership of 0xC18360217D8F7Ab5e7c516566761Ea12Ce7F9D72 to 0x4F2083f5fBede34C2714aFfb3105539775f7FE64
```

## Notes

- Must be sent by the current owner.
- On plain `Ownable` contracts the transfer is immediate. On `Ownable2Step`
  contracts this only stages the pending owner, who must then run
  [acl:accept-ownership](accept-ownership.md); passing the zero address cancels
  a pending transfer.

## See Also

- [acl:accept-ownership](accept-ownership.md) — finalize a two-step transfer
- [@acl:owner](../helpers/owner.md) — read the current owner
- [@acl:pendingOwner](../helpers/pendingOwner.md) — read the pending owner
