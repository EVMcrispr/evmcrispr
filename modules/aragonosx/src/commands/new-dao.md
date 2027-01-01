---
title: "aragonosx:new-dao"
---

Create a new Aragon OSx DAO with an initial governance plugin.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: build-time inputs only. Plugin setup and predicted DAO bindings require concrete initialization inputs.

## Syntax

```evml
aragonosx:new-dao <plugin> [...params] [=> [$dao]]
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `plugin` | `repo` | Build time | Governance plugin repo (e.g. admin, token-voting) |
| `[...params]` | `any` | Build time | Plugin setup parameters |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--subdomain` | `string` | Build time | ENS subdomain to register (e.g. `mydao` for mydao.dao.eth) |
| `--dao-uri` | `string` | Build time | DAO URI (EIP-4824) |
| `--metadata` | `string` | Build time | DAO metadata (conventionally an IPFS URI) |
| `--version` | `string` | Build time | Plugin version as <release>.<build> (default latest) |

## Outputs

Name them after the line with `=> [$name]`.

| Name | Type | Description |
|------|------|-------------|
| `dao` | `address` | The address the DAO gets |

<!-- HAND-WRITTEN -->

## Examples

```evml
# Create a DAO controlled by a single admin account
aragonosx:new-dao admin @me [0x0000000000000000000000000000000000000000 0] => [$dao]
aragonosx:connect $dao (
  aragonosx:propose admin (
    aragonosx:grant ROOT on dao to @me
  )
)
```

## Notes

- The plugin setup parameters follow the same encoding as `install` (here: the admin address and a `(target, operation)` target config, where the zero address targets the DAO itself).
- `=> [$dao]` names the predicted DAO address, and the DAO is pre-cached so a `connect $dao` later in the same script works before any indexer has seen it.
