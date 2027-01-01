---
title: "safe:propose"
---

Queue a Safe transaction, rejection or Safe message on the Safe Transaction Service: a command block, cancel or a message, signed by the wallet as an owner (its confirmation) or a delegate, or signed JSON.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: cannot be nested. This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.

Accepts ordinary `(...)` and smart `!(...)` payload blocks. Smart blocks support explicit `@helper!` expressions and returned-value captures.

## Syntax

```evml
safe:propose <safe> <proposal>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `safe` | `address` | Build time | Safe address |
| `proposal` | `block \| string` | Build time | Commands composing the transaction, `cancel` (with --nonce) to reject a pending one, a message (text or EIP-712 typed data), or signed Safe transaction or Safe message JSON |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--salt` | `bytes32` | Build time | Smart-batch storage salt for reproducible offline signing (block forms with !) |
| `--nonce` | `number` | Build time | Safe nonce for a command block (defaults to the next free service nonce), or of the pending transaction to cancel |
| `--origin` | `string` | Build time | Origin tag shown in the Safe UI |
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

<!-- HAND-WRITTEN -->

A dry run with `interpret()` refuses to write to the Safe Transaction
Service, including when you supply JSON with every required signature.

In typed data and Safe JSON, use whole JSON numbers up to
`9007199254740991`. Quote larger integers as decimal strings.
Fractional numbers and exponent notation are rejected.

Queues a new Safe transaction or Safe message on the Safe Transaction Service
so the other owners can confirm it, here with [safe:confirm](confirm.md) or
in the Safe web app. The service needs a signature, so the connected wallet
signs it, and it is reviewed like [safe:confirm](confirm.md) before the
wallet prompt: a blocking finding refuses it until the matching `--allow-*`
option names what you reviewed.

- As an owner, directly or through an owner Safe it completes alone (`--via`
  picks among several), its signature is the proposal's first confirmation.
- As a delegate, added by an owner with [safe:delegate](delegate.md), it
  signs a transaction as the proposer: the Safe web app shows it, but the
  service never counts it as a confirmation. A delegate cannot propose a
  Safe message.

On a 1-of-1 Safe, an owner's proposal is already fully confirmed, so its
[safe:execute](execute.md) is not reviewed again; `safe:execute` with the
block proposes, confirms and executes in one step.

The Safe commands are named after where their result goes: the Safe
Transaction Service (`propose`, `confirm`), a variable holding JSON
(`propose-offline`, `confirm-offline`), or the chain (`confirm-onchain`,
`execute`). See the [Safe guide](/guides/safe/) for the complete flows.

## In a simulation

Inside [sim:fork](../../../sim/src/commands/fork.md) nothing is posted and no
wallet signs. The proposal is queued on a Safe Transaction Service the
simulation keeps for itself, where [safe:confirm](confirm.md),
[safe:execute](execute.md) and [@safe:queue](../helpers/queue.md) find it
next to what the real service lists, and it is gone when the fork ends.
Proposing an execution through another Safe leaves the inner transaction
queued until the fork observes that Safe's execution event or its nonce
is consumed.

A confirmation cannot be a signature there, since the fork impersonates
accounts and holds no keys. It is written into the Safe's storage on the
fork as the on-chain approval the Safe counts the same way (what
[safe:confirm-onchain](confirm-onchain.md) leaves), with no transaction, and
the run says so. The acting account proposes and confirms as it would for
real: `switch --as` to another owner for the next confirmation.

```evml
load sim
load safe
load lang

set $safe 0x1111111111111111111111111111111111111111
set $alice 0x5555555555555555555555555555555555555555
set $bob 0x6666666666666666666666666666666666666666

sim:fork --as $alice (
  safe:propose $safe (
    safe:change-threshold 1
  ) --allow-change-threshold-to 1
  set $hash @lang:at(@safe:queue($safe) 0)
  switch --as $bob
  safe:confirm $safe $hash --allow-change-threshold-to 1
  safe:execute $safe $hash --allow-change-threshold-to 1
)
```

The execution is the real `execTransaction`, checked by the Safe against
those approvals. Messages are confirmed the same way, and the Safe answers
EIP-1271 for them on the fork. [safe:confirm-offline](confirm-offline.md)
confirms the same way too, leaving the JSON without a signature, and
[safe:delegate](delegate.md) adds and removes delegates of the simulated
service only. What the simulation does not rehearse is the signing itself.

## Following the proposal

In the terminal and the CLI, the proposal stays open as a status box:
*Proposed (nonce 42) → 1/2 confirmations → Executed in 0x77…*, where
the hash links to the executing transaction on the chain's explorer (the
full hash when the chain has none), *Executed but reverted in 0x77…*
when the Safe ran it but its call failed
(possible with a non-zero `safeTxGas` or `gasPrice`), or *Replaced by
another transaction at nonce 42* when another transaction uses the nonce
first. The run waits until one of those happens; Cancel
stops following without touching the proposal. A `cancel` rejection is
followed the same way. Commands inside the block follow it too: a TWAP
proposed here starts tracking once the Safe executes.

## Examples

Propose a token transfer:

```evml
load safe

set $receiver 0x4F2083f5fBede34C2714aFfb3105539775f7FE64
safe:propose @ens(mysafe.eth) (
  exec @token(DAI) transfer(address,uint256) $receiver 100e18
)
```

Batch several actions into one proposal (packed through MultiSendCallOnly) and
manage the Safe itself from inside the block:

```evml
load safe

set $mySafe 0x5afe3855358e112b5647b952709e6165e1c1eeee
set $spender 0x4F2083f5fBede34C2714aFfb3105539775f7FE64

safe:propose $mySafe (
  exec @token(DAI) approve(address,uint256) $spender 100e18
  safe:add-owner 0x64c007ba4ab6184753dc1e8e7263e8d06831c5f6 --threshold 2
) --origin "My app"
```

The nonce of a block defaults to the next free nonce: the on-chain nonce,
skipping past trusted queued proposals. A consumed nonce is refused, and an
proposal over transactions already queued at an explicit `--nonce`
needs `--allow-competing true`, since only one of them can execute.

## Cancel a pending transaction

`cancel` in place of the block proposes a rejection: a zero-value call from
the Safe to itself at the pending transaction's nonce, which is how the Safe
web app rejects one. Once it is confirmed and executed, the pending
transaction can never run.

```evml
load safe

set $mySafe 0x5afe3855358e112b5647b952709e6165e1c1eeee
safe:propose $mySafe cancel --nonce 42
```

`--nonce` is required. A quoted `"cancel"` is a text message instead.

## Messages

A quoted string proposes an off-chain Safe message (EIP-191 text), and EIP-712
typed-data JSON proposes a typed message. Owners confirm it with
`safe:confirm <safe> <safeMessageHash> --message`, and
[@safe:signature](../helpers/signature.md) returns the signature a dapp asks
for:

```evml
load safe

set $mySafe 0x5afe3855358e112b5647b952709e6165e1c1eeee
safe:propose $mySafe "I agree to the terms"
```

## Posting signed JSON

Safe transaction or Safe message JSON signed with
[safe:confirm-offline](confirm-offline.md) is posted as it is: its first owner
signature proposes it and the rest become confirmations, so any account can
post it without a wallet prompt. Posting adds no signature: its signers were
reviewed by [safe:confirm-offline](confirm-offline.md) when they signed.

```evml novalidate
safe:propose $mySafe $tx
```

Owner Safe signatures are posted once complete; those still collecting are
kept out with a warning, and [safe:confirm-offline](confirm-offline.md)
continues them in the JSON.

Set `$safe:apiKey` to lift the anonymous rate limits of the Safe Transaction
Service, or `$safe:serviceUrl` to target a self-hosted service.
