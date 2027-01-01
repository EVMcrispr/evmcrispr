---
title: "@cow:order"
---

Where a CoW order stands now, as `[status [spent received]]`: waiting (for its owner to pre-sign it), open, filled, cancelled or expired. The amounts are in base units, and the inner list is empty until the order is filled. It never waits.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

**Returns**: `array`

## Syntax

```evml
@cow:order(order)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `order` | `task` | The order, as cow:sell or cow:buy gave it with => [$order] |

<!-- HAND-WRITTEN -->

## Examples

```evml
# Read an order before and after it is filled
load sim
load cow
sim:fork --on gnosis (
  cow:sell 100e18 @token(WXDAI) to @token(GNO) --min 0.5e18 --async true => [$order]
  set [$status] @cow:order($order)
  print $status
  wait for $order
  set [$now [$spent $received]] @cow:order($order)
  print $now $spent $received
)
```

## Notes

- It is a snapshot: what was read before a wait stays as it was.
- A live run asks CoW's orderbook. A simulation tells what happened to the
  order on that fork.

## See Also

- [cow:sell](../commands/sell.md) and [cow:buy](../commands/buy.md)
