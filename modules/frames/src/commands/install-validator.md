---
title: "frames:install-validator"
---

Install a pinned reference validator in a standalone ERC-8286 account transaction.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: cannot be nested. A validator change needs its own frames:tx.

## Syntax

```evml
frames:install-validator <validator> <initData>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `validator` | `address` | Build time | Uninstalled pinned reference validator |
| `initData` | `bytes` | Build time | ABI-encoded secp256k1 signer address or raw 36-byte leanSPHINCS public key |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--gas` | `number` | Build time | Execution gas for the install call, overriding the frames:tx limit for this call |

<!-- HAND-WRITTEN -->

## Review an installation

Use one command in a configured reference [frames:tx](tx.md). Here
`$old` is the current validator address. The host must pin both validators
on the same account and deploy the destination validator and its helper
before this transaction. `$pqConfig` is the nonzero 36-byte public key
of the host's leanSPHINCS signer. Keep private keys outside EVML.

Replace the placeholder account with the address configured in the fixture host.
Use the illustrated public test key only on a disposable chain.

```evml
load frames
set $account 0x1111111111111111111111111111111111111111
set $old 0x203fbA5748Bc2c724de30D2F44D6E2A898c5815B
set $pqValidator 0x7309Af13D3E9A0CfaaF7D8757F856F8669332b43
set $pqConfig 0x81bb540acd7d0f1cbe22541a629baac7dfab8050723f30790d0a7f2f3896bea66adaf442
frames:tx --account $account --validator $old --gas 78000 --state-gas 650000 --max-fee 1000000000000000 --max-priority-fee-per-gas 1 (
  frames:install-validator $pqValidator $pqConfig --gas 200000
)
```

The account calls `installModule(11, validator, initData)` on itself.
The command neither deploys code nor switches the host's default signer.
The example gives VERIFY 78,000 execution gas and the install call
200,000 execution gas. The body reserves 650,000 state gas. The local
leanSPHINCS installation used 489,600 state gas, above the 200,000
default. Rehearse these limits for your deployment. Raising the VERIFY
limit can exceed the public mempool validation budget.

A successful installation leaves the existing validator usable.
Inspect the account, test the new signer in a separate transaction and
rehearse recovery before considering [removal](uninstall-validator.md).
