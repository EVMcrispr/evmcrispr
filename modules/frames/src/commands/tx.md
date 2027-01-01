---
title: "frames:tx"
---

Send one EIP-8141 frame transaction with atomic `batch` groups through a host-configured ERC-8286 account.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: cannot be nested. A frame transaction is its own transaction; it cannot run inside a smart batch.

## Syntax

```evml
frames:tx <block>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `block` | `block` | Build time | Calls and groups in order, including `exec`, `send`, `batch` and `default` |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--account` | `address` | Build time | Required ERC-8286 account configured by the host for the current chain |
| `--validator` | `address` | Build time | Installed validator for a host-configured ERC-8286 account |
| `--max-fee` | `number` | Build time | Required total gas fee cap in wei |
| `--gas` | `number` | Build time | Required execution gas for VERIFY and calls without their own --gas |
| `--state-gas` | `number` | Build time | State gas limit of every body frame (200000 by default) |
| `--max-priority-fee-per-gas` | `number` | Build time | Maximum priority fee in wei per gas, required for ERC-8286 |

<!-- HAND-WRITTEN -->

## ERC-8286 accounts

A custom host can register trusted direct account and validator deployments
with `withFrameAccounts`. No proof network is configured by default. Supply
`--account`, `--gas`, `--max-fee` and `--max-priority-fee-per-gas`. For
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
and to calls without their own limit. This command only supports self-payment.

If you used a wallet or owner signature, start with a configured direct
account and [inspect its validators](/reference/frames/helpers/inspect/). Prepare a
fresh proof request and review its calls and fees. The previous signatures
cannot authorize this transaction.

The [signed simulation](/guides/frame-transactions/#simulate-a-self-paid-reference-account)
uses 21,300 execution gas for the leanSPHINCS PROOF and a limit of 78,700
for VERIFY. The reference account scans the frames, so the cost depends
on the calls. Rehearse the exact transaction. Admission depends on the
client and its configuration.

The [separate payer example](/guides/frame-transactions/#try-a-threshold-sender-with-a-separate-payer)
uses a local threshold review host. It checks signed transfers on two
execution clients and tests the pool filter independently.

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
