---
title: "wait"
---

Wait for a duration, or with `for` until the tasks that commands gave (an order, a transfer) have all ended well. In a fork simulation a duration moves the chain's clock, and a task that is pending is made to end well.

Smart blocks: cannot be nested. This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.

## Syntax

```evml
wait [for] [...duration] [=> [...result]]
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `[for]` | `keyword` | Build time | Keyword `for` |
| `[...duration]` | `number \| task` | Build time | Time to wait, in time units (e.g. 30s, 1d), or after `for` the task, or several |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--timeout` | `number` | Build time | Time after which to stop waiting for the task, which goes on |

## Outputs

Name them after the line with `=> [$name]`.

| Name | Type | Description |
|------|------|-------------|
| `...result` | `any` | What the task gives: see the command that starts it. Several tasks give a list each |

## Errors

Failures this command declares. Capture them by name with the refusal arrows `-?/>` or `-/>` — see [Refusal captures](/language/captures/#refusal-captures).

| Error | Description |
|-------|-------------|
| `Expired()` | The task ended without happening in time |
| `Cancelled()` | The task was cancelled by who started it |
| `Timeout()` | --timeout passed first. The task goes on, and can still end |

<!-- HAND-WRITTEN -->

## Examples

```evml
# Wait a minute between two transactions
set $contract 0x44fA8E6f47987339850636F88629646662444217
exec $contract start()
wait 1m
exec $contract finish()
```

```evml
# Inside a fork simulation the wait is instant: the chain's clock is warped
load sim
sim:fork (
  wait 1d
)
```

```evml
# Two transfers at once, going on when both arrived
load bridges
switch mainnet
bridges:bridge 1e18 @token(ETH) to base --using NativeBridge --async true => [$a]
bridges:bridge 1e18 @token(ETH) to optimism --using NativeBridge --async true => [$b]
wait for $a $b --timeout 1h
```

## Notes

- `wait for` goes on once every task ended well. The first that fails stops
  it, and the others go on by themselves. `--timeout` is of the whole wait.
- One task gives its values: `wait for $order => [$spent $received]`. Several
  give a list each: `wait for $a $b => [[$spent] [_ $received]]`.

- In live execution the client really waits (the script pauses between
  transactions); in `sim:fork` blocks the fork's timestamp is advanced
  instead, so timelocks and vesting cliffs can be crossed instantly.
- Durations must be nonnegative. Fractional waits round up to the next
  millisecond in live execution and to the next second on a fork.

## See Also
