---
title: "@bridges:status"
---

Progress of a bridge transfer: pending, claimable, done, failed (arrived but did not execute; retry it on the destination), refunded (it will not arrive; the funds go back to the sender), or unknown. It never waits: `wait for` does.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

**Returns**: `string`

## Syntax

```evml
@bridges:status(transferId index? adapter:<value> fromChain:<value>)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `transferId` | `string \| task` | The transfer, as bridges:bridge gave it with => [$transfer], or the transaction hash of the bridge on the source chain |
| `[index]` | `number` | Which transfer of the transaction, counted from 0, when it holds several with the same adapter |
| `adapter:` | `bridge-adapter` | Adapter that initiated the transfer (default: detected from the source transaction) |
| `fromChain:` | `chain` | Source chain of the transfer (default: probed across supported chains) |

<!-- HAND-WRITTEN -->

`adapter` and `fromChain` are written by name:
`@bridges:status($tx adapter:CCTPv2 fromChain:mainnet)`. If the transaction
appears on several chains, specify both. For transfers made in a simulation,
both must match the simulated transfer when supplied.

If a transaction uses several bridges, specify the adapter. When it holds
several transfers of the same bridge, its hash alone gives `unknown`: add the
transfer's index, counted from 0 in the order of the receipt
(`@bridges:status($tx 1)`), or use the `$transfer` that `bridges:bridge` gave.
An unavailable status service can also return `unknown`.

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

Poll a transfer of an earlier script until it is ready to claim, then finalize it on the destination chain. In the script that sends it, `bridges:bridge` waits for that by itself:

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
