---
title: "contracts:install"
---

Put well-known contracts on the current chain at their canonical addresses, the ones missing only: the CREATE2 deployer, Multicall3, CreateX, the smart-batch executor, the assertions contracts, the ERC-4337 EntryPoint, Permit2 and Safe. Nothing is installed into an account.

Smart blocks: cannot be nested. Each contract is created now, by a transaction of its own.

## Syntax

```evml
contracts:install [...sets]
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `[...sets]` | `known-contracts` | Build time | Sets to install: create2, multicall3, createx, smart-batches, assertions, entrypoint, permit2, safe |

<!-- HAND-WRITTEN -->

## Examples

```evml
load contracts

# What batch !(...) runs through, on a devnet that lacks it
contracts:install smart-batches

# Several sets at once; the ones already there are skipped
contracts:install multicall3 createx safe
```

## Sets

| Set | Contracts | How they are created |
|---|---|---|
| `create2` | Arachnid CREATE2 deployer `0x4e59b44847b379578588920cA78FbF26c0B4956C` | its presigned transaction |
| `multicall3` | Multicall3 `0xcA11bde05977b3631167028862bE2a173976CA11` | its presigned transaction |
| `createx` | CreateX `0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed` | its presigned transaction (3M, 25M or 45M gas) |
| `smart-batches` | ERC-8211 composable storage `0x00008211dea1Aca67ac55fc44AE3bF88CF41281d` and executor `0x0000821108B5C9F3fe17E40811bE5b66DaF8f0e7` | replayed through the deployer |
| `assertions` | EVMcrispr's assertions core, Operations, Collections and Expressions | replayed through the deployer |
| `entrypoint` | ERC-4337 EntryPoint v0.7 `0x0000000071727De22E5E9d8BAf0edAc6f37da032` and v0.8 `0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108` | replayed through the deployer |
| `permit2` | Permit2 `0x000000000022D473030F116dDEE9F6B43aC78BA3` | replayed through the deployer |
| `safe` | Safe v1.5.0: the singletons, proxy factory, fallback handler, MultiSend, MultiSendCallOnly, SafeToL2Setup, SignMessageLib, SafeMigration | replayed through the deployer, salt 0 |

Each contract lands at the address it has on mainnet and on every other
chain where it was created the same way. A *replay* sends the mainnet
creation's salt and init code to the Arachnid deployer again. A *presigned*
transaction is the one its authors signed without a chain id, valid on any
chain, from a signer that never sends anything else.

The `safe` set is not at Safe's canonical addresses: those come from the Safe
Singleton Factory, which only Safe's own key can put on a chain. It is the
same v1.5.0 bytecode through the Arachnid deployer, the deployment the `safe`
module uses on chains the factory never reached.

## How it runs

- A contract already at its address is skipped. Code there is the contract
  itself: a replay's address commits to its init code, and a presigned
  signer's first address can only be filled by its own transaction.
- A replay needs the Arachnid deployer. When it is missing, the `create2` set
  is installed first, and the console says so. Other code at its address is
  refused.
- A presigned transaction is sent only when its signer has never sent
  anything (otherwise the address can never be filled on this chain, and the
  command says so) and only at a gas limit the chain estimates is enough: a
  creation that runs out of gas spends the signer's only nonce. Your wallet
  first sends the signer what the transaction costs at its fixed price of
  100 gwei, less what it already holds; then the signed transaction is
  broadcast as it is. A node that refuses transactions signed without a
  chain id stops the run with its reason.
- Each creation is waited for and its code checked before the next one.
- It runs the same in `sim:fork`, where nothing is broadcast.

Nothing is installed into an account: an ERC-7579 account still installs the
smart-batch executor as a module itself.

## See Also

- [deploy](./deploy.md): deploy creation bytecode of your own
- [Smart Batches](/guides/smart-batches): what the `smart-batches` set is for
