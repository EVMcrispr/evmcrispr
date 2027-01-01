---
title: "sim:set-code"
---

Set the bytecode at an address in a fork simulation.

Smart blocks: cannot be nested. This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.

## Syntax

```evml
sim:set-code <address> <bytecode>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `address` | `string` | Build time | Contract or account address |
| `bytecode` | `string` | Build time | New bytecode to set |

## Examples

```evml
# Replace contract bytecode in a fork
sim:fork --using anvil (
  sim:set-code 0x64c007ba4ab6184753dc1e8e7263e8d06831c5f6 0x600160005260206000f3
)
```

<!-- HAND-WRITTEN -->

Supply a valid account address and the deployed runtime bytecode in
whole hexadecimal bytes starting with `0x`. Use `0x` alone to clear the code.

## See Also

- [set-storage-at](set-storage-at.md) — override a storage slot
- [fork](fork.md) — fork the chain
- [@contracts:codeAt](../../../contracts/src/helpers/codeAt.md) — read bytecode
