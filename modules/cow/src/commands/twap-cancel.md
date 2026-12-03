---
title: "cow:twap-cancel"
---

Cancel a CoW TWAP from the Safe that owns it. Cancellation takes effect when mined; what the order has not sold never left the Safe, and the relayer allowance its other CoW orders share stays.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: build-time inputs only. The concrete order identifies its hash and settlement contract.

## Syntax

```evml
cow:twap-cancel <order>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `order` | `bytes32` | Build time | Order hash bound by cow:twap |

<!-- HAND-WRITTEN -->

## Example

Using the order hash `cow:twap` bound to `$order`, from the Safe that owns it:

```evml novalidate
safe:execute $safe (
  cow:twap-cancel $order
)
```

Run from that Safe on the order's chain; from anything else the command is
refused. It removes the conditional order. Already filled parts are
unaffected. Cancellation becomes effective when mined, including invalidation
of previously generated signatures for unfilled parts.

What the order had not sold never left the Safe, so there is nothing to
recover. The relayer allowance stays, as the Safe's other CoW orders share it.
