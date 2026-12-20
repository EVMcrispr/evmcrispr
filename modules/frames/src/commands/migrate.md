---
title: "frames:migrate"
---

Rehearse signed reference account migration and recovery on disposable forks.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: cannot be nested. A migration rehearsal needs independent disposable forks.

## Syntax

```evml
frames:migrate <account>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `account` | `address` | Build time | Configured direct ERC-8286 reference account |

<!-- HAND-WRITTEN -->

## Run a rehearsal

Bind `$account` to an existing direct reference account on a disposable
local chain. The host must configure both reference validators for that
same account, with only secp256k1 installed initially and the pinned
composable executor as the sole executor. Use throwaway keys only. Signed
transactions could be replayed on another network with matching parameters.

Replace the placeholder account with the address configured in the fixture host.

```evml
load frames
set $account 0x1111111111111111111111111111111111111111
frames:migrate $account
```

This prints a JSON report and emits no actions. The command never signs,
sends, changes a default validator or retries with a different signer.
It cannot upgrade an ERC-7579 account or revoke an EIP-7702 delegation.

## Prepare the host

On the disposable chain, install the two probe runtimes exported in
`frameMigrationFixture` at their corresponding `seven` and `box` addresses.
Start the box at zero. Deploy the pinned executor and storage code. Use
this separate script to **interpret only** a proof action for the probe.
Bind `$old` to the secp256k1 validator address.

```evml
load frames
set $account 0x1111111111111111111111111111111111111111
set $old 0x203fbA5748Bc2c724de30D2F44D6E2A898c5815B
frames:tx --account $account --validator $old --gas 400000 --state-gas 650000 --max-fee 1000000000000000 --max-priority-fee-per-gas 1 (
  batch !(
    exec 0x000000000000000000000000000000000000c0de "seven() returns (uint256)" -> [$seven]
    exec 0x000000000000000000000000000000000000b0c5 "put(uint256)" $seven
  )
)
```

Use the action's original data as `batch`. Preparation checks the initial
box value and returns the header observed on the configured RPC.

```ts
const { steps, ...snapshot } = await prepareFrameMigration(host, batch)
```

Inspect the returned `steps` in order.
Sign each `review` externally using the indicated
`scheme` and collect the matching raw transactions in that order. Keep
the batch and snapshot fixed, including the batch salt. Register
the original snapshot alongside the transactions and a trusted
leanSPHINCS verifier and public identity.

```ts
const migration = { ...snapshot, batch, rawTransactions, openFork }
const Frames = withFrameAccounts({ ...host, migration })
```

`openFork(branch, blockNumber, signal)` must open a fresh disposable
in-process fork of the same snapshot for each branch. Return a function
that creates a new simulation context each time, sharing only that
branch's state. The runner checks chain, code, balance, nonce and configuration.
Every context must match the captured `blockNumber`, `blockHash`, `timestamp`
and `baseFee`. The EthereumJS and revm backends expose the upstream hash
at the original fork height. A missing hash stops the rehearsal.

The snapshot is a separate host input. The transaction signatures do
not authenticate the block header. The runner rechecks the header on
the configured RPC and trusts the local engine and RPC for state reads.
It cannot prove finality or rule out transient changes between reads.
The host can also run `await rehearseFrameMigration(host, {chainId,
account, signal})` directly with the same migration inputs.

## Read the result

- The control branch rolls back an installation and proves the old key still works.
- The recovery branch installs the new validator, proves it independently,
  removes the old validator, tests a failed restoration, then restores
  the old validator and uses it.
- A fresh final branch repeats installation and the new proof before
  removal. A valid old signature must fail account authorization at the
  current nonce. The new key must run the linked batch and store seven.

An authorized rollback still consumes a nonce and fee. Denied verification
consumes neither. Recovery depends on a surviving key. The executor retains
authority. The result leaves application compatibility and relay eligibility
unknown and makes no claim of protocol key disablement or complete PQ safety.
