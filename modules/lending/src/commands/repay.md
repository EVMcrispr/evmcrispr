---
title: "lending:repay"
---

Repay borrowed tokens, approving the pool automatically when needed. Pass `max` as the amount to clear the debt dust-exact: the approval covers the current debt plus a 0.1% interest buffer, and the pool pulls only what is owed.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Supports runtime fields inside smart blocks. Use explicit `@helper!` expressions or captured outputs; other fields are evaluated at build time.

## Syntax

```evml
lending:repay <amount> <token>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `amount` | `command \| number` | Runtime in smart blocks | Amount to repay in base units (wei), or the keyword `max` to repay the full debt |
| `token` | `address` | Build time | Borrowed token to repay (use @token(SYM)) |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--using` | `lending-adapter` | Build time | Lending protocol: AaveV3, Spark or CompoundV3 (default: the best available on the chain) |
| `--on-behalf-of` | `address` | Runtime in smart blocks | Account whose debt is repaid (defaults to the connected account; not combinable with `max`) |
| `--allowance` | `command \| number` | Runtime in smart blocks | What to do with the token allowance: `increase` (default) adds what is spent to it, `exact` makes it just that, an amount makes it that amount, `unlimited` has no limit, `keep` leaves it as it is |

## Examples

```evml
# Repay 50 WXDAI of variable-rate debt on Aave v3 (Gnosis)
lending:repay 50e18 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d
```

<!-- HAND-WRITTEN -->

The largest `uint256` has the same meaning as `max` when known as the
script is built. Both use a debt-based approval. In a smart batch, use
`max` to read the debt and approve that amount at execution. A live
numeric amount must be positive and below the largest `uint256`, so it
cannot silently become an unlimited approval.

## Repaying `max` with delayed execution

Outside a smart batch, `repay max` reads the current debt when the script
builds its actions and approves that amount plus a 0.1% interest buffer.
The pool then pulls only
what is actually owed at execution time. If the actions execute much later
than they are built — for example a Safe proposal waiting days for
signatures — the interest accrued in between can outgrow the buffer and the
repay reverts on the allowance. For long-delayed executions pass an explicit
amount, or pre-approve a larger allowance and use `--allowance keep`.

## See Also

- [lending:borrow](borrow.md)
- [@lending:debt](../helpers/debt.md)
