---
title: "vault:deposit"
---

Deposit an exact amount of the underlying asset into an ERC-4626 vault, approving the vault automatically when needed. Works with any 4626-compliant vault such as sDAI, Morpho or Yearn v3. For ERC-7540 asynchronous vaults use vault:request-deposit instead.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Supports runtime fields inside smart blocks. Use explicit `@helper!` expressions or captured outputs; other fields are evaluated at build time.

## Syntax

```evml
vault:deposit <assets> <into> <vault>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `assets` | `number` | Runtime in smart blocks | Amount of the underlying asset to deposit, in base units (wei) |
| `into` | `keyword` | Build time | Keyword `into` |
| `vault` | `address` | Build time | ERC-4626 vault address |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--to` | `address` | Runtime in smart blocks | Receiver of the minted shares (defaults to the connected account) |
| `--allowance` | `command \| number` | Runtime in smart blocks | What to do with the token allowance: `increase` (default) adds what is spent to it, `exact` makes it just that, an amount makes it that amount, `unlimited` has no limit, `keep` leaves it as it is |

## Examples

```evml
# Deposit 100 WXDAI into the sDAI vault on Gnosis (auto-approves)
vault:deposit 100e18 into 0xaf204776c7245bF4147c2612BF6e5972Ee483701

# Deposit 1000 USDC into the Steakhouse USDC Morpho vault on Ethereum
load vault

switch mainnet
vault:deposit 1000e6 into 0xBEEF01735c132Ada46AA9aA4c54623cAA92A64CB
```

```evml
# Import the command to drop the vault: prefix
load vault [deposit]

deposit 100e18 into 0xaf204776c7245bF4147c2612BF6e5972Ee483701
```

<!-- HAND-WRITTEN -->

## See Also
