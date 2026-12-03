# cow module

CoW Protocol orders: sell or buy at a limit through CoW's solvers, signed by a wallet or pre-signed by a Safe or DAO, and TWAP orders run from reusable Safe accounts, followed in status boxes until they settle.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

```evml
load cow
```

## Commands

| Command | Description |
|---------|-------------|
| [cow:buy](src/commands/buy.md) | Place a CoW order that buys an exact amount of a token for at most --max of another (or --slippage over CoW's quote, default 0.5%). Solvers fill it later, not in this transaction. An account signs it; a Safe, DAO or other contract pre-signs it on-chain. Approves CoW's vault relayer automatically. |
| [cow:sell](src/commands/sell.md) | Place a CoW order that sells an exact amount of one token for at least --min of another (or --slippage under CoW's quote, default 0.5%). Solvers fill it later, not in this transaction. An account signs it; a Safe, DAO or other contract pre-signs it on-chain. Approves CoW's vault relayer automatically. |
| [cow:twap](src/commands/twap.md) | Sell tokens in equal timed parts through CoW. A Safe @sender owns the order itself; any other @sender gets a reusable Safe it controls. Requires --parts, --every and exactly one of --min or --price-protection. Live preflight is required unless --offline is explicit. |
| [cow:twap-cancel](src/commands/twap-cancel.md) | Cancel a CoW TWAP and revoke its sell-token allowance. Cancellation takes effect when mined; use twap-recover afterwards to return unused tokens. An order a Safe owns itself is only removed: its tokens never left the Safe, and the allowance its other CoW orders share stays. |
| [cow:twap-recover](src/commands/twap-recover.md) | Return residual TWAP sell tokens after cancellation, expiry, or proven complete settlement, removing authorization and clearing the allowance. Reads the current balance; run after prior actions are mined. |

## Helpers

| Helper | Returns | Description |
|--------|---------|-------------|
| [@cow:quote](src/helpers/quote.md) | `number` | What CoW's orderbook quotes for selling an exact amount, in base units of tokenOut, after its fee: the basis of a cow:sell --min. |
| [@cow:twapParts](src/helpers/twapParts.md) | `string` | JSON page of TWAP parts with exact UIDs, trading windows, submission observations and verified settlement receipts. Offset defaults to 0; limit defaults to 100 (maximum 128). |
| [@cow:twapStatus](src/helpers/twapStatus.md) | `string` | JSON TWAP status: independent registration, schedule, verified settlement totals, evidence coverage/finality, indexer discovery and current-part submission. Incomplete history reports unknown; expiry never proves fills. |

