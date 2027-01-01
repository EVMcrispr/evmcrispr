---
title: "frames:rotate-key"
---

Rehearse signed reference validator rotation and recovery on disposable forks.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: cannot be nested. A migration rehearsal needs independent disposable forks.

## Syntax

```evml
frames:rotate-key <account>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `account` | `address` | Build time | Configured direct ERC-8286 reference account |

<!-- HAND-WRITTEN -->

## Rehearse a rotation

Replace the placeholder account with the address configured in the fixture host.

```evml
load frames
set $account 0x1111111111111111111111111111111111111111
frames:rotate-key $account
```

This runs the same complete secp256k1 to leanSPHINCS rehearsal as
[frames:migrate](migrate.md). Follow its host setup with disposable
forks and externally signed transactions. Neither command emits a send
action. Both print a JSON report after all checks pass.

Rotation requires a successful independent proof with the new key and
a tested restoration using a surviving key. Losing all keys remains
unrecoverable by this procedure. The executor keeps its authority.
Protocol key status, relay eligibility and application behavior are
separate from account authorization.
