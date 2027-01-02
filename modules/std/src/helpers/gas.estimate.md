---
title: "@gas.estimate"
---

Estimate the gas required for a contract call.

**Returns**: `number`

## Syntax

```evml
@gas.estimate(address signature ...params)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `address` | `address` | Target contract address |
| `signature` | `write-abi` | Function signature (e.g. "transfer(address,uint256)") |
| `[...params]` | `any` | Arguments matching the signature types |

<!-- HAND-WRITTEN -->

The estimate uses `@sender` when available, including the account an
enclosing block acts as. Without an account the RPC chooses its default.
Inside a fork, the estimate sees earlier changes to contracts and storage.
It can include extra gas to cover subcalls or a refund that only takes
effect at the end of the transaction. If the state changes before the
call runs, its gas requirements can change too.

## Examples

```evml
switch gnosis
print @gas.estimate(0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d "approve(address,uint256)" @sender 0)
```

## See Also
