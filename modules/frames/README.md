# frames module

Experimental ERC-8286 frame transactions for host-configured accounts, with proof review and local simulation.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

```evml
load frames
```

## Commands

| Command | Description |
|---------|-------------|
| [frames:default](src/commands/default.md) | Run the block’s calls from the entry point as DEFAULT frames inside `frames:tx`. |
| [frames:install-validator](src/commands/install-validator.md) | Install a pinned reference validator in a standalone ERC-8286 account transaction. |
| [frames:migrate](src/commands/migrate.md) | Rehearse signed reference account migration and recovery on disposable forks. |
| [frames:new-account](src/commands/new-account.md) | Create or reuse a host-configured ERC-8286 reference account and bind its address to <variable>. |
| [frames:rotate-key](src/commands/rotate-key.md) | Rehearse signed reference validator rotation and recovery on disposable forks. |
| [frames:tx](src/commands/tx.md) | Send one EIP-8141 frame transaction with atomic `batch` groups through a host-configured ERC-8286 account. |
| [frames:uninstall-validator](src/commands/uninstall-validator.md) | Remove a pinned reference validator in a standalone ERC-8286 account transaction authorized by another validator. |

## Helpers

| Helper | Returns | Description |
|--------|---------|-------------|
| [@frames:inspect](src/helpers/inspect.md) | `string` | Read ERC-8286 frame modes, route, installed validators and reference signers as JSON. |
| [@frames:reference-account](src/helpers/reference-account.md) | `address` | Predict a direct ERC-8286 account for the reference secp256k1 or leanSPHINCS validator without reading the chain. |

