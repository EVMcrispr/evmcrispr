---
title: "@frames:inspect"
---

Read ERC-8286 frame modes, route, installed validators and reference signers as JSON.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

**Returns**: `string`

## Syntax

```evml
@frames:inspect(address validator?)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `address` | `address` | Account address |
| `[validator]` | `address` | Check this validator even if the account cannot enumerate validators |

<!-- HAND-WRITTEN -->

## Example

```evml
load frames
load http

set $account 0x1111111111111111111111111111111111111111
set $validator 0x2222222222222222222222222222222222222222
set $report @frames:inspect($account $validator)
print $report
print @http:json($report modes.batchAtomic)
```

Replace the example addresses with addresses on the selected chain. The helper
reads one block from the script's RPC and needs no wallet. It signs and sends
nothing. The capability probes also appear under `erc8286` in `@accounts:inspect`.

## Reading the report

`address`, `chainId`, `blockNumber` (decimal string), `accountCodeHash` and
`accountId` identify what was read. A `null` result means the probe was
unavailable or inapplicable. A `false` result is a negative answer.

- `executionRoute` is 0 for protocol dispatch or 1 for contract dispatch.
  Other values are unsupported. For route 1, `revertingSingle` checks the
  ordinary ERC-7579 single-call mode needed by the account's `execute`.
- `supportsModule11` checks the frame validator module type.
  `supportsApprovalMode3` checks approval for execution and payment together.
- `modes.single` and `modes.singleAtomic` describe one SENDER frame.
  `modes.batch` and `modes.batchAtomic` describe multiple SENDER frames.
  An atomic group includes the last frame joined by its predecessor.
  A mixed transaction needs both corresponding modes.
- `enumerationComplete` records whether the account-specific
  `getFrameValidators()` view returned a usable list of at most 32 addresses.
  ERC-8286 does not require this view. `validators` includes the optional
  `requestedValidator` even when enumeration is incomplete. Each `installed`
  result checks module type 11 with the displayed `context` (`0x` here).
  A deployment may require a different installation context.
- On the reference account, `@frames:inspect` checks the runtime and helper
  of each installed reference validator and reports its `scheme` and
  `signer` from the account configuration. The signer is a secp256k1 address
  or a raw 36-byte leanSPHINCS public key. An unexpected runtime stops the read.

These are contract claims. A reported ID or support for type 11 alone cannot
establish compatibility. Using a validator requires trusted deployment pins
from the host and a successful rehearsal of the specific transaction.

## Migration inventory

Read `migration.protocol` independently of `migration.account`. The RPC
reports raw code at the same block as the capability probes.

| `protocol.kind` | Observation | `protocol.originalKey` |
|---|---|---|
| `eoa` | Empty code, which also occurs at an unused address | `unknown` |
| `eip7702` | Exactly `0xef0100` followed by 20 bytes | `enabled` |
| `eip7851-candidate` | Exactly `0xef0101` followed by 20 bytes | `unknown` |
| `contract` | Ordinary runtime code | `not-applicable` |
| `unknown` | Ambiguous or malformed code | `unknown` |

For a delegation, compare `target` and `targetCodeHash` with independent
deployment pins. A missing or unreadable target has a null hash. An ordinary
RPC leaves EIP-7851 and EIP-8151 enforcement unverified. Installing a new
validator cannot prove the original ECDSA key was disabled.

`migration.account.reference` requires the direct account runtime and its
helper to match the reference build. Each installed reference validator
also needs matching validator and helper runtimes before its scheme and
signer appear. Unknown validator schemes or signers are null.
`executorCount` is a decimal string for the reference account when available.
Executors can call as the account. `classical` is `present` for an observed
secp256k1 signer and `unknown` for unresolved authority. `none-observed`
only covers the inspected validator set and zero executors. Recovery,
fallback signatures and upgrade authority still need independent review.

`migration.balanceWei` is a decimal string or null when unavailable. Review
`blockers` before changing any key. Inspection leaves `application`, `relay`,
`erc1271` and `permit` unknown. Rehearse those operations and recovery on
a fork. There is no automatic retry through ERC-4337.
