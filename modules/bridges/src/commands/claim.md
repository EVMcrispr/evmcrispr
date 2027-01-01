---
title: "bridges:claim"
---

Finalize a two-step bridge on the destination chain: mint a CCTP transfer once Circle has attested it, or prove and finalize a canonical L2 withdrawal. Run it after switching to the destination chain.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: build-time inputs only. Source receipts and external attestations/proofs must exist before the destination call is compiled.

## Syntax

```evml
bridges:claim <transferId> [index]
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `transferId` | `string \| task` | Build time | The transfer, as bridges:bridge gave it with => [$transfer], or the transaction hash of the bridge on the source chain |
| `[index]` | `number` | Build time | Which transfer of the transaction, counted from 0, when it holds several with the same adapter |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--using` | `bridge-adapter` | Build time | Adapter that initiated the transfer (default: detected from the source transaction) |
| `--from-chain` | `chain` | Build time | Source chain of the transfer (default: probed across supported chains) |

<!-- HAND-WRITTEN -->

## Examples

Bridges are asynchronous, so a claim happens in a later script than the bridge. The transfer id is the **source-chain transaction hash** of the bridge:

```evml
load bridges

switch base
bridges:claim 0x1111111111111111111111111111111111111111111111111111111111111111 --from-chain mainnet
```

Send, wait for the attestation and claim, in one long-running script:

```evml
load bridges

switch mainnet
bridges:bridge 100e6 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 to base --using CCTPv2 => [$transfer]
switch base
bridges:claim $transfer
```

Claim one of an earlier script once it is attested:

```evml
load bridges
load std

set $transferId 0x1111111111111111111111111111111111111111111111111111111111111111
loop until @bool(@bridges:status($transferId) == "claimable") (
  wait 30s
)
switch base
bridges:claim $transferId
```

## What a claim does

| Adapter | Claim |
|---------|-------|
| `CCTPv2` | Matches Circle’s attestation to the source burn and calls `receiveMessage` on the destination MessageTransmitter. If it has expired, a direct live claim asks Circle to sign it again. Retry the claim once the new signature is available. Preparing transactions, simulating and building batches never request renewal |
| `NativeBridge` (OP Stack) | Proves the withdrawal, then finalizes it once the portal accepts the proof (run `claim` twice). How long that takes is the chain's own rule, read from its contracts on Ethereum: about 7 days on OP Mainnet, 1 to 5 days on Base. Any proof counts, so a withdrawal someone else proved is finalized from the first `claim` |
| `NativeBridge` (Arbitrum) | Once the rollup has confirmed an assertion that holds the withdrawal (about 6.4 days), builds the outbox proof and executes it on the L1 Outbox |
| `NativeBridge` (Ethereum → Arbitrum) | A token deposit is a retryable ticket that Arbitrum redeems by itself. When that automatic redeem fails, the ticket stays open for 7 days and `@bridges:status` reports `claimable`: run `claim` on Arbitrum to redeem it (`ArbRetryableTx.redeem`) |
| `Across` / `LayerZero` / `CCIP` | Nothing to claim — relayers, executors and the DON deliver these. A LayerZero or CCIP message that arrived but did not execute (`@bridges:status` reports `failed`) is retried from LayerZero Scan or the CCIP Explorer, which the error links to |

When one transaction deposits several times from Ethereum to Arbitrum,
the claim redeems each open ticket. Each ticket takes a separate call.

A withdrawal that can be proven or finalized within the hour is waited for: `claim` shows the time left and goes on when it is over. Claiming earlier than that, or inside a batch, fails with the reason, and with a date when the chain gives one (attestation pending; no dispute game covering the withdrawal yet; proven, and finalizable from a given time). Claim again then, or poll `@bridges:status` until it reports `claimable`.

## In a simulation

For a transfer made inside `sim:fork`, the simulation supplies Circle's attestation or the proof of a withdrawal. `bridges:bridge` goes on once it can be claimed. One sent with `--async true` is `pending` until the script says `wait for $transfer` (or `sim:trigger $transfer ready`), or claims it, as a live claim waits for it too. As with a real receipt, specify `--using` if one transaction used several bridges. If it holds several transfers of the same bridge, claim each by its `$transfer` or by its index, counted from 0: `bridges:claim $tx 1`.

```evml
load bridges
load sim

switch mainnet
sim:fork --using anvil (
  bridges:bridge 100e6 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 to base --using CCTPv2 => [$transfer]
  switch base
  sim:set-balance @me 1e18
  bridges:claim $transfer
)
```

The claim is a transaction of yours on the destination chain, so you need gas there, as you will for the real one. An OP Stack withdrawal takes one `claim` in a simulation, which finalizes it: it has no proof to make first. One from Arbitrum is executed on the real Outbox contract, as it will be.

For an OP Stack withdrawal in a batch, the fork funds a temporary escrow
for the message. The batch calls the escrow, which pays out through a
stand-in for the portal. If a later call reverts the batch, the recipient
keeps their original balance and the withdrawal stays `claimable`. You
can retry the claim directly or in another batch.

A transfer that was really sent can be claimed inside `sim:fork` too, to see what its claim does before you sign it. That one uses its real attestation or proof, and takes only the step that is due now: a claim before its time, or with an expired attestation, fails with the reason.

## See Also

- [bridges:bridge](./bridge.md)
- [@bridges:status](../helpers/status.md)
