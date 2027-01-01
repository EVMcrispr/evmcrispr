---
title: "@bridges:status"
---

Progress of a bridge transfer: pending, claimable, done, failed (arrived but did not execute; retry it on the destination), refunded (it will not arrive; the funds go back to the sender), or unknown. Poll it with `loop until` to wait for a transfer to become claimable or arrive.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

**Returns**: `string`

## Syntax

```evml
@bridges:status(transferId adapter? fromChain?)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `transferId` | `string` | Transaction hash of the bridge on the source chain |
| `[adapter]` | `bridge-adapter` | Adapter that initiated the transfer (default: detected from the source transaction) |
| `[fromChain]` | `chain` | Source chain of the transfer (default: probed across supported chains) |

<!-- HAND-WRITTEN -->

If the transaction appears on several chains, specify the adapter and the source chain. For transfers made in a simulation, both arguments must match the simulated transfer when supplied.

If a transaction uses several bridges, specify the adapter. When several transfers on the same bridge share a hash, the status can be `unknown`. Use a separate transaction for each transfer that needs an individual claim. An unavailable status service can also return `unknown`.

For a group of Ethereum deposits to Arbitrum in one transaction, `done`
means every deposit arrived. A failed deposit takes priority over an open
ticket. Use `bridges:claim` on Arbitrum to redeem any open tickets.

On OP Stack chains, the messenger can fail to deliver a payment even when
the transaction succeeds. The status checks the message and recognizes a
later successful replay. When the check is unavailable it returns `unknown`.

## Examples

```evml
load bridges
load std

print @bridges:status(0x1111111111111111111111111111111111111111111111111111111111111111)
```

Poll until a CCTP transfer is ready to claim, then finalize it on the destination chain:

```evml
load bridges
load std

set $transferId 0x1111111111111111111111111111111111111111111111111111111111111111
loop until @bool(@bridges:status($transferId) == "claimable") (
  wait 30s
)
switch base
bridges:claim $transferId
```

## See Also

- [bridges:bridge](../commands/bridge.md)
- [bridges:claim](../commands/claim.md)
