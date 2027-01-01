---
title: "proxies:upgrade-beacon"
---

Upgrade the beacon `beacon` to `implementation`. Upgrades every beacon proxy that points to the UpgradeableBeacon at once.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Supports runtime fields inside smart blocks. Use explicit `@helper!` expressions or captured outputs; other fields are evaluated at build time.

## Syntax

```evml
proxies:upgrade-beacon <beacon> <to> <implementation>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `beacon` | `address` | Runtime in smart blocks | UpgradeableBeacon address |
| `to` | `keyword` | Build time | Keyword `to` |
| `implementation` | `address` | Runtime in smart blocks | New implementation address |

<!-- HAND-WRITTEN -->

## Examples

```evml
load proxies

set $beacon 0xabcdef0123456789abcdef0123456789abcdef01
proxies:upgrade-beacon $beacon to 0x4F2083f5fBede34C2714aFfb3105539775f7FE64
```

## Notes

- Every `BeaconProxy` pointing at the beacon starts using the new
  implementation immediately.
- Must be sent by the beacon's owner.

## See Also

- [proxies:upgrade](upgrade.md) — upgrade transparent/UUPS proxies
- [@proxies:beacon](../helpers/beacon.md) — find a proxy's beacon
