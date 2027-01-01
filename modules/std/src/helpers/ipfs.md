---
title: "@ipfs"
---

Upload text content to IPFS and return the CID.

**Returns**: `string`

## Syntax

```evml
@ipfs(text)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `text` | `string` | Content to upload |

## Examples

```evml
# Upload text to IPFS
set $cid @ipfs("hello world")
```

<!-- HAND-WRITTEN -->

Content is pinned byte-exact as plain text, so the CID addresses exactly the
text you uploaded — a pinned module file can be loaded directly with
[`load --from`](../commands/load.md).

## Editing and simulation

Previewing an `@ipfs` call never uploads the text. A dry run with
`interpret()` refuses uploads. In a simulation, `@ipfs` computes the
CID locally for up to 256 KiB of UTF-8 text. `@ipfs.get` can read that
text in the same simulation without a gateway or a Pinata token.

A live upload checks the returned CID against the text for files up to
256 KiB. Larger uploads depend on the service's chunking, so only the
CID format is checked at upload time.

## See Also

- [@ens:contenthash](../../../ens/src/helpers/contenthash.md) — encode IPFS hash for ENS
