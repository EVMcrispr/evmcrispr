---
title: "sim:set-nonce"
---

Set the nonce of an account in a fork simulation: the one its next transaction has.

Smart blocks: cannot be nested. This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.

## Syntax

```evml
sim:set-nonce <address> <nonce>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `address` | `address` | Build time | Contract or account address |
| `nonce` | `number` | Build time | Next nonce |

## Examples

```evml
# Send a transaction at a later nonce
sim:fork (
  sim:set-nonce @me 7
  send 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 --nonce 7
)
```

<!-- HAND-WRITTEN -->

## See Also

