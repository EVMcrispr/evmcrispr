---
title: "frames:tx"
---

Send one EIP-8141 frame transaction with atomic `batch` groups on a frame devnet or through a host-configured ERC-8286 account.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: cannot be nested. A frame transaction is its own transaction; it cannot run inside a smart batch.

## Syntax

```evml
frames:tx <block>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `block` | `block` | Build time | The transaction's frames in order: `exec`, `batch`, `default` and `verify` |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--account` | `address` | Build time | Frame account that sends the transaction and verifies its authorization |
| `--validator` | `address` | Build time | Installed validator for a host-configured ERC-8286 account |
| `--max-fee` | `number` | Build time | Total ERC-8286 gas fee cap in wei |
| `--paymaster` | `address` | Build time | Account that pays for the transaction |
| `--paymaster-data` | `bytes` | Build time | Data of the paymaster's pay frame |
| `--gas` | `number` | Build time | Execution gas of every call frame written without its own --gas |
| `--state-gas` | `number` | Build time | State gas limit of every body frame (200000 by default) |
| `--max-fee-per-gas` | `number` | Build time | Max fee per gas (EIP-1559); by default the node's, and nothing in a fork |
| `--max-priority-fee-per-gas` | `number` | Build time | Maximum priority fee in wei per gas, required for ERC-8286 |
| `--mempool` | `string` | Build time | `alt` or `canonical`; by default `alt` where the network has an alt mempool, else `canonical` |

<!-- HAND-WRITTEN -->

## ERC-8286 accounts

A custom host can register trusted direct account and validator deployments
with `withFrameAccounts`. No proof network is configured by default. For
a configured account, both `@me` and `@sender` refer to that account in
the block. It pays the total gas charge up to `--max-fee` wei plus any
call values. The priority cap is in wei per gas. The host must review and
rehearse the transaction before requesting a secp256k1 or leanSPHINCS proof.

```evml
load frames
frames:tx --account 0x1111111111111111111111111111111111111111 --gas 90000 --max-fee 1000000000000000 --max-priority-fee-per-gas 1 (
  exec 0x3333333333333333333333333333333333333333 "add(uint256)" 1
)
```

Use `--validator` to select an installed, pinned validator. Otherwise
the host's default applies or the account must enumerate exactly one.
The module generates PROOF and VERIFY and preserves each `batch` across
protocol and contract dispatch. The explicit gas limit applies to VERIFY
and to calls without their own limit. Sponsorship, manual verification,
`post-verify`, `--max-fee-per-gas` and `--mempool` are unsupported.

The draft public mempool budget of 100,000 execution gas includes 3,100
for secp256k1 PROOF, leaving at most 96,900 for VERIFY. A
[leanSPHINCS PROOF](/guides/frame-transactions/#try-leansphincs-locally)
uses 21,300, leaving at most 78,700 for VERIFY. The reference account scans
the frames during verification, so larger batches can exceed the budget.
Rehearse the exact calls. Public admission is never guaranteed. See the
[host guide](/guides/frame-transactions/#erc-8286-accounts-in-a-custom-host)
for reference deployment and the tested client revisions.

### Reference validator changes

Give [install-validator](install-validator.md) or
[uninstall-validator](uninstall-validator.md) its own transaction as the
only command in the block. The validator command's `--gas` sets body
execution gas separately from VERIFY. Set `--state-gas` on `frames:tx`.
The installation example uses 650,000 state gas and 200,000 body execution
gas with 78,000 for VERIFY.

The host checks type 11 module self-calls at review, before signing and
before submission. This includes direct raw equivalents. Nested account
changes and mixed changes are refused. These checks cover the reference
tooling. Other installed executors can issue calls as the account and
must be audited separately. Authorization alone cannot establish
execution success, relay eligibility or protocol key status.

### Simulating an ERC-8286 account

Use `sim:fork --using ethereumjs` or `sim:fork --using revm` with a
self-paying reference account and its installed reference validator.
By default the fork impersonates validation and estimates the fee using
the full PROOF and VERIFY limits. Authorization and relay eligibility
remain unknown.

For a signed run, the host supplies `simulation: { rawTransaction }` to
`withFrameAccounts`. The bytes must match the reviewed calls, fork chain
and nonce. A leanSPHINCS proof also requires the host's trusted local
`verifyLeanSphincs` callback. The fork checks the proof and runs the
account's `verify(bytes)`, including `HASCLAIM` and `APPROVE`. It never
requests a signature or broadcasts a transaction. Relay eligibility stays
unknown even when authorization succeeds.

A failed atomic group discards its writes and logs. The sender still pays
for execution and uses one nonce. The simulator covers the reference
routes and their frame opcodes. Blob transactions and cross-frame state
gas refills are outside its scope.

## Built-in devnets

A frame is one call. The block lists the transaction's frames in order, and `frames:tx` returns one action for the whole transaction; nothing inside the block is sent on its own.

| Written | Frame(s) |
|---|---|
| `exec …` | one SENDER frame: called by the transaction's sender. If it fails the later frames still run. |
| `batch ( … )` | its frames carry the atomic flag except the last: all or nothing |
| `default ( exec … )` | every `exec` inside is a DEFAULT frame: called by the entry point, not by you |
| `verify <target> [<sig> <args…>] --approve execution\|payment\|both` | one VERIFY frame |
| no `verify` and no `--paymaster` | a self-verify on the sender, added first |
| `--paymaster <addr> [--paymaster-data <bytes>]` | an execution-only verify on the sender, then a pay frame on `<addr>` |
| `post-verify ( assert … / exec … )` | one POST_TX frame per line, last: checks after everything (Hegota devnet only; see `post-verify`) |

Frames come out in the order written; the only ones `frames:tx` adds are the shortcuts' at the start. The validation prefix must be one of the shapes the mempool recognizes (`[self_verify]` or `[only_verify, pay]`, each with an optional pre-verify), and the block is checked before anything is signed. Every call needs its `--gas` (nothing sizes frames yet); `--state-gas` sets the state gas limit of every body frame, 200,000 by default (unused state gas is refunded).

Without `--account`, the sender is the connected wallet's address, and the wallet is asked to sign the whole transaction as a type `0x06` transaction with the standard `eth_signTransaction`. A wallet that does not sign frame transactions (MetaMask today) refuses with its own error. The transaction is sent on the chain's frame network: the public `altMempoolDevnet` (chain 1337) or `hegotaDevnet` (chain 3151908), or the local `framesQuick`, `framesMining` and `framesAltMempool` devnets. `--mempool` defaults to `alt` where the network has the alt-mempool sidecar (the alt-mempool devnet itself and `framesAltMempool`); elsewhere, and on a local node that shares the public devnet's id, to `canonical`. Each network is encoded with its own client's profile.

`--max-fee-per-gas` and `--max-priority-fee-per-gas` are carried as written instead of the node's fees (one that is not given is still read from the node, and only those read are capped at 10 gwei). In `sim:fork` the payer pays the frames' gas used at that price; without them the simulated transaction runs free.

`--account <account>` sends the transaction from a frame account (see `new-account`) that the connected wallet signs for. Inside the block `@sender` is the account and `@me` stays the wallet. The generated verify frame calls the account's `verify(scope)` (scope 3 when the account pays, 2 with a paymaster; 40,000 gas), and the generated pay frame calls the sponsor's `verify()` (50,000 gas) unless `--paymaster-data` is given. A `verify` written in the block is kept as written.

```evml
load frames [tx]

tx (
  exec 0x0000000000000000000000000000000000000001 "approve(address,uint256)" 0x0000000000000000000000000000000000000002 100
)
```
