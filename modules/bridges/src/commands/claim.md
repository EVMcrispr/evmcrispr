---
title: "bridges:claim"
---

Finalize a two-step bridge on the destination chain: mint a CCTP transfer once Circle has attested it, or prove and finalize a canonical L2 withdrawal. Run it after switching to the destination chain.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: build-time inputs only. Source receipts and external attestations/proofs must exist before the destination call is compiled.

## Syntax

```evml
bridges:claim <transferId>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `transferId` | `string` | Build time | Transaction hash of the bridge on the source chain |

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

Wait for the attestation, then claim, in one long-running script:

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
| `CCTPv2` | Fetches Circle's attestation and calls `receiveMessage` on the destination MessageTransmitter. When the attestation expired before anyone claimed it, asks Circle to sign it again (claim again once it has) |
| `NativeBridge` (OP Stack) | Proves the withdrawal, then finalizes it once the portal accepts the proof (run `claim` twice). How long that takes is the chain's own rule, read from its contracts on Ethereum: about 7 days on OP Mainnet, 1 to 5 days on Base. Any proof counts, so a withdrawal someone else proved is finalized from the first `claim` |
| `NativeBridge` (Arbitrum) | Once the rollup has confirmed an assertion that holds the withdrawal (about 6.4 days), builds the outbox proof and executes it on the L1 Outbox |
| `NativeBridge` (Ethereum → Arbitrum) | A token deposit is a retryable ticket that Arbitrum redeems by itself. When that automatic redeem fails, the ticket stays open for 7 days and `@bridges:status` reports `claimable`: run `claim` on Arbitrum to redeem it (`ArbRetryableTx.redeem`) |
| `Across` / `LayerZero` / `CCIP` | Nothing to claim — relayers, executors and the DON deliver these. A LayerZero or CCIP message that arrived but did not execute (`@bridges:status` reports `failed`) is retried from LayerZero Scan or the CCIP Explorer, which the error links to |

A withdrawal that can be proven or finalized within the hour is waited for: `claim` shows the time left and goes on when it is over. Claiming earlier than that, or inside a batch, fails with the reason, and with a date when the chain gives one (attestation pending; no dispute game covering the withdrawal yet; proven, and finalizable from a given time). Claim again then, or poll `@bridges:status` until it reports `claimable`.

Inside a `sim:fork`, claims are unnecessary: the simulation auto-relays the destination leg when you switch chains.

## See Also

- [bridges:bridge](./bridge.md)
- [@bridges:status](../helpers/status.md)
