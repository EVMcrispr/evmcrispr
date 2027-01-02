---
title: "@receipts:block.blobBaseFee"
---

Blob base fee in wei for the current or a specified block. Blocks predating EIP-4844 have no blob fee.

**On-chain (`@receipts:block.blobBaseFee!`)**: Reads the block being written, and takes no arguments.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

**Returns**: `number`

## Syntax

```evml
@receipts:block.blobBaseFee(block? chain?)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `[block]` | `number \| string` | Block number or tag (default: latest) |
| `[chain]` | `chain` | Chain to look on (default: current chain) |

## Examples

```evml
# Read the blob base fee a sealed block charged
set $blobfee @receipts:block.blobBaseFee(19529728 mainnet)
```

<!-- HAND-WRITTEN -->

## Off-chain addressing

The off-chain face has two paths:

- **No block argument**: the live value straight from the node, via the `eth_blobBaseFee` RPC.
- **A block number or tag** on Ethereum mainnet, Holesky, Sepolia or Hoodi uses the block's excess blob gas and the fee schedule in force at its timestamp. The denominator in EIP-4844's `fake_exponential` changes across upgrades.
- **A block number or tag on other chains** requires the node to return the price for that exact block in `eth_feeHistory`. Even a block with zero excess blob gas can have a different minimum. If the node omits the price, the helper stops. For the current price inside a simulation use the form without arguments.

## On-chain face (@block.blobBaseFee!)

With `!` and no arguments the read happens on-chain at assertion time: the blob base fee of the block being written (the BLOBBASEFEE opcode).

## See Also
