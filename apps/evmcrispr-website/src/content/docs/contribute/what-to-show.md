---
title: What to Show While a Command Runs
---

Commands and helpers of a [TypeScript module](writing-a-module.md) are given
a `report`, beside their options. Everything they say goes through it, and
each host shows it its own way: the terminal as boxes and lines, the CLI as
printed lines.

## Which one to use

1. **It is already final when you say it:** `report.note(text)`, or
   `report.warn(text)` when the user may have to act on it.
2. **It is happening now, and nobody will ask how it ended:**
   `report.busy(text)`. It is one line at the end of the console, gone when
   the call returns or throws.
3. **Someone will ask how it ended:** `report.task(title)`. It is a box, and
   stays.
4. **It is why the script stopped:** throw an error.

Helpers have `note`, `warn`, `exact` and `busy`, but no tasks.

```ts
async run(module, { source }, { report }) {
  const download = downloadProgress(report, "Fetching the circuit");
  const circuit = await readBytes(await fetch(source), download());
  report.busy("Generating the proof");
  return prove(circuit);
}
```

- Write a few words, without a closing "…". A new call replaces the text,
  and `report.busy(null)` clears it early.
- `report.busy("Scanning blocks", { done: 340, total: 1200 })` draws a bar;
  `unit: "bytes"` shows the amounts as kB or MB.
- `report.exact(title, text)` shows a text to be read or copied to the
  letter, such as a signed JSON. Nothing shortens or cleans it.

## Writing the text

A text is written whole, with `$names` where the values go: a title, a note,
a step's title, a link's label, a reading's `detail`. One without values is a
plain string, and one with values is a `phrase`:

```ts
report.note("Already claimed");
report.note(
  phrase("$amount sent to $account", {
    amount: tokenAmount(token, value),
    account: to,
  }),
);
```

It is the same text as the comment above a command written in EVML, where the
values are its parameters:

```evml
# Send $amount to $account.
def pay [amount: uint256 of $token  account: address  token: address = @token(USDC)] (
  exec $token "transfer(address,uint256)" $account $amount
)
```

What does not compile: a string put together any other way, a name without a
value, a value that the text does not name, and a helper (`@name(...)`), which
only a title in EVML can have. `noun` and `leaves` are literals only.

Every value is cleaned, so a token's symbol or an explorer's answer cannot
write a link or markup in the console. Some values say how they are shown, and
read what they need only when the text is shown:

| Value | Gives |
|---|---|
| `tokenAmount(token, value)` | "100 USDC"; "USDC" when the amount is known only on chain |
| `tokenSymbol(address)` | "USDC" |
| `chainName(id)` | "Gnosis" |
| `webLink(url, label)` | a link, for `http` and `https` addresses only |
| a list | "a, b and c" |
| another `phrase` | its text, for a part that may be missing |
| `undefined` | nothing |

In a smart batch, a value that only the chain knows is said by its name:
`$role` is "a role", and `$newOwner` "a new owner". So pick names that read
well: `{ account: who }`, not `{ who }`. After its own noun it is not said twice:
"Connect to the pool $pool" is "Connect to the pool (known when it runs)". In a
title in EVML, `@orElse($who "an account")` says it in other words.

Two cases are two whole texts, easier to read than one with a choice inside:

```ts
report.task(
  isOn
    ? phrase("Use $token as collateral", { token: tokenSymbol(token) })
    : phrase("Stop using $token as collateral", { token: tokenSymbol(token) }),
);
```

Write addresses and hashes whole: the console shortens them and adds a copy
button.

## Tasks

A task has a title and steps, both in the imperative. The runtime counts the
steps, says where each stands ("1 of 2, approve 100 USDC: waiting for
wallet…"), and ends the box, also when the command throws or the run is
cancelled.

A command that sends returns its task:

```ts
return report
  .task(phrase("Deposit $amount", { amount: tokenAmount(asset, value) }))
  .send("approve", approvals, {
    noun: "approval",
    leaves: "The allowance stays",
  })
  .send("deposit", deposit, { noun: "deposit" });
```

`noun` is the step as a thing ("The approval reverted"), and `leaves` is what
stays on chain if a later step fails. The actions of `buildApprovalActions`
already say what they approve.

A command that only passes on the actions of its block, as `batch` and `loop`
do, returns `passOn(actions)`. Returning a bare list of actions does not
compile, so nothing is sent without a title.

### Asking the wallet, and slow work

`ask` and `work` happen now, and give their result back. `plan` says which
steps will come, so that they are counted from the start:

```ts
const task = report
  .task("Prove the transfer")
  .plan([{ title: "prepare the circuit" }, { title: "prove it" }]);
const circuit = await task.work("prepare the circuit", (busy) =>
  fetchCircuit({ report: { ...report, busy } }),
);
const proof = await task.work("prove it", (busy) => {
  busy("Generating the proof. Large circuits take a while");
  return prove(circuit);
});
task.done("Proof generated");
```

```ts
const signature = await task.ask(
  "sign the permit",
  { type: "wallet", method: "eth_signTypedData_v4", params: [owner, data] },
  { say: (status) => phrase("$status\n\nToken $token", { status, token }) },
);
```

- `say` adds what the user should see beside the status of the request.
- `failed` gives the reason of a failure in plainer words.
- A transaction asked for this way is waited for: `ask` gives its receipt,
  and throws if it reverted.
- `work` with `optional: true` marks a failure and goes on with the next
  one.

`done` is the last thing a task says. With nothing left to send or wait for,
the box ends there, also if the command goes on with another task that fails.
Call it once the work is over.

### Waiting for something

`wait` is what comes after the transactions confirm: a transfer on its way, a
vote, a delay. The script goes on, but the run stays open until it ends:

```ts
return report
  .task("Schedule a call")
  .send("schedule it", action, { noun: "scheduling" })
  .wait(1, {
    read: (_receipt, client) => async () => {
      const until = await readyAt(client);
      return until <= Date.now() / 1000
        ? { over: 1, detail: "Ready to execute", end: "done" }
        : {
            over: 0,
            detail: "Scheduled",
            eta: {
              label: "Executable in",
              due: "Executable now",
              dated: "Executable from",
              until,
            },
          };
    },
    unread: "Scheduled",
  });
```

- `read` is called once, when the transactions confirmed, and what it gives
  is called for each reading. Read through its `client`: the script may be on
  another chain by then.
- `eta` is a countdown, or a number of seconds it usually takes. With
  `dated`, a date more than an hour away ends the box with that date.
- `amount: [2, 3]` shows how much of what it needs it has, in place of the
  steps.
- `end` is `done`, `failed` or `stopped`, for what will not happen. A failure
  counts once two readings agree.
- `detail` is a literal only where the reading is written in the call, as
  here. A reading written apart, in a function that gives a `Stage`, says
  each detail with `phrase`.
- `carried(receipt)` tells what the task carries how it ended when the
  receipt already says (a vote started, the calls ran at once), before
  anything is read.
- `until` is the same for something the command needs before it goes on, and
  gives the `value` of the last reading.
- A simulation has nothing to wait for, so there it is not read.

A command that does not make its block's calls yet, as a proposal, says it
with `carry(inner, "Proposed, not executed")`: nothing that follows those
calls is then told that they were made. Without the text, they end as the
wait does.
