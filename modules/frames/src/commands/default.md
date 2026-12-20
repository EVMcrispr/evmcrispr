---
title: "frames:default"
---

Run the block’s calls from the entry point as DEFAULT frames inside `frames:tx`.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: cannot be nested. A frame transaction is its own transaction; it cannot run inside a smart batch.

## Syntax

```evml
frames:default <block>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `block` | `block` | Build time | Commands whose calls become DEFAULT frames |

<!-- HAND-WRITTEN -->

## How it works

The entry point calls each target in this block. Use a DEFAULT frame when
the target expects that caller. DEFAULT frames cannot transfer value.
An ordinary `batch` can include DEFAULT frames or run inside `default`.
Smart batches require SENDER frames.

In a [configured account transaction](tx.md), the following call runs
from the entry point. Replace the sample account and target with the
addresses from your local deployment.

```evml
load frames [tx default]
tx --account 0x1111111111111111111111111111111111111111 --gas 90000 --max-fee 1000000000000000 --max-priority-fee-per-gas 1 (
  default (
    exec 0x3333333333333333333333333333333333333333 "recordCaller()"
  )
)
```
