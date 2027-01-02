---
title: "@safe:address"
---

Predict the single-owner Safe address for safe:new using the deployment contracts on the selected chain.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

**Returns**: `address`

## Syntax

```evml
@safe:address(owner salt?)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `owner` | `address` | Initial sole owner (threshold 1) |
| `[salt]` | `number` | Deployment salt nonce, matching safe:new --salt (defaults to 0) |

<!-- HAND-WRITTEN -->

## Examples

Predict a single-owner Safe, then deploy it with the same salt nonce:

```evml
load safe

set $owner 0x1111111111111111111111111111111111111111
set $salt 42
set $safe @safe:address($owner $salt)
safe:new $owner --salt $salt
```

Omitting the salt is equivalent to `0`, the default for `safe:new`:

```evml
load safe
print @safe:address(@sender)
```

The owner is explicit: use the timelock for a Governor with a timelock,
the final executing forwarder for Aragon OS, the DAO for Aragon OSx, or
the destination proxy representing the source caller for EEZ. Inside a
routed block, `@sender` supplies that block's execution account.

## Deployment configuration

This helper predicts `safe:new owner --salt salt` with one owner and
threshold 1. It reads singleton code over RPC to choose the same Safe
1.5.0 deployment as the command. The canonical deployment takes priority.
A chain with only the alternate CREATE2 deployment gives a different address.
When neither singleton is present, prediction uses the canonical addresses.
A prediction alone does not establish that the chain can deploy the Safe.

The salt is a uint256 deployment value, separate from the Safe transaction
nonce returned by `@safe:nonce`. Prediction works inside batches and proposals.
It does not check whether the Safe exists or who owns it now. Owners and
threshold may change after deployment without changing this address.

## See Also

- [safe:new](../commands/new.md)
- [@safe:owners](owners.md)
- [@safe:nonce](nonce.md)
