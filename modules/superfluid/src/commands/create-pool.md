---
title: "superfluid:create-pool"
---

Create a GDA distribution pool for a SuperToken. Members hold units and every distribution splits pro-rata to units. The prediction reads the pool factory's account nonce, so it assumes no other pool is created on the chain between planning and execution.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Supports runtime fields inside smart blocks. Use explicit `@helper!` expressions or captured outputs; other fields are evaluated at build time.

## Syntax

```evml
superfluid:create-pool <token> [=> [$pool]]
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `token` | `supertoken` | Build time | SuperToken symbol (e.g. USDCx) or address the pool distributes |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--admin` | `address` | Runtime in smart blocks | Pool admin, the only account that can update member units (defaults to the connected account) |
| `--transferable-units` | `bool` | Runtime in smart blocks | Let members transfer their units (default false) |
| `--open-distribution` | `bool` | Runtime in smart blocks | Let anyone distribute through the pool, not just the admin (default false) |

## Outputs

Name them after the line with `=> [$name]`.

| Name | Type | Description |
|------|------|-------------|
| `pool` | `address` | The address the pool gets |

## Examples

```evml
# Create a rewards pool, weight two members 3:1 and distribute 400 xDAIx (alice receives 300, bob 100)
set $alice 0x8790B75cF2BD36a2502A24e0E16AA1B23eBeBC71
set $bob 0x4F2083f5fBede34C2714aFfb3105539775f7FE64

superfluid:create-pool xDAIx => [$rewards]
superfluid:set-units 3 to $alice in $rewards
superfluid:set-units 1 to $bob in $rewards
superfluid:distribute 400e18 xDAIx to $rewards
```

<!-- HAND-WRITTEN -->

## See Also
