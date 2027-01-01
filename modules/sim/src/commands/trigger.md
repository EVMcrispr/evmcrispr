---
title: "sim:trigger"
---

Make something happen to a task in a fork simulation (an order is filled, or expires), as others would. Which events there are depends on the task: see the command that gives it.

Smart blocks: cannot be nested. This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.

## Syntax

```evml
sim:trigger <task> <event>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `task` | `task` | Build time | The task, as its command gave it with => [$name] |
| `event` | `string` | Build time | What happens to it (e.g. fill, expire) |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--received` | `number` | Build time | What it receives, in base units, for an event that says so |
| `--spent` | `number` | Build time | What it spends, in base units, for an event that says so |
| `--as` | `address` | Build time | Who does it, for an event that somebody does |

<!-- HAND-WRITTEN -->

## Examples

```evml
# What happens when nobody fills an order in time
load sim
load cow
sim:fork --on gnosis (
  cow:sell 100e18 @token(WXDAI) to @token(GNO) --min 0.1e18 --async true => [$order]
  sim:trigger $order expire
  wait for $order =!> Expired
)
```

## Notes

- It is for the task of a line with `--async true`: without it the line
  itself makes its task end well before the next one runs.
- Nothing else happens to a task by itself in a simulation: switching chains,
  reading or waiting for a duration leave it pending. `wait for $task` makes
  it end well, and `sim:trigger` says something else.
- An event can leave its task pending. It never makes the next one happen.
- What happens in a fork inside this one is undone with it: the task is
  still pending outside.

## See Also

- [wait](/reference/std/commands/wait) — `wait for` a task
