# token module

Token operations: mint, burn, and approvals.

```evml
load token
```

## Commands

| Command | Description |
|---------|-------------|
| [token:approve](src/commands/approve.md) | Approve `amount` for `spender`. Sets the ERC20 allowance that the spender can use from the connected account. |
| [token:burn](src/commands/burn.md) | Burn `amount`. Burns tokens of the connected account (ERC20Burnable burn function). |
| [token:burn-from](src/commands/burn-from.md) | Burn `amount` of `account`. Consumes the allowance of the sender (ERC20Burnable burnFrom function). |
| [token:disperse](src/commands/disperse.md) | Transfer a token to multiple recipients, encoding one transfer per recipient. |
| [token:mint](src/commands/mint.md) | Mint `amount` to `account`. Calls the mint(address,uint256) function commonly exposed by OpenZeppelin-based ERC20 tokens (usually role- or owner-gated). |
| [token:permit](src/commands/permit.md) | Approve a spender through an EIP-2612 permit signed by the connected wallet, encoded as a permit() call anyone can submit. |
| [token:set-approval-for-all](src/commands/set-approval-for-all.md) | Approve or Revoke `operator` for all of `token`. An approved operator can move all the ERC721 or ERC1155 tokens of the connected account. |
| [token:transfer](src/commands/transfer.md) | Transfer `amount` to `recipient`. Sends ERC20 tokens of the connected account. |
| [token:transfer-from](src/commands/transfer-from.md) | Transfer `amount` from `owner` to `recipient`. Sends ERC20 tokens of another account, consuming the allowance of the sender. |

## Helpers

| Helper | Returns | Description |
|--------|---------|-------------|
| [@token:allowance](src/helpers/allowance.md) | `number` | Allowance an owner has granted to a spender, in base units. |
| [@token:amount](src/helpers/amount.md) | `number` | Convert a human-readable token amount to its base unit (applying decimals). |
| [@token:decimals](src/helpers/decimals.md) | `number` | Number of decimals of a token. |
| [@token:format](src/helpers/format.md) | `string` | Format a base-unit token amount as a human-readable string with the token symbol. |
| [@token:holdings](src/helpers/holdings.md) ⚗️ | `array` | Addresses of the ERC-20 tokens an account holds with a nonzero balance, as indexed by the chain's explorer. Read live amounts with @balance before spending them. Needs a chain with a Blockscout instance: plain RPC cannot list what an address holds. |
| [@token:symbol](src/helpers/symbol.md) | `string` | Symbol a token reports, looked up by address. |
| [@token:totalSupply](src/helpers/totalSupply.md) | `number` | Total supply of a token, in base units. |

