# Experimental CoW TWAP integration: review handoff

This is an independent-review handoff, not an audit or a claim of production
safety. Upstream contract audits do not cover this integration.

## Trust boundaries and invariants

- `commands/twap.ts` places an order only from a Safe `@sender` (one that has
  code and answers `getOwners`/`getThreshold`), which owns the order and holds
  what it sells; anything else is refused. It requires one limit mode. Live
  checks finish before any action is returned. Offline mode is explicit, is
  mandatory in simulation, and cannot bypass creation support.
- `twap/preflight.ts` treats HTTP as untrusted data. One-part ERC-1271 quote
  properties, validity, amounts, and fees are checked; prices use rational
  arithmetic. Quotes are observations, not liquidity reservations.
- `twap/safe.ts` configures the Safe: CoW's ExtensibleFallbackHandler with
  ComposableCoW as the verifier of CoW's domain (a different verifier is
  refused, never replaced), and a relayer allowance increased by what the order
  sells (`--allowance` changes that). Replacing the fallback handler goes through the Safe
  module's review gate. Nothing is deployed and no tokens move.
- Portable references are untrusted: `twap/reference.ts` resolves an order hash
  only to a registration verified on-chain (receipt, event, hash), with the
  registering Safe as owner. `cow:twap-cancel` runs only from that Safe.
- `twap/evidence.ts` accepts API candidates only after receipt/header checks and
  exact deployed-contract `Trade` matching. UID does not contain parent salt, so
  verified registration and removal positions bound attribution. Elapsed time,
  account balance, indexer labels, and mutable fill counters cannot prove fills.
- `twap/status.ts` anchors reads and discards evidence when the anchor changes.
  Receipts are cached only during a request. Complete requires every distinct
  part. RPC history completeness and canonical/finalized headers remain trusted.

## Review focus

Review the Safe configuration calls and the fallback-handler review gate, the
allowance a Safe's concurrent CoW orders share, conditional-order hash versus
child UID identity, reorg and budget failure paths, and cancellation ordering.
Exotic fee-on-transfer/rebasing tokens are outside the supported model.

Encoding checks cannot reserve state across independently prepared governance
proposals, which need fresh simulation before execution. Finality depends on
RPC support.

## Reproduction and support evidence

Run the cow and Safe regression suites in separate Bun processes. TWAP settlement
tests impersonate an authorized solver only on a local Gnosis fork and execute
the canonical settlement contract: minimum rejection, replay rejection, all-part
settlement, cancellation invalidation, and fill-counter cleanup. Separate lifecycle
smokes register and cancel a Safe's order on local forks of all five networks.
HTTP behavior is mocked in CI. These tests do not establish future solver execution.

`src/twap/support-evidence.json` records read-only service observations and pinned
upstream revisions. Refresh explicitly with:

```sh
bun modules/cow/scripts/check-twap-services.ts
```

The checker only reads the programmatic-order and orderbook APIs. Its fulfilled
ERC-1271 samples demonstrate observed service operation, not receipt-verified
user fill evidence or an uptime guarantee. It does not change the creation
allowlist automatically. Keep recognized historical deployments when disabling
creation support so existing references can still be managed.
