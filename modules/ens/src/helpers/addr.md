---
title: "@ens:addr"
---

Resolve an ENS name to an address, optionally per coin type.

**On-chain (`@ens:addr!`)**: Mainnet only. A name with no resolver set reads as the zero address, and one whose address is kept on a server is refused.

**Returns**: `address`

## Syntax

```evml
@ens:addr(name coinType?)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `name` | `string` | ENS name (e.g. vitalik.eth) |
| `[coinType]` | `number` | ENSIP-9/11 coin type (defaults to 60, ETH) |

## Examples

```evml
# Resolve a name to an address
set $addr @ens:addr("vitalik.eth")
print $addr
```

<!-- HAND-WRITTEN -->

## See Also

## On-chain face (@addr!)

Resolve the name at assertion time through the Universal Resolver, as
every ENS client does: `resolve(dnsName, addr(node))`, with the name encoded
at composition time. It reads ENSv2 names and ENS v1 names alike; a name with
no resolver reads as the zero address instead of reverting.

A record kept on a server (CCIP-read, as `*.cb.id` names have) is refused when
the script is built: an assertion cannot ask a server, and it would read as if
nothing were set. The check is of that moment: a name moved to a server
afterwards reads as the zero address.
