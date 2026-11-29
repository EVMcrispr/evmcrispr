---
title: "safe:confirm-onchain"
---

Confirm a Safe transaction or Safe message on-chain with approveHash, as an owner or through an owner Safe you complete alone, instead of signing it off-chain.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: build-time inputs only. The Safe, the item and its approvals are read when the script is built, and the approval joins the smart batch as one fixed call.

## Syntax

```evml
safe:confirm-onchain <safe> <target>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `safe` | `address` | Build time | Safe address |
| `target` | `block \| bytes32 \| string` | Build time | Commands composing the transaction to confirm, the safeTxHash of a queued transaction (safeMessageHash with --message), or Safe transaction or Safe message JSON |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--message` | `bool` | Build time | The hash is a safeMessageHash, not a safeTxHash |
| `--via` | `address` | Build time | Owner Safe to confirm through, when you own several owner Safes |
| `--nonce` | `number` | Build time | Safe nonce of the transaction a command block composes (defaults to the on-chain nonce, after the executions the script already collected) |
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

<!-- HAND-WRITTEN -->

Sends `approveHash(hash)` to the Safe. The Safe stores the confirmation, and
executions and EIP-1271 checks count it towards the threshold without an
off-chain signature. It costs gas but needs no Safe Transaction Service and no
JSON exchange; the service lists it as a confirmation of queued transactions.
It works for Safe transactions and Safe messages alike.

Before confirming, the command refuses on
a blocking finding until the matching `--allow-*` option names what you
reviewed, like [safe:confirm](confirm.md). A queued hash is fetched from the
service and must hash back to itself, and other transactions queued at the
same nonce block it unless `--allow-competing` is set. It refuses non-owners
and consumed nonces, and does nothing if the owner already confirmed.

## A command block

Instead of a hash or JSON, the transaction can be written where it is
confirmed: a block of commands, like the one of
[safe:propose](propose.md), composed at `--nonce` (the on-chain nonce by
default). Nothing is fetched, so the transaction need not be queued anywhere
yet, and it is reviewed like any other.

`--hash` names the hash the transaction must have. When the commands, the
nonce or the Safe make another one, the command stops before anything is
signed or sent. It is how a script that follows a written procedure checks
that it rebuilt the transaction the procedure lists. Every command that
builds a Safe transaction or message takes it.

```evml
load safe

set $safe 0x5afe3855358e112b5647b952709e6165e1c1eeee
set $ownerSafe 0x4444444444444444444444444444444444444444
set $newOwner 0x5555555555555555555555555555555555555555

# The owner Safe queues its approval of a transaction that adds an owner.
safe:propose $ownerSafe (
  safe:confirm-onchain $safe (
    safe:add-owner $newOwner --threshold 2
  ) --nonce 9 --allow-new-owners $newOwner
) --nonce 61
```

With `--hash <safeTxHash>` after each `--nonce`, neither Safe's transaction
can be another than the expected one.

## Owner Safes

When your wallet owns the Safe through an **owner Safe** — a Safe that is
itself an owner — the command finds it and signs for it, up to three levels
deep. A direct owner is used first; if you own several owner Safes at the
same depth, pick one with `--via <ownerSafe>`.
The owner Safe sends `approveHash` in a transaction of its own, which you
send when you complete it alone (its threshold, and those below it, are 1).
When it needs more signatures, queue its confirmation with
[safe:confirm](confirm.md) instead.

Inside another Safe's block, the enclosing Safe is the one confirming. The
transaction that block becomes carries what it approves (in the JSON of
[safe:propose-offline](propose-offline.md), its `approves`), and is reviewed
by it: whoever signs or executes the enclosing Safe's transaction names the
same owners, threshold or delegatecalls with `--allow-*` options, since
approving is signing. The command around a `safe:confirm-onchain` does not
ask for them again: they are named once, where it stands, and the others who
confirm or execute the enclosing transaction later name them in their own
scripts. An approval of a hash the review cannot find, in the
JSON or on the other Safe's Transaction Service queue, is refused until
`--allow-approved-hashes <hash>` names it. One whose hash cannot be read from
the transaction, such as an argument of a smart batch resolved at execution
time, is always refused.

## Examples

```evml
load safe

set $mySafe 0x5afe3855358e112b5647b952709e6165e1c1eeee
safe:confirm-onchain $mySafe 0x2c9c1f8f2a816f9ffe3ee902e08c02e01e9060e353fa892ee7d1cf27454935cb
```

Once enough owners have confirmed, any account runs it with
[safe:execute](execute.md); an owner who executes needs no confirmation of its
own. An on-chain confirmation cannot be withdrawn: to cancel it, execute a
rejection at the same nonce (`safe:propose $mySafe cancel --nonce <n>`).
