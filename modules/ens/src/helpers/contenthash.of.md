---
title: "@ens:contenthash.of"
---

Read the decoded content hash of an ENS name (e.g. ipfs://…).

**On-chain (`@ens:contenthash.of!`)**: Mainnet only; reads the raw bytes (compare against @ens:contenthash), empty where there is no record, and refuses a record kept on a server.

**Returns**: `string`

## Syntax

```evml
@ens:contenthash.of(name)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `name` | `string` | ENS name (e.g. vitalik.eth) |

## Examples

```evml
# Read the content hash behind a name
set $hash @ens:contenthash.of("vitalik.eth")
print $hash
```

<!-- HAND-WRITTEN -->

## On-chain face (@ens:contenthash.of!)

Mainnet only. Reads the raw multicodec bytes the resolver holds (the decoded
`ipfs://…` form is off-chain work) through the Universal Resolver, as `@addr!`
does. A name with no resolver or no record reads as empty bytes instead of
erroring.

A record kept on a server (CCIP-read, as `*.cb.id` names have) is refused when
the script is built: an assertion cannot ask a server, and it would read as if
nothing were set. The check is of that moment: a name moved to a server
afterwards reads as empty bytes.

The plain `@ens:contenthash` encoder produces
the same raw bytes from a URI, so pinning a site's content is:

```evml novalidate
assert [@ens:contenthash.of!(mysite.eth) == @ens:contenthash("ipfs://Qm...")]
```

## See Also
