---
title: "@semaphore:verify"
---

Check a Semaphore membership proof against a group with the contract's view verifier: no transaction and no nullifier recording.

**On-chain (`@semaphore:verify!`)**: The proof JSON must be known when the script is built. The group id and state may both be read when the assertion runs.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

**Returns**: `bool`

## Syntax

```evml
@semaphore:verify(proof group)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `proof` | `string` | Proof JSON from semaphore:prove |
| `group` | `number` | Group id |

<!-- HAND-WRITTEN -->

## On-chain face (@semaphore:verify!)

The proof JSON determines the tuple encoded when the script is built.
A live group id can select the group at execution. The singleton judges
the proof against its current root. A missing group reverts on both faces.

## See Also

- [semaphore:validate](../commands/validate.md) — the transactional counterpart
