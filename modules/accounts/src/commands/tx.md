---
title: "accounts:tx"
---

Submit an atomic ERC-4337 operation or review local Frames payments from a qualified session wallet.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: cannot be nested. Account transactions need independent review and cannot run inside a smart batch.

## Syntax

```evml
accounts:tx <account> <block>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `account` | `address` | Build time | The deployed account that executes the calls and pays gas |
| `block` | `block` | Build time | Calls or batches in execution order |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--via` | `string` | Build time | Explicit route, numeric 4337 or literal frames |
| `--validator` | `address` | Build time | Require this installed validator instead of the default authority |
| `--signers` | `array` | Build time | Exactly the threshold of selected signer addresses |
| `--quote` | `bytes` | Build time | Frozen terms from a previous review, requires --max-fee |
| `--max-fee` | `number` | Build time | Upper bound on total gas cost in wei |
| `--sign-only` | `bool` | Build time | Sign with the connected wallet without submitting |
| `--signatures` | `array` | Build time | Other selected owners’ signatures for the same quote |

<!-- HAND-WRITTEN -->

## Choose a route

Specify exactly one route. Use `--via 4337` with the ERC-4337 host or
`--via frames` with a configured local session. An unavailable route stops
the command before review. No automatic fallback occurs.

### Local Frames payments

Use a qualified fixture on chain 31337. Replace the first address with the
session wallet. This example uses the Kernel root or Nexus K1 owner.

```evml
load accounts
set $wallet 0x1111111111111111111111111111111111111111
print @accounts:inspect($wallet)
accounts:tx $wallet --via frames --max-fee 10000000 (
  send 0x2222222222222222222222222222222222222222 --value 7
  send 0x3333333333333333333333333333333333333333 --value 12
)
```

For a Safe, select two distinct current owners with `--signers [$alice $bob]`.
On the qualified Safe7579 and protected fixtures, you can select the installed
K1 signer with `--validator $validator` instead. The local operator holds
the disposable signers. Omit `--quote`, `--sign-only` and `--signatures`.

Send one to eight positive ETH payments, including ordinary same-wallet
batches. Each recipient must be nonzero and different from the wallet,
EntryPoint and reserved system contracts.
Calldata, deployments, smart batches, per-call gas or nonce overrides and
event captures are unsupported. Set a positive total fee cap in wei up to
10,000,000,000,000,000. Fund the sum of all payments plus that cap.

Review the session, wallet, authority, nonce, ordered payments, gas limits,
fee, digest and predicted outcome. Approval applies once at that revision.
An included rollback still charges the fee and consumes a nonce. Check the
aggregate client receipt by its original session context after a lost
response. This route updates only the persistent local allocation.

**Simulate** previews each payment group independently against the session
revision. The unsigned rehearsal reports the predicted outcome, fee cap and
digest. It ignores fork edits and leaves both the fork and session unchanged.
A predicted rollback stops the preview without a charge.

### ERC-4337 batch

Specify `--via 4337`. Replace the addresses below with your deployed
account and intended recipients on the selected chain. The account must hold
enough native currency or EntryPoint deposit to pay for gas, in addition to
any value it sends.

```evml
load accounts
set $account 0x1111111111111111111111111111111111111111
print @accounts:inspect($account)
accounts:tx $account --via 4337 (
  batch (
    send 0x2222222222222222222222222222222222222222 --value 17
    send 0x3333333333333333333333333333333333333333 --value 23
  )
)
```

All calls in the block revert together, including calls outside an inner
`batch`. Both `@me` and `@sender` resolve to the deployed account inside the
block. The connected wallet signs. An ordinary batch needs no executor.
A `batch !(...)` requires the existing ERC-7579 type-2 composable executor
and verified runtime dependencies. To reproduce a smart batch for multiple
signers or CLI runs, fix its `--salt` to the same fresh bytes32 for that
operation. Use a new salt for a different operation.

The route never installs modules or changes a Safe handler. Unsupported
contexts include changing chains inside the block, overriding per-call gas
or nonce, and nesting commands that need an immediate wallet action or
receipt. Keep these steps separate.

## Review and sign an ERC-4337 operation

Check every destination, value in wei and calldata, including the final
account calldata. For a smart batch, review the underlying steps and their
source lines as well as the executor call. A runtime target, value,
argument or condition depends on execution state and can change after a
preview. Verify the chain, account, implementation, adapter,
EntryPoint v0.7, authority, selected signers, nonce and gas terms. The payer
is the account. Its maximum gas cost in wei is the sum of verification,
execution and pre-verification gas multiplied by the per-gas cap.
`--max-fee` sets a local upper limit on that total.

Kernel 0.3.1 ECDSA root and Nexus 1.2.0 default K1 use EIP-191. On Safe7579,
select an installed K1 validator explicitly with `--validator $validator`
to use this path. If your wallet displays only a hash, compare it with
the reviewed UserOperation hash. An unavailable validator stops the run.

With no validator specified, Safe7579 uses EIP-712 SafeOp signatures from
its owners. The validity fields are both zero, so these signatures have no
expiry. For a two-of-three Safe, choose two owners explicitly.

1. Connect the first owner and add `--signers [$alice $bob] --sign-only true`
   to the command before the opening parenthesis. Review and sign.
   The command prints copyable options with the selected addresses, quote,
   fee bound and one signature. It submits nothing.
2. Share those options securely with the second owner. The signature is a
   real authorization. Protect script copies and logs. Anyone with a valid
   threshold can submit the signed operation.
3. The second owner uses the original calls, replaces the first owner's
   options with the printed `--signers`, `--quote`, `--max-fee` and
   `--signatures` options, and connects their own wallet. Check the fee
   ceiling independently. Review the same operation, sign and submit.
   For a larger threshold, collect the other selected signatures separately
   with the same quote and supply them together in the array.

The quote freezes gas and fee terms and checks the operation, profile and
selected addresses. It is unsigned. Changed calls, nonce or authority can
invalidate it. The SafeOp itself does not restrict which threshold of owners
can sign it.

## Configure the ERC-4337 host

Use a trusted chain RPC with EIP-1559 fee estimates and receipts. It can
also serve as the bundler if it supports the ERC-4337 methods. Otherwise
configure a separate bundler on the same chain. Keep endpoints and keys
outside EVML.

- **Terminal** — A real run pauses at this operation even in the current
  space. Check the displayed operation and choose **Approve** to continue
  to the wallet or cancel to stop without signing. Returning to the space
  leaves the review paused.
- **CLI** — Set `EVMCRISPR_DEFAULT_CHAIN_ID`, `EVMCRISPR_RPC_URL_<ID>`
  and optionally `EVMCRISPR_BUNDLER_URL_<ID>`. Run
  `evmcrispr --experimental run account.evml --wallet-rpc "$WALLET_RPC" --account "$OWNER"`
  with a wallet that supports account and chain queries and the requested
  signing method. Review the operation before typing `yes`.
- **Noninteractive CLI** — Use a standalone script with one operation.
  Earlier commands could execute again on a rerun. The first run stops for
  approval and prints the review to stderr. After checking it, add its
  `--quote` and `--max-fee` to the same EVML line if absent. Pass
  `--approve-user-op DIGEST` to the CLI using the displayed review digest.
  That digest covers the review, including the signer and submission mode.
  Each owner reviews independently.
- **SDK** — Configure `evml.with({ chainId, transports, bundlerTransports })`
  with viem transports keyed by chain ID. A worker host uses `rpcUrls`
  and `bundlerUrls` and registers the module on both threads.
  In the execution option `handlers.module(action, ctx)`, display the
  complete `action.description`, including steps and notes. Call
  `ctx.approveReviewed(action)` only after explicit user approval, with the
  same unchanged action object. This delegates the send. Generic
  `ctx.next(action)` cannot authorize a signature. Refuse signing if
  the host lacks explicit approval support.

## Check the ERC-4337 result

An in-process `sim:fork` with EthereumJS or revm previews execution from
the EntryPoint without signing, charging gas or testing account validation
or bundler acceptance. A sign-only request leaves fork balances unchanged.

A submitted operation and its outer bundle have different hashes. Use the
UserOperation hash to check status before retrying after an interruption
or ambiguous RPC failure. Success requires the matching EntryPoint event
for this operation and account. A transaction hash capture returns the
outer transaction hash. Event captures are unsupported because the bundle
can contain unrelated operations.

## See Also

- [@accounts:inspect](../helpers/inspect.md)
- [Smart account walkthrough and optional Safe7579 setup](/guides/smart-accounts/)
