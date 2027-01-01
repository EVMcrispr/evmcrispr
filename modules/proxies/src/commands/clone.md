---
title: "proxies:clone"
---

Deploy an ERC-1167 minimal proxy (clone) of an implementation contract. Pass --salt for a deterministic CREATE2 deployment.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: build-time inputs only. Implementation, factory and salt determine the bound clone address.

## Syntax

```evml
proxies:clone <implementation> [=> [$clone]]
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `implementation` | `address` | Build time | Implementation contract the clone delegates to |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--salt` | `bytes32` | Build time | Salt for deterministic CREATE2 deployment through the Arachnid deployer (override with --via) |
| `--via` | `address` | Build time | Override the CREATE2 factory address used with --salt |
| `--from` | `address` | Build time | Deprecated: run the command inside `switch --as <address> ( … )`. Sender address. Defaults to the acting account. For plain CREATE this is also the prediction deployer. |

## Outputs

Name them after the line with `=> [$name]`.

| Name | Type | Description |
|------|------|-------------|
| `clone` | `address` | The address the clone gets |

<!-- HAND-WRITTEN -->

## Examples

```evml
load proxies

set $vestingImplementation 0xf8D1677c8a0c961938bf2f9aDc3F3CFDA759A9d9

# Plain CREATE clone
proxies:clone $vestingImplementation => [$vesting]
exec $vesting initialize(address,uint64) @me 1767225600

# Deterministic CREATE2 clone (batchable, predictable address)
proxies:clone $vestingImplementation --salt 0x0000000000000000000000000000000000000000000000000000000000000001 => [$vesting]
```

## Notes

- Deploys an ERC-1167 minimal proxy that delegates every call to the
  implementation. Clones are cheap but not upgradeable.
- The predicted address is bound to the variable before deployment, so later
  commands in the same script can use it.
- If another transaction takes the predicted nonce, the plain CREATE
  receipt shows a different address. The script stops before calling
  that clone. Check the receipt before retrying.
- Plain CREATE clones cannot run inside a batch (the nonce-based prediction
  would drift) — use `--salt` there.
- A plain CREATE clone is predicted from the acting account: the connected
  one, or the account of an enclosing `switch --as <address> ( … )`. The
  `--from` option is deprecated.

## See Also

- [@proxies:predictClone](../helpers/predictClone.md) — predict without deploying
