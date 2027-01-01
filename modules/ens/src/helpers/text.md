---
title: "@ens:text"
---

Read a text record from an ENS name.

**On-chain (`@ens:text!`)**: Mainnet only. A missing record or a name with no resolver reads as an empty string, and a record kept on a server is refused.

**Returns**: `string`

## Syntax

```evml
@ens:text(name key)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `name` | `string` | ENS name (e.g. vitalik.eth) |
| `key` | `string` | Text record key (e.g. "url", "com.twitter", "description") |

## Examples

```evml
# Read a URL text record
set $url @ens:text("vitalik.eth" "url")
print $url

# Read a Twitter handle
set $twitter @ens:text("vitalik.eth" "com.twitter")
print $twitter
```

<!-- HAND-WRITTEN -->

## On-chain face (@ens:text!)

Mainnet only, like every ENS face: an assertion is judged on the chain it
runs on, and ENS cannot be reached from another chain. Like `@addr!`, it asks
the Universal Resolver, here for `text(node, key)`. A name with no resolver
and a resolver with no record for the key both read as the empty string,
where the plain face errors, so assert against `""` to express absence.

A record kept on a server (CCIP-read, as `*.cb.id` names have) is refused when
the script is built: an assertion cannot ask a server, and it would read as if
nothing were set. The check is of that moment: a name moved to a server
afterwards reads as the empty string.

## See Also

- [@ens:name](name.md) — reverse-resolve an address
- [@ens:avatar](avatar.md) — get the avatar URI
