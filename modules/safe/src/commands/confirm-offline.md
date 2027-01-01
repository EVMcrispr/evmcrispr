---
title: "safe:confirm-offline"
---

Sign a Safe transaction or Safe message as an owner, or through an owner Safe, without posting it to the Safe Transaction Service.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: cannot be nested. This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.

## Syntax

```evml
safe:confirm-offline <safe> <signable> [=> [$signed]]
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `safe` | `address` | Build time | Safe address |
| `signable` | `bytes32 \| string` | Build time | Safe transaction or Safe message JSON, or the hash of one queued on the service (exported with its confirmations) |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--message` | `bool` | Build time | The hash is a safeMessageHash, not a safeTxHash |
| `--via` | `address` | Build time | Owner Safe to sign through, when you own several owner Safes |
| `--hash` | `bytes32` | Build time | safeTxHash (or safeMessageHash) the transaction or message must have: when it differs the command stops before signing or sending anything |
| `--allow-delegate-call-to` | `address \| array` | Build time | Contracts the transaction may delegatecall besides MultiSendCallOnly, SafeMigration, SignMessageLib and fully decoded MultiSend or ERC-8211 batches |
| `--allow-new-owners` | `address \| array` | Build time | Owners the transaction may add |
| `--allow-removed-owners` | `address \| array` | Build time | Owners the transaction may remove |
| `--allow-change-threshold-to` | `number` | Build time | Threshold the transaction may leave the Safe with |
| `--allow-new-modules` | `address \| array` | Build time | Modules the transaction may enable |
| `--allow-guard-to` | `address \| string` | Build time | Transaction guard the transaction may leave the Safe with (none removes it) |
| `--allow-module-guard-to` | `address \| string` | Build time | Module guard the transaction may leave the Safe with (none removes it) |
| `--allow-fallback-handler-to` | `address \| string` | Build time | Fallback handler the transaction may leave the Safe with (none removes it) |
| `--allow-approved-hashes` | `bytes32 \| array` | Build time | Hashes the transaction may approve on another Safe although the review could not find what they authorize |
| `--allow-gas-refund` | `bool` | Build time | Sign or execute despite a gas refund (gasPrice, gasToken or refundReceiver set) |
| `--allow-competing` | `bool` | Build time | Sign or execute although other transactions are queued at the same nonce |

## Outputs

Name them after the line with `=> [$name]`.

| Name | Type | Description |
|------|------|-------------|
| `signed` | `any` | The signed JSON |

<!-- HAND-WRITTEN -->

Adds the connected owner's signature to a Safe transaction or Safe message and
gives the signed JSON, which `=> [$tx]` names, without posting anything. Pass the JSON
on to the next owner, merge parallel signatures with
[@safe:merge](../helpers/merge.md), and finally
[execute](execute.md) it, or post it to the queue with
[safe:propose](propose.md).

Before your wallet prompts, it reviews the item like
[safe:confirm](confirm.md): it refuses on
a blocking finding until the matching `--allow-*` option names what you
reviewed. Competing transactions are only checked for a hash fetched from the
service, since JSON does not reach it.

The Safe commands are named after where their result goes: the Safe
Transaction Service (`propose`, `confirm`), a variable holding JSON
(`propose-offline`, `confirm-offline`), or the chain (`confirm-onchain`,
`execute`). See [Offline Safe transactions](/guides/offline-safe/) for the complete flows.

Given a hash instead of JSON, the queued transaction (or, with `--message`,
message) is fetched from the Safe Transaction Service, checked against the
hash, and exported with its owner confirmations plus your signature. That is
how a queued transaction moves to the JSON flow, for example to add contract
signatures the service cannot hold.

The connected account must be a current owner, directly or through owner
Safes, and the Safe must be >=1.3.0.
Read the hashes your wallet will show with [@safe:verify](../helpers/verify.md)
before signing.

Signing needs a real wallet. In a simulation the confirmation is written on
the fork as an on-chain approval (see
[safe:propose](propose.md#in-a-simulation)) and the JSON goes on without a
signature for it: it still executes in that simulation, where the Safe
counts the approvals, and carries nothing to use outside it.

## Owner Safes

When your wallet owns the Safe through an **owner Safe** — a Safe that is
itself an owner — the command finds it and signs for it, up to three levels
deep. A direct owner is used first; if you own several owner Safes at the
same depth, pick one with `--via <ownerSafe>`.
Your signature is stored under the owner Safe inside the JSON. Each of the
owner Safe's owners runs the same command, and the owner Safe's signature is
complete once its threshold is met; `@safe:verify` shows the progress
(`1 of 2`). The message the owner Safe signs follows the Safe's version:
the hash for Safe >=1.5.0, the EIP-712 preimage below it.

## Examples

```evml novalidate
safe:confirm-offline $mySafe $tx => [$tx]
```

```evml
load safe

set $mySafe 0x5afe3855358e112b5647b952709e6165e1c1eeee
safe:confirm-offline $mySafe 0x2c9c1f8f2a816f9ffe3ee902e08c02e01e9060e353fa892ee7d1cf27454935cb => [$tx]
```

This follows the prepare/sign/execute separation in the
[Agglayer Safe multisig tools](https://github.com/agglayer/agglayer-contracts/tree/main/tools/safeMultisig).
