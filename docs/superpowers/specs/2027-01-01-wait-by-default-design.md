# Wait by default

Builds on the tasks of the [execution state design](2027-01-01-execution-state-design.md).

## Rule

After a line, its work is done. `bridges:bridge`, `cow:sell` and `cow:buy` send,
and then wait until their task ends well, in a run and in a simulation alike.
`--async true` goes on once it was sent.

```evml
bridges:bridge 100e6 $usdc to base --using Across
switch base

cow:sell 1e18 $weth to $usdc => [$order $spent $received]
cow:sell 1e18 $weth to $usdc -/> Expired

bridges:bridge 100e6 $usdc to base --using Across --async true => [$a]
cow:sell 1e18 $weth to $usdc --async true => [$order]
wait for $a $order => [_ [$spent $received]]
```

- A transfer that has to be claimed is done once it can be: `bridges:claim` is a
  transaction on the other chain, and stays a line of its own.
- The names keep their place: the task, then what it gave. With `--async true`
  only the task can be named, and the line is refused before anything is sent
  when it names more. So it is when the script is only prepared.
- A task that fails is the line's failure, and `-/>` captures its refusal.
- With `--async true` the line cannot capture how its task ends: `wait for` does.
  A line that requires such a refusal cannot be prepared without running it.
- What the script reads after the line is of a block after the wait.
- A host that gives no receipt cannot tell when the task ends: the line stops
  the script and says so.
- A run that is only prepared does not wait.

## Where nothing can be waited for

- An atomic block (a batch, a smart batch, a Safe block, a proposal, `connect`,
  `forward`, `eez:on`) sends nothing until it is over. The command is refused in
  it without `--async true`, as `ens:register` is with a step that waits. The
  editor says so too when the options are literals; `ens:register` gains that.
  Blocks that run line by line (`if`, `loop`, `switch`, `sim:fork`, a `def`)
  wait as the script does.
- What can take more than an hour is refused before anything is signed: a
  canonical withdrawal, and an order that is valid for longer. It is refused in
  a simulation too, so that one that passes says the script can run.

## `wait for` several

- It goes on once all have ended well. Each is shown in its own box.
- The first that fails stops it. The others go on by themselves, and are no
  longer followed for this line.
- `--timeout` is of the whole wait.
- One task gives its values flat. Several give a list each, as written.
- In a simulation they end in the order written.

## Left as they are

TWAPs, votes and proposals take days or depend on people. There is no "first to
finish". `sim:trigger` is for the tasks of `--async true`.
