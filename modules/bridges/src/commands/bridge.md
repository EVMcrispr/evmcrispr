---
title: "bridges:bridge"
---

Send tokens from the current chain to another chain, approving the bridge automatically when needed. The adapter defaults to CCTPv2 for native USDC, Across for other tokens, and the canonical bridge between an L2 and mainnet. Goes on once the transfer arrives or can be claimed, or at once with --async true.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Supports runtime fields inside smart blocks. Use explicit `@helper!` expressions or captured outputs; other fields are evaluated at build time.

## Syntax

```evml
bridges:bridge <amount> <token> <to> <destChain> [=> [$transfer]]
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `amount` | `number` | Runtime in smart blocks | Amount to bridge, in base units (wei) |
| `token` | `address` | Build time | Token to bridge (use @token(SYM); the native token resolves to the zero address) |
| `to` | `keyword` | Build time | Keyword `to` |
| `destChain` | `chain` | Build time | Destination chain name or id (e.g. optimism, base, 8453) |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--receiver` | `address` | Runtime in smart blocks | Recipient on the destination chain (defaults to the connected account) |
| `--using` | `bridge-adapter` | Build time | Adapter: CCTPv2, Across, NativeBridge, LayerZero or CCIP (default: the best adapter for the token and lane) |
| `--max-fee` | `number` | Build time | Abort when the bridge fee, in base units of <token>, exceeds this bound |
| `--remote-token` | `address` | Build time | Destination-chain address of <token> (NativeBridge ERC-20 transfers only) |
| `--allowance` | `command \| number` | Runtime in smart blocks | What to do with the token allowance: `increase` (default) adds what is spent to it, `exact` makes it just that, an amount makes it that amount, `unlimited` has no limit, `keep` leaves it as it is |
| `--async` | `bool` | Build time | Go on once it is sent, and not when it arrives or can be claimed. An atomic block and a withdrawal that takes days need it |

## Outputs

Name them after the line with `=> [$name]`.

| Name | Type | Description |
|------|------|-------------|
| `transfer` | `task` | The transfer, or its transaction hash where a text is asked for. With --async true, `wait for` waits until it arrives or can be claimed, and in a simulation it can `deliver`, or be `ready` when it has to be claimed |

## Examples

```evml
# Bridge 100 USDC from Ethereum to Base over CCTP
load bridges

switch mainnet
bridges:bridge 100e6 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 to base --using CCTPv2

# Bridge 1000 DAI to Optimism, paying out to someone else
load bridges

switch mainnet
bridges:bridge 1000e18 0x6B175474E89094C44Da98b954EedeAC495271d0F to optimism --receiver 0x59c2de8db2d1516bd9354ca31a58fea25eb37ba9

# Move 1 ETH to Optimism through the canonical bridge
load bridges

switch mainnet
bridges:bridge 1e18 0x0000000000000000000000000000000000000000 to optimism --using NativeBridge
```

<!-- HAND-WRITTEN -->

## Adapters

| Adapter | Carries | Destination leg |
|---------|---------|-----------------|
| `CCTPv2` | Native USDC (burn/mint, no liquidity risk) | Two-step: `bridges:claim` once Circle attests |
| `Across` | ERC-20s across L2s and mainnet, fast | Filled by a relayer, nothing to claim |
| `NativeBridge` | The canonical OP Stack / Arbitrum bridges | Deposits arrive by themselves (a token deposit to Arbitrum whose automatic redeem fails is redeemed with `bridges:claim`); withdrawals take days (about 7 on OP Mainnet and Arbitrum, 1 to 5 on Base) and need `bridges:claim` |
| `LayerZero` | Tokens with an OFT or OFT adapter (pass the OFT as `<token>`) | Delivered by an executor |
| `CCIP` | Tokens with a Chainlink CCIP pool | Executed by the DON |

`LayerZero` and `CCIP` are never chosen implicitly — whether a given token is an OFT or has a CCIP pool is only knowable at runtime — so request them with `--using`.

`--max-fee` limits the fee deducted from the bridged token. Native messaging charges are separate. Across uses known equivalent tokens with the same base units. Its quote must agree with the requested token, source pool and amount after fees. LayerZero uses the quoted delivery amount as the minimum and refuses a zero output.

## Tracking a transfer

The next line of the script runs once the transfer arrived, or once it can be claimed with `bridges:claim`. The command's status box says where it stands meanwhile. Cancelling the run stops the script, and the transfer goes on. If the transfer fails, the script stops there.

`--async true` goes on once the transfer is sent, while the box still follows it. Two places need it:

- An atomic block (`batch`, a Safe's block, a proposal, `connect`), which sends nothing until it is over.
- A canonical withdrawal to Ethereum, which takes days.

To act on a transfer from the script that sends it, name it with `=> [$transfer]`: [@bridges:status](../helpers/status.md) and [bridges:claim](./claim.md) take it. Where a text is asked for it is its transaction hash. To send several at once and go on when all are there:

```evml
load bridges

switch mainnet
bridges:bridge 100e6 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 to base --using Across --async true => [$a]
bridges:bridge 50e6 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 to optimism --using Across --async true => [$b]
wait for $a $b
```

To look at it later, the transfer id is the **source-chain transaction hash**:

```evml
load bridges
load std

set $transferId 0x1234567890123456789012345678901234567890123456789012345678901234
print @bridges:status($transferId)
```

## Simulating a cross-chain script

Inside `sim:fork`, `switch` moves between per-chain forks. The command makes the transfer go as it should before the next line, as it waits for it live: Across, LayerZero, CCIP and canonical deposits arrive. CCTP and canonical withdrawals to Ethereum become claimable, and the script claims them with `bridges:claim`. The simulation makes the attestation or stands in for the proof.

With `--async true` it stays on its way until the script makes something of it: changing chain, reading or letting time pass do not deliver it. `wait for $transfer` does, and so do `sim:trigger $transfer deliver` for one that arrives by itself and `sim:trigger $transfer ready` for one that has to be claimed.

The whole trip is verifiable with `sim:expect`:

```evml
load bridges
load sim

switch mainnet
sim:fork --using anvil (
  bridges:bridge 100e6 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 to base --using CCTPv2 => [$transfer]
  switch base
  sim:set-balance @me 1e18
  bridges:claim $transfer
  set $balance @get(0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913 "balanceOf(address)(uint256)" @me)
  sim:expect @bool($balance > 0)
)
```

What is still on its way or left to claim is said when the fork ends. That is no failure.

## See Also

- [bridges:claim](./claim.md)
- [@bridges:fee](../helpers/fee.md)
- [@bridges:status](../helpers/status.md)
