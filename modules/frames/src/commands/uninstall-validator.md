---
title: "frames:uninstall-validator"
---

Remove a pinned reference validator in a standalone ERC-8286 account transaction authorized by another validator.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: cannot be nested. A validator change needs its own frames:tx.

## Syntax

```evml
frames:uninstall-validator <validator>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `validator` | `address` | Build time | Installed reference validator to remove |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--gas` | `number` | Build time | Execution gas for the uninstall call, overriding the frames:tx limit for this call |

<!-- HAND-WRITTEN -->

## Rehearse removal

Use a standalone [frames:tx](tx.md) on a disposable fork with a configured
reference account. Select a different installed validator with
`--validator`, even when the host already defaults to it. In this example
`$old` is the validator address to remove. A surviving validator must
authorize the transaction. Test the new authority and recovery separately
before removal.

Replace the placeholder account with the address configured in the fixture host.

```evml
load frames
set $account 0x1111111111111111111111111111111111111111
set $old 0x203fbA5748Bc2c724de30D2F44D6E2A898c5815B
set $pqValidator 0x7309Af13D3E9A0CfaaF7D8757F856F8669332b43
frames:tx --account $account --validator $pqValidator --gas 78000 --state-gas 650000 --max-fee 1000000000000000 --max-priority-fee-per-gas 1 (
  frames:uninstall-validator $old --gas 200000
)
```

The account calls `uninstallModule(11, validator, 0x)` on itself. This
changes authorization if executed. Check the body outcome and inspect
the account again. Other validators, executors, recovery, upgrades and
ERC-1271 may still permit ECDSA authority. No protocol key is disabled
by this command.
