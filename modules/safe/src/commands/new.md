---
title: "safe:new"
---

Deploy a Safe v1.5.0 at an address determined by the deployment contracts, owners, threshold and salt.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: build-time inputs only. Owners, threshold and salt determine the predicted Safe address.

## Syntax

```evml
safe:new [...owners]
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `[...owners]` | `address` | Build time | Owner addresses |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--threshold` | `number` | Build time | Signature threshold (defaults to 1) |
| `--salt` | `number` | Build time | Deployment salt nonce (defaults to 0) |

<!-- HAND-WRITTEN -->

Owners must be distinct. The zero address and Safe's sentinel address
(`0x0000000000000000000000000000000000000001`) are invalid owners.
Thresholds and deployment salts must be whole numbers even when calculated.
Before execution or simulation the command checks that the factory, both
singletons and SafeToL2Setup have code. It does not verify their bytecode.

## Examples

Deploy a 2-of-3 Safe:

```evml
load safe

safe:new 0x4F2083f5fBede34C2714aFfb3105539775f7FE64 0x44fA8E6f47987339850636F88629646662444217 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb --threshold 2
```

Choose a custom deployment nonce and predict a single-owner Safe:

```evml
load safe

set $owner 0x1111111111111111111111111111111111111111
set $salt 42
set $safe @safe:address($owner $salt)
safe:new $owner --salt $salt
```

The address is deterministic (CREATE2 over the deployment profile, owners,
threshold, and salt), and the same configuration gives the same address on
every chain with Safe's canonical deployment. Like Safe{Wallet}, the command
deploys the plain Safe singleton with a `SafeToL2Setup` delegatecall in
`setup()`, which switches the Safe to the L2 singleton on every chain but
Ethereum mainnet; the deployment inputs are therefore identical everywhere. Use `--salt` to deploy
several Safes with the same configuration. The salt defaults to 0 and is not
the Safe's transaction nonce. Repeating a deployed configuration and salt
reverts; this command always prepares a deployment.

Safe's canonical contracts come from the Safe Singleton Factory, which only
Safe's own key can put on a chain. Where they are missing (a devnet), the
same v1.5.0 bytecode can be deployed through the Arachnid CREATE2 deployer,
at the same addresses on every such chain:
[`contracts:install safe`](/reference/contracts/commands/install/) does it.
The module reads which of the two a chain holds, the canonical one first, so
a Safe created on a chain with only the CREATE2 one has a different address
than on a canonical chain. A command acting on an existing Safe uses the
deployment of the singleton that Safe points to.

## See Also

- [@safe:address](../helpers/address.md)
