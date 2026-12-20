# accounts module

Inspect deployed Kernel, Nexus and Safe7579 accounts and submit atomic calls through ERC-4337.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

```evml
load accounts
```

## Commands

| Command | Description |
|---------|-------------|
| [accounts:tx](src/commands/tx.md) | Sign and submit one atomic ERC-4337 operation from a deployed Kernel, Nexus or Safe7579 account. |

## Helpers

| Helper | Returns | Description |
|--------|---------|-------------|
| [@accounts:inspect](src/helpers/inspect.md) | `string` | Read ERC-7579 capabilities and verify a supported account and its signing authority as JSON. |

