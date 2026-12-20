# frames module

EIP-8141 frame transactions: one transaction of many frames, verified and paid by contracts, sent through the ERC-8421 alternative mempool. Experimental: the alt-mempool devnet and local frame devnets, from a frame account or a wallet that signs frame transactions.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

```evml
load frames
```

## Chains

Networks this module ships. They are available to `switch` as soon as the module is registered, with the RPC below unless the host overrides it.

| Chain | Key | Id | RPC | Explorer |
|-------|-----|----|-----|----------|
| Alt-mempool devnet (testnet) | `altMempoolDevnet` | `1337` | <https://altmempool.forshtat.com/rpc> | <https://explorer.altmempool.wtf> |
| Hegota devnet (testnet) | `hegotaDevnet` | `3151908` | <https://rpc1.hegota.ethrex.xyz> | <https://dora.hegota.ethrex.xyz> |
| Frames quick devnet (testnet) | `framesQuick` | `81411` | <http://127.0.0.1:8570> | — |
| Frames mining devnet (testnet) | `framesMining` | `81412` | <http://127.0.0.1:32003> | — |
| Frames alt-mempool devnet (testnet) | `framesAltMempool` | `81413` | <http://127.0.0.1:14337/rpc> | — |

## Commands

| Command | Description |
|---------|-------------|
| [frames:default](src/commands/default.md) | Make every call of the block a DEFAULT frame of a frame transaction: called by the entry point, not by the sender. Only works inside `frames:tx`. |
| [frames:install-validator](src/commands/install-validator.md) | Install a pinned reference validator in a standalone ERC-8286 account transaction. |
| [frames:migrate](src/commands/migrate.md) | Rehearse signed reference account migration and recovery on disposable forks. |
| [frames:new-account](src/commands/new-account.md) | Create or reuse an owner frame account or a host-configured ERC-8286 reference account and bind its address to <variable>. |
| [frames:new-sponsor](src/commands/new-sponsor.md) | Deploy a frame sponsor that pays for the transactions of an account and bind its address to <variable>. |
| [frames:post-verify](src/commands/post-verify.md) | Check, after every other frame of a frame transaction, what it did: each assert or exec of the block is a POST_TX frame, and if one fails the transaction's body is reverted. The last statement of `frames:tx`; only on networks that run POST_TX frames (the Hegota devnet). |
| [frames:rotate-key](src/commands/rotate-key.md) | Rehearse signed reference validator rotation and recovery on disposable forks. |
| [frames:tx](src/commands/tx.md) | Send one EIP-8141 frame transaction with atomic `batch` groups on a frame devnet or through a host-configured ERC-8286 account. |
| [frames:uninstall-validator](src/commands/uninstall-validator.md) | Remove a pinned reference validator in a standalone ERC-8286 account transaction authorized by another validator. |
| [frames:verify](src/commands/verify.md) | Write one VERIFY frame of a frame transaction: a static call to the target that approves the transaction. Only works inside `frames:tx`. |

## Helpers

| Helper | Returns | Description |
|--------|---------|-------------|
| [@frames:account](src/helpers/account.md) | `address` | The address of an owner's frame account (salt default 0), whether or not it exists yet. Sends nothing. |
| [@frames:inspect](src/helpers/inspect.md) | `string` | Read ERC-8286 frame modes, route, installed validators and reference signers as JSON. |
| [@frames:reference-account](src/helpers/reference-account.md) | `address` | Predict a direct ERC-8286 account for the reference secp256k1 or leanSPHINCS validator without reading the chain. |

