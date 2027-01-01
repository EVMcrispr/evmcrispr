---
title: "safe:propose-offline"
---

Create an unsigned Safe transaction, rejection or Safe message without the Safe Transaction Service, for owners to sign with safe:confirm-offline.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: build-time inputs only. The Safe and its nonce are read when the script is built; the command only prepares JSON and adds no call. Its block takes no smart block and no value resolved on-chain.

Accepts ordinary `(...)` and smart `!(...)` payload blocks. Smart blocks support explicit `@helper!` expressions and returned-value captures.

## Syntax

```evml
safe:propose-offline <safe> <proposal> [=> [$unsigned]]
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `safe` | `address` | Build time | Safe address |
| `proposal` | `block \| string` | Build time | Commands composing the transaction, `cancel` (with --nonce) to reject a pending one, or a message (text or EIP-712 typed data) |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--salt` | `bytes32` | Build time | Smart-batch storage salt for reproducible offline signing (block forms with !) |
| `--nonce` | `number` | Build time | Safe nonce for a command block (defaults to the on-chain nonce, after the executions the script already collected), or of the pending transaction to cancel |
| `--hash` | `bytes32` | Build time | safeTxHash (or safeMessageHash) the transaction or message must have: when it differs the command stops before signing or sending anything |

## Outputs

Name them after the line with `=> [$name]`.

| Name | Type | Description |
|------|------|-------------|
| `unsigned` | `any` | The unsigned JSON, for safe:confirm-offline |

<!-- HAND-WRITTEN -->

Creates an unsigned Safe transaction or Safe message, binds its JSON to the
variable and prints it, without the Safe Transaction Service. No wallet is
needed, so anyone can prepare it, also during simulation. Owners then sign it
with [safe:confirm-offline](confirm-offline.md).

A command block is prepared at the Safe's next nonce: the on-chain one, after
the [safe:execute](execute.md) transactions the script already collected. So
it can sit in a batch between two executions, and be executed there.

Set `--nonce` on `safe:propose-offline` itself. The Safe makes every call in
the block. An inner call cannot choose another sender or set its own nonce,
gas limit or gas fees.

In typed data and Safe JSON, use whole JSON numbers up to
`9007199254740991`. Quote larger integers as decimal strings.
Fractional numbers and exponent notation are rejected.

The Safe commands are named after where their result goes: the Safe
Transaction Service (`propose`, `confirm`), a variable holding JSON
(`propose-offline`, `confirm-offline`), or the chain (`confirm-onchain`,
`execute`). See [Offline Safe transactions](/guides/offline-safe/) for the complete flows.

The JSON contains `chainId`, `safe`, `signatures`, `version: 1` and `kind`,
plus `tx` and `safeTxHash` for a transaction, or `message`, `safeMessageHash`
and the original `content` for a message. A transaction that approves another
Safe's transaction or message (a [safe:confirm-onchain](confirm-onchain.md) in
the block) also carries it in `approves`, so its review can show what the
approval authorizes; each entry counts only for the hash it hashes to. Numeric transaction fields are
decimal strings. Share the complete JSON rather than the block: rebuilding a
block later can produce a different transaction if a helper read changed.

## Examples

A transaction, at the current on-chain nonce unless `--nonce` is given:

```evml
load safe

set $mySafe 0x5afe3855358e112b5647b952709e6165e1c1eeee
safe:propose-offline $mySafe (
  safe:change-threshold 2
) => [$tx]
```

A rejection of the transaction pending at a nonce:

```evml
load safe

set $mySafe 0x5afe3855358e112b5647b952709e6165e1c1eeee
safe:propose-offline $mySafe cancel --nonce 42 => [$rejection]
```

A message a dapp asks the Safe to sign:

```evml
load safe

set $mySafe 0x5afe3855358e112b5647b952709e6165e1c1eeee
safe:propose-offline $mySafe "I agree to the terms" => [$msg]
```
