---
title: "vault:request-deposit"
---

Request a deposit into an ERC-7540 asynchronous vault, approving the vault automatically when needed. The assets are taken immediately; claim the shares with vault:claim-deposit once the request is fulfilled.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Supports runtime fields inside smart blocks. Use explicit `@helper!` expressions or captured outputs; other fields are evaluated at build time.

## Syntax

```evml
vault:request-deposit <assets> <into> <vault>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `assets` | `number` | Runtime in smart blocks | Amount of the underlying asset to deposit, in base units (wei) |
| `into` | `keyword` | Build time | Keyword `into` |
| `vault` | `address` | Build time | ERC-7540 vault address |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--controller` | `address` | Runtime in smart blocks | Controller of the request, entitled to claim it (defaults to the connected account) |
| `--allowance` | `command \| number` | Runtime in smart blocks | What to do with the token allowance: `increase` (default) adds what is spent to it, `exact` makes it just that, an amount makes it that amount, `unlimited` has no limit, `keep` leaves it as it is |

## Examples

```evml
# Request a deposit of 1000 USDC into the Centrifuge JTRSY vault on Ethereum (auto-approves)
load vault

switch mainnet
vault:request-deposit 1000e6 into 0xFE6920eB6C421f1179cA8c8d4170530CDBdfd77A
```

```evml
# Request a deposit for another controller, who will claim the shares
load vault

switch mainnet
vault:request-deposit 1000e6 into 0xFE6920eB6C421f1179cA8c8d4170530CDBdfd77A --controller 0x4F2083f5fBede34C2714aFfb3105539775f7FE64
```

<!-- HAND-WRITTEN -->

## The asynchronous flow

ERC-7540 vaults (Centrifuge and other RWA vaults) settle deposits in two steps: the request escrows your assets immediately, an off-chain actor fulfills it later, and only then can the shares be claimed. `preview*` functions revert on asynchronous vaults, so there is no way to quote the share amount upfront.

Wait for fulfillment and claim in one long-running script:

```evml
load vault

switch mainnet
vault:request-deposit 1000e6 into 0xFE6920eB6C421f1179cA8c8d4170530CDBdfd77A
loop until @bool(@vault:claimableDeposit(0xFE6920eB6C421f1179cA8c8d4170530CDBdfd77A) > 0) (
  wait 60s
)
vault:claim-deposit max from 0xFE6920eB6C421f1179cA8c8d4170530CDBdfd77A
```

The `--controller` becomes the account entitled to track and claim the request. Most vaults key requests purely by controller (request id `0`); synchronous ERC-4626 vaults reject this command — use `vault:deposit` there instead.

## See Also

- [vault:claim-deposit](./claim-deposit.md)
- [vault:request-redeem](./request-redeem.md)
- [vault:set-operator](./set-operator.md)
- [@vault:pendingDeposit](../helpers/pendingDeposit.md)
- [@vault:claimableDeposit](../helpers/claimableDeposit.md)
