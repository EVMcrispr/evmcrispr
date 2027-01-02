# Execution state between transactions and inside batches

Design for review, 2027-01-01. The examples describe the intended behavior.
[EVML execution](../../evml/execution.md) describes the current language.

## Intent

An author preparing several transactions should see the effects of earlier
transactions through ordinary helpers and commands. An author signing an
atomic batch should be able to tell which values are fixed and which the
transaction will compute. A correct prediction today cannot guarantee the
balance, allowance or resolver when a proposal executes next week.

**Each command sees the effects of earlier steps, including earlier
calls in the batch being built.** The enclosing transaction is still
the unit of dispatch and atomic rollback. Confirmed transactions are
already part of chain state.

## Approaches

We chose lazy execution of prepared transactions on a local fork. Keeping
protocol ledgers instead would require forecasting arbitrary `exec` calls
and interactions between modules. Starting a fork for every script would
make encoding a simple transfer depend on a backend. The first state read
that needs earlier transactions pays the cost. Correctness comes first,
including for token metadata. Measure before adding shortcuts.

Treat the calls collected so far as the batch prefix. A command can read
the state after that prefix during preparation. A value embedded in
ordinary calldata remains fixed when signed. Use live operands for values
that must follow state changes through execution.

Use one module client. We considered separate clients for initial, projected
and fresh state, and mandatory or optional declarations on commands and
helpers. Instead, core supplies the right view through `module.getClient()`.
No new command classification or metadata exemption is required.

## State and execution

| Context | What a current-state read observes |
| --- | --- |
| Preparation, no earlier transaction | The current read window on that chain |
| Preparation after complete transactions | The same base with the prepared transactions applied in order |
| Live run | Confirmed effects, with the read window advanced after dispatch |
| Explicit simulation | The active fork with previous actions already executed |
| Command inside an open batch, including a proposal | The enclosing state plus the effects of all preceding calls in the block. A live operand reads at its step during execution |

Core owns the run, scopes, action identity, dispatch, read windows, receipt
processing and cleanup. The SDK supplies the module-facing client, typed
simulation interfaces, scoped stores and protocol hooks. Sim supplies the
lazy backend, fork operations and DSL commands. Keep backend dependencies
out of core and the SDK. Protocol modules own the meaning of their calls,
approval requirements and simulated external actors.

### Preparation

1. Record each complete action at its dispatch boundary with its chain,
   effective sender, execution route, source location and sequence. A block
   returning an already recorded action adds nothing. Identical bytes from
   distinct actions still represent distinct calls. Record the enclosing
   transaction once, with its nested calls inside it.
2. Extend the transport beneath the existing [read window](../../../packages/core/src/interpreter/window.ts).
   Getting a client or reading a configured chain ID requires no fork.
   Current-state RPC reads, including contract calls, balances, code,
   storage, nonces and current block queries, must use the accumulated view.
   Keep explicit historical reads at the requested block. Scope caches by
   chain, branch and state revision. Never serve a pre-action cache entry
   as current state after an action.
3. Before answering the first such read, run the completed actions up to
   that point on isolated forks of their pinned bases. Use one ordered
   sequence across chains. A source transaction can leave a delivery
   pending. Reading the destination or switching chains cannot by itself
   make a relayer deliver it. Each scope tracks its progress. Serialize
   concurrent requests for the same progress and use the backend's own
   transport during replay so replay cannot trigger itself.
4. Advance only through unseen actions. Reuse prepared bytes and the real
   wrapper, including wallet batches, Safe transactions and smart plans.
   Preserve sender, value, ordering and atomic rollback. Never rerun command
   bodies, proof generation, wallet prompts, service writes or output.
   Keep the original action list intact for the caller.
5. On an unhandled revert or unavailable capability, report the responsible line and
   the dependent read. Do not return stale state, retry on the live chain,
   fabricate authorization or flatten a batch. Keep projection failures
   distinct from a contract view returning no data, including in optional
   metadata lookups. Stop dependent work and dispose of the failed scope.

An ordinary `wait <duration>` in the sequence advances simulated time on its active
chain, rounding up to whole seconds as in `sim:fork`. A wait alone counts
as a pending effect, even before the first transaction. Keep the actual
wait for live execution. A standalone read-only check consumes no sender
nonce. Simulate only supported
local operations. If a necessary step lacks a simulation path, explain which
step prevents the read. A script that never requests the resulting state
can still return concrete actions without trying them.

Projection applies to ordinary reads even when automatic approvals are
disabled. In a local test with a mock vault issuing one share per unit,
the following script exposed a difference between preparation and Revm.

```evml
vault:deposit 80 into $vault --no-approve true
vault:redeem max of $vault
```

| Initial shares | Current preparation | Revm simulation and required preparation result |
| --- | --- | --- |
| 0 | Stops with “nothing to redeem” | Redeem 80 |
| 20 | Encodes a redemption of 20 | Redeem 100 |

The second case can succeed while leaving 80 shares behind. The same
discrepancy appeared when an arbitrary `exec` credited the shares. Use
the projected state for the [share balance read](../../../modules/vault/src/utils/smart.ts)
and every other current-state read. Include the current batch prefix
when preparing a command inside a batch. External changes before
inclusion still require live operands or execution-time checks.

### Live execution and simulation

Live dispatch uses the actual result. A queued or unconfirmed send gives
no evidence of execution. A later dependent read must wait for confirmation
or report the unresolved dependency. Keep the existing transaction-level
pinning. Wallet prompts and external waits can outlast a deadline or nonce.
Core supplies a fresh observation for revalidation and monitoring on the
original chain. Preserve explicit nonce and deadline checks in permit and
CoW. Give these checks a fresh client through the task lifecycle, as
monitoring callbacks already receive one. A fresh observation inside a
simulation stays on that fork.

Projection grants no authority to send. A preparation requiring a signature,
real transaction hash, receipt capture or external write keeps its existing
execution requirement. An internal simulation dispatcher must never enable
service writes. Cover immediate task effects as well as returned actions,
including [EEZ's faucet](../../../modules/eez/src/commands/faucet.ts).

Use one receipt pipeline for simulation and projection. Internal receipts
feed protocol handlers once and stay private to their scope. No duplicate
user-facing receipts, gas totals, suggestions or progress entries. Register
the information needed to recognize receipts when preparing an action,
even before a backend exists. Keep `defineEvent` for assertion suggestions
and `defineRelay` for simulated consequences. Give relays the decoded event
and complete receipt so they can check emitters and correlate logs. A CCTP
burn starts a pending transfer. Attestation makes it claimable. Only a
successful matching claim consumes it on the destination chain.
Do not treat simulated hashes, attestations or confirmations as real ones.

### Root simulation and child forks

Keep two terminal actions. **Run** evaluates the script with the existing
live review and authorization flow. **Simulate** keeps the entire script
inside simulation. Neither requires predicting whether a conditional
command will send a transaction. An empty action list proves nothing
about wallet prompts or external writes.

`.simulate()` always starts the interpreter in a root simulation session.
Run the original script directly, preserving source locations and imports.
An explicit `sim:fork` anywhere in the script creates a child scope. Commands
before and after that block run in the root, even if the script already
loads `sim` or imports `fork` under another name. Pass the host's simulation
options to the session without inserting a wrapper into the source.

Create an EVM fork only when the scope needs one. A script containing
only `load sim` and two independent `sim:fork` blocks needs no enclosing
EVM fork. Each block can use its own backend. The session still owns
variable scope, reporting and cleanup throughout the run.

Core owns the session lifecycle for both entry points. The SDK exposes
the current explicit session through `module.context.simulation`. Ordinary
commands continue to read through `module.getClient()`. During preparation,
the internal fork used to project pending actions stays invisible to
ordinary module code. The sim module supplies the backend and exposes
`sim:fork` as a command that enters a scoped simulation.

### Simulation results by scope

Return the root scope from [`.simulate()`](../../../packages/core/src/evml/simulate.ts).
Give each scope a `forks` array of its direct children in execution order.
Each execution of a fork in a loop gets its own result. A chain switch
stays within the current scope.

Each scope reports its own outcome, dispatched actions, transaction
history, gas and requested assertion suggestions. Include only work
performed directly in that scope. A child can read inherited history
without reporting its parent's transactions again. A parent can inspect
a child's result after rollback without importing its changes. Trials
and internal projection never appear as child results.

For example, if the root transfers to Alice, a fork transfers to Bob
and the root then transfers to Carol, `result.actions` contains the
transfers to Alice and Carol. Only `result.forks[0].actions` contains
the transfer to Bob. A script containing only explicit forks has an
empty root action list. Keep the console's chronological output.

Apply the
[worker's action serialization](../../../packages/core/src/worker/expose.ts)
recursively and associate each explicit scope with its existing
[fork box](../../../modules/sim/src/lib/fork-entry.ts).

#### Results by chain

Keep `actions`, `pendingTasks` and `forks` on each scope. An action
retains its chain ID and its position in execution order. A task spanning
several chains appears once in that scope. Key `chains` by chain ID.
Each entry holds its own `transactions`, `gas` and, when requested,
`suggestions`. Record gas even when suggestions are disabled.

For example, sending on Ethereum, then Gnosis, then Ethereum again
produces three ordered sends and two chain entries. Append the second
Ethereum transaction to the first entry. Count each included transaction
once and keep fees in the native units of the chain that charged them.

For each chain, group gas by payer address in `gas.byPayer`. Each entry
records `used` in gas units and `paid` in native base units. Sum those
entries for the chain's `gas.used` and `gas.paid`. Attribute an ordinary
transaction to its sender and a sponsored Frames transaction to the
account that approved payment. Use the final fee after refunds. With
fees disabled, retain gas used and record zero paid. An included revert
counts once. Discarded trials and direct fork edits contribute nothing.

Show the user's share alongside the full breakdown. For example, a CoW
approval, solver authorization and settlement can have three different
payers. When [suggesting a native balance floor](../../../packages/sdk/src/utils/suggestions.ts),
use only the guarded account's own fees and gas allowance. A sponsor's
payment must never reduce the floor for the sponsored account.

The SDK lets a module mark an individual simulated transaction with
`noGas: true` when it stands in for work that consumes no gas live.
Keep this flag internal to the SDK. EVML has no `--no-gas` option.
For example, [CoW's simulated account signature](../../../modules/cow/src/order/sim.ts)
uses `setPreSignature`. A Safe that actually sends the same call pays for
it normally. The module knows which case it is constructing.

Exclude the marked transaction from the estimated live cost and the
gas allowance used in suggested assertions. Keep EVM gas limits, the
receipt's measured gas and the chain's actual simulation totals intact.
If the fork charged a fee, still account for it when deriving the value
moved from the balance delta. The flag applies only to simulation and
cannot change a live transaction's fee.

Evaluate suggestions against each chain's final state in that scope
before restoring its parent. Retain the starting balances from before
the first relevant transaction on each chain. A return visit must not
reset them. Keep suggestion errors and truncation with the affected
chain. Never combine assertions from independent forks or chains.

#### Pending tasks at scope exit

A simulation can finish successfully with pending tasks. Closing a scope
never settles an order, delivers a transfer, advances time or waits for
an external actor. Show the pending count and what each task is waiting
for in the scope summary. Pending work alone raises no warning or failure.
An unvisited destination chain is valid.

Capture the last observed state before cleanup. Keep the summary with
that scope's result and stop its observers. Settling an inherited order
in a child leaves it pending in the parent's summary. A transfer awaiting
attestation is pending. A CCTP transfer that has reached its wait target
is claimable, even if the script never submits a claim.

An unhandled failed wait or transaction revert fails the simulation.
A handled failure stays visible on its task without failing the run.
Preserve the distinction between an observed background failure, a
pending task and cancellation.

### Backend capabilities

Expose typed operations on the simulation session. Check support when a
method is called, before changing state. Name the missing capability, the
active backend and compatible alternatives in the error. A module with a
valid fallback may use `sim.supports(...)`. Keep backend-specific checks
in sim. There is no mandatory capability declaration on commands.

The [Revm audit](../../evml/revm-audit.md) records the existing execution
and tracing APIs, the Frames checkpoint gaps and a reproducible storage
loss when flattening a nested cache. Check the full EEZ workflow before
advertising block composition on Revm.

#### Transaction context on Revm and EthereumJS

Implement transient storage and `tx.origin` across incremental calls on
**both Revm and EthereumJS** before enabling batch resumption. Use one
transaction context for all frames of the same transaction, including
Frames actions. Set `tx.origin` from the outer transaction sender once.
Preserve it as `msg.sender` changes according to the call type.

On chains supporting [EIP-1153](https://eips.ethereum.org/EIPS/eip-1153),
keep transient storage by storage owner and slot. A `CALL` uses the
callee's store and a `DELEGATECALL` uses the caller's store. Journal
writes so reverting a nested frame restores the previous values. Clear
the store when the transaction ends, including failure or cancellation.
Transactions in the same block each start with an empty store.

For Revm, carry the transaction context across the Rust/Wasm frame
calls and restore warm addresses and slots on checkpoint rollback.
For EthereumJS, supply the outer origin to the EVM and preserve the
transient journal across calls until the outer transaction closes.
Keep both implementations behind the same backend interface.

### Execution belongs to the task

Extend the existing [Task](../../../packages/sdk/src/types/task.ts).
It owns its ordered steps, typed intermediate values, progress, simulation
behavior and result. Its box shows the progress a user needs to follow.
A calculation inside a step need not add a line to the box. Core runs the
steps in the current execution scope. There is no separate Plan object,
second store of variables or promotion between stores.

Keep `return task.send("transfer tokens", transfer)`. An action describes
one effect, and a list of actions still describes a sequence of effects.
A command that passes through its block preserves the children's tasks
and action identities without opening another box.

Start from the [existing execution rules](../../../packages/core/src/interpreter/task.ts).

| Task method | Responsibility |
| --- | --- |
| `plan` | Declare progress titles and counts when needed |
| `ask` | Request a wallet response or a confirmed transaction now |
| `work` | Run work now and return its result |
| `until` | Wait for a prerequisite before continuing |
| `send` | Supply the actions for dispatch or collection by an enclosing block |
| `carry` | Connect the enclosed actions to the actual outcome of their wrapper |
| `wait` | Follow the outcome after dispatch |

Keep the public action-list API when preparation can produce concrete
actions. If a later action depends on a live signature, receipt or service
response that preparation cannot obtain, identify that dependency. Never
drop a step or substitute a simulated answer. Preserve the timing of
existing immediate requests. Replaying a prepared transaction must never
repeat an earlier `ask` or `work`.

For CoW, the order task keeps its signed terms and ID while it waits.
A simulated trigger and a simulated wait use the same fill behavior on
that task. Check settlement before publishing the result. Rolling back a
failed simulated fill leaves the earlier placement intact. A live wait
observes the orderbook. Waiting again after completion returns the same
result without placing or settling the order again.

### Shared expressions in task steps

Generalize the SDK's [expression implementation](../../../packages/sdk/src/onchain/value.ts).
Keep one definition of contract reads, arithmetic, comparisons, choices
and fallbacks. The target determines when and how a value is resolved.

| Consumer | Resolution |
| --- | --- |
| Permitted plain helper | Evaluate against the module's current read window |
| Smart batch | Compile the expression for on-chain execution |
| Simulated task step | Evaluate on the active fork at the step that consumes it |

Keep the existing helper API. Share the expression structure, value types
and ABI checks. Keep compiler operands, EVM encoding and backend operations
in their respective targets. Reject an expression that the selected target
cannot represent. A deferred value must never be guessed or coerced to
a plain TypeScript value during construction.

Declaring a deferred step performs no fork reads or writes. Resolve its
expressions when execution reaches it. An expression describes how to
obtain a value. A snapshot saves that value on the task at a specific
step. For example, to credit a token balance, capture `balanceOf(recipient)`
as `before`, set the balance on the fork to `before + amount`, then evaluate
the same read again and check it against that sum.

Share evaluation within a step. Only a value explicitly captured by the
task survives a later mutation. When a step runs again, it reads its inputs
again. Values from a failed attempt cannot replace the last successful
task state.

Reuse the [planned call](../../../packages/sdk/src/utils/encoders.ts)
representation for ABI calls with deferred arguments. Validate types,
scope, dependency order and required backend capabilities before the
first mutation. A step may consume only an earlier binding available on
every path to that step. Keep branch-local bindings inside their branch.
Resolve actual values and check contract results during execution.

Checkpoint simulated effects together with the task values they change.
A failed simulation assertion restores the affected forks, local history,
task values and simulated service state together. Publish the changes
once on success. A mined transaction revert keeps its receipt within the
current scope until that scope is discarded.

For Safe, write the simulated approval and then check `approvedHashes`
through the contract. For CCTP, distinguish attester setup from the claim
transaction explicitly. A claim can be carried by a batch or proposal.
Use the [action outcome](../../../packages/core/src/interpreter/outcomes.ts)
and the matching receipt event to confirm it. Never infer the claim from
the position of a transaction in an array.

#### Protocol calculations

Use the SDK's existing `read(...)` expression for a contract read. Add
`task.compute(inputs, callback)` for a deterministic TypeScript calculation
over deferred inputs. It returns a typed reference owned by the task.
Pass references directly between calculations and into dependent steps.
Renaming a TypeScript variable has no effect on execution. No variable
registry or separate task read method is needed.

Reuse input resolution and memoization from the SDK's `plainOnly`.
When a step needs the result, core resolves the inputs in the active
scope and supplies their values to the callback. A callback may return
data synchronously or asynchronously. Reuse types from the ABI or task
declaration where available. A TypeScript callback cannot run on-chain.

Keep `task.work` for immediate work that may have external effects.
Core must never rerun it to resolve a deferred value.

For [CCTP](../../../modules/bridges/src/adapters/cctp.ts), the transfer
becomes claimable before the user calls [bridges:claim](../../../modules/bridges/src/commands/claim.ts).
The simulated claim task takes the message with the burn's stable nonce
and reads the current signature threshold on the destination fork.

```ts
const threshold = read(transmitter, transmitterAbi, "signatureThreshold");
const attesters = task.compute([threshold], generateAttesters);
const attestation = task.compute([attesters, message], signMessage);
```

The claim preparation step consumes both `attesters` and `attestation`.
Check the threshold against the iteration limit before allocating the
list. Sharing the evaluation within this step gives setup and signing
the same sorted addresses and deterministic mock indices. Capture the
list and signature bytes together before the first write. Derive local
mock signers inside `signMessage`. Keep private keys and wallet objects
out of task state.

Fund the impersonated manager on the fork. For each saved address, read
`isEnabledAttester` and send `enableAttester` as the manager only if needed.
Only the user's `receiveMessage` call goes through `task.send` for collection
by a batch or proposal. Use the captured signature bytes for that call.
Keep the claim pending until a matching receipt confirms delivery.
If preparation fails and is retried, keep the burn nonce and read the
threshold again.

Skip calculations in untaken branches. Check the actual result against
the consuming step's requirements before performing its effect. Roll back
simulated changes on failure and discard late results on cancellation.
Keep reads, writes and control flow visible to core. A trusted module can
capture a client in a closure, so callback purity is an authoring rule in
[AGENTS.md](../../../AGENTS.md).

#### Conditional and repeated task steps

Use the existing `when(condition, a, b)` expression to select a value.
Use `task.when(condition, body)` to select effects and
`task.forEach(items, body)` to repeat them in order. Both bodies declare
steps up front. Core evaluates the boolean when execution reaches the
condition. A skipped body performs no reads, calculations or writes.
Keep immediate work such as `task.ask` and `task.work` out of these
declarations.

For example, the CCTP setup uses the captured attester list. Here
`enableOnFork` is a module helper that declares the manager's simulated
transaction on the task.

```ts
task.forEach(attesters, ({ address }) => {
  const enabled = read(transmitter, transmitterAbi, "isEnabledAttester", [address]);
  task.when(eq(enabled, false), () => {
    enableOnFork(task, manager, address);
  });
});
```

Share the rules for conditions and bounded iteration with
[smart batches](../../../packages/sdk/src/onchain/smart-control.ts).
Check the length and capture the selected items before the first iteration
writes. Reject an oversized collection in full. A read inside the body
sees earlier iterations' writes. The simulation interpreter can execute
the selected iterations directly without emitting on-chain instructions.

### Custom transaction receipts

Keep `defineAction` and `defineRelay` separate. A custom action defines
the transaction a command asks to execute, including its description
for review, live submission and simulation. A relay models an external
operator during simulation. Both use the same session and receipt
processing. A relay can recognize a surviving event emitted by a custom
action without knowing how that action executed.

The Frames branch at `aad2edc05` exposes two gaps in the shared receipt
path. Its `defineAction` simulation result requires success. A failed
post-verification check can undo the body, keep the validation prefix
and fee, then throw before returning a receipt. On success, both Revm
and EthereumJS stop tracking changes when the last checkpoint closes.
By the time the caller gets the receipt it can be too late to collect
the balance changes needed for suggested assertions.

Core owns the outer transaction checkpoint and records each simulated
custom transaction. The module controls the rules inside the transaction.

1. Core asks the backend to open the transaction checkpoint before
   calling the module's `simulate`. The module may nest checkpoints
   for its own rules. Frames decides which calls survive and applies
   its fee once.
2. The module returns the inclusion outcome, surviving logs, gas and
   protocol details, including any failed check. Preserve the actual
   transaction status separately from the reason a task must stop.
   A rejection before inclusion discards the checkpoint without a receipt.
3. Before closing the outer checkpoint, collect the final balance changes
   after any inner rollback and fee settlement. The trace used by a
   post-verification check observes an earlier point in the transaction.
   Keep that trace private to the check.
4. Record the included transaction once. Pass the complete receipt,
   including its hash, through the same processing as an ordinary
   transaction. Use only surviving effects for relay detection and
   suggestions. Then report the outcome to the task and apply EVML
   failure handling. A queued live submission stays unconfirmed.

The existing [action outcome registry](../../../packages/core/src/interpreter/outcomes.ts)
links a task to its actions. One task can send several transactions.
Grouping progress in its box cannot merge or suppress their receipts.

### Relay declarations and block composition

Use one `defineRelay` declaration for a protocol's simulated operator.
The [current interfaces](../../../packages/sdk/src/utils/simulation.ts)
both identify the operator by `id` and use the source chain to decide
whether they apply. Register each declaration once per scope through
its loaded module. Replace the separate [composer lookup](../../../modules/sim/src/lib/composer.ts)
and command-time relay registration.

The declaration can implement either hook or both. Type each hook
separately so its inputs are always present.

| Hook | When core calls it | What it provides |
| --- | --- | --- |
| `compose(tx, sim)` | Before executing a simulated transaction | Transactions to include before it in the same block, or `undefined` when unrelated |
| `recognize(event, receipt)` | After inclusion, for a matching event on the source chain | Evidence to identify or update a task |

Only `recognize` needs source event filters. Only `compose` needs access
to trials and block composition. Keep the optional explanation for a
failed composition with that hook. Loading a receipt-only relay must
never cause a trace or require block composition.

For [EEZ](../../../modules/eez/src/utils/forkComposer.ts), use `compose`
alone. The operator traces the transaction, visits the peer fork and
tries the ordered calls until it can supply the needed entries. Core
isolates trials and restores the active chain on every exit. Trial
receipts never reach `recognize`. The user transaction stays with its
original task. There is no separate EEZ task to wait for.

### Recognizing simulated external work

Loaded modules declare the events they recognize through `defineRelay`.
Core checks receipts in the current scope regardless of which command
sent the transaction. A direct `exec`, an executed Safe proposal and a
Frames transaction can all initiate a transfer. Preparing a proposal
alone supplies no evidence that its calls ran.

Reuse the [event decoder](../../../packages/sdk/src/utils/suggestions.ts)
for signature matching and strict ABI decoding. Check the source chain
and emitter. Pass the decoded event, its position and the complete receipt
to the module. Recognition runs as each receipt is processed, even with
suggestions disabled. Suggestion limits and grouping by emitter must
never drop or merge transfers.

Link the evidence to an existing task when the protocol can identify it.
Otherwise create a pending task if the evidence describes the work fully.
For example, a CoW pre-signature names an order by UID but does not supply
the signed terms. A sender alone cannot distinguish two EthFlow orders.
Never invent missing terms or update every order from the same sender.
Processing the same evidence again must preserve task identity.

Separate recognizing a receipt from advancing a task. Today the
[fork command](../../../modules/sim/src/commands/fork.ts) drains same-chain
deliveries after a transaction and cross-chain deliveries when activating
the destination. [CoW placement](../../../modules/cow/src/order/place.ts)
also builds a fill directly for an account order. Move these effects to
the task's simulated wait or trigger. A chain switch, a read and a box
refresh must all leave pending work alone.

| Evidence | What it establishes | What still needs to happen |
| --- | --- | --- |
| Simulated account order placement | The order and its terms are known | Solver settlement |
| CoW pre-signature for a known order | The owner authorized that order | Solver settlement |
| Across deposit | A transfer was initiated | Relayer credit on the destination |
| CCTP burn | A message was sent | Attestation, then a separate user claim |

A receipt can contain several events from the same protocol. Preserve
the [bridge adapter's grouping rule](../../../modules/bridges/src/utils/follow.ts)
when the adapter accounts for the complete group. Otherwise keep distinct
transfers separate. The [claim command](../../../modules/bridges/src/commands/claim.ts)
must reject an ambiguous hash instead of selecting the first transfer.

### Transaction history and block boundaries

The existing module client sees one history per chain and execution scope.
Start with the pinned block and its ancestors. Each ordinary simulated
transaction then executes in a new block. Select its header before execution
so contracts, receipts and later block reads agree. A batch or a Frames
transaction still counts as one transaction, however many calls it contains.
Only explicit block composition groups several transactions in one block.
Give them ordered transaction indices, cumulative gas and block-wide log
indices. Replaying a cold read, estimating gas and running a disposable
trial publish no transactions or blocks.

Core owns the lifetime and visibility of the history alongside state. Sim
implements the history reads beneath `module.getClient()`. Use native
records when the backend can supply them. For Revm, EthereumJS and RPC,
record the executed transaction, receipt, ordered logs and block together.
RPC's replay inputs alone cannot answer a receipt lookup. Feed ordinary,
custom and relay transactions through the same recording path, independently
of whether their receipts trigger further relays.

- Resolve transactions and receipts by hash, blocks by number or hash,
  and filtered logs against this history. A receipt's block hash and
  transaction index must identify the same transaction in the block.
  Keep synthetic identifiers stable within the visible history.
- Split log ranges at the pin. Query upstream only through the pin and
  merge the visible fork logs in execution order. For lookups by hash,
  check membership in the visible chain even when a local node returned
  the record. A matching height alone is insufficient. A transaction
  mined upstream after the pin must remain invisible on the fork.
- A child inherits its parent's history. Restore state and history together
  on every affected chain when leaving a child or reverting a trial. A hash
  retained in an EVML variable cannot make a discarded transaction visible.

### Simulation clock

For each ordinary simulated block, advance time by viem's `blockTime` in
milliseconds. If the chain has no positive, finite value, use one second
per block. Choosing the interval requires no RPC calls.

Choose the next header before executing the transaction. An explicitly
composed block advances the clock once, and all its transactions see the
same timestamp.
Reads, retries and gas estimates consume no time. Rollback restores the
clock along with the head, including any fractional interval.

Keep clock changes local to their chain. A duration wait adds the requested
time, rounded up to whole seconds, even before the first transaction.
Preserve any block mined to expose that time without charging another
interval for sealing the wait or inventing a receipt. An explicit mine
advances height even when the block is empty. The next ordinary transaction
gets its own interval. On a chain with a 12-second interval, starting at
time T, a transaction, `wait 30s` and a second transaction give timestamps
T+12, T+42 and T+54 respectively.

Accumulate elapsed time in milliseconds across blocks and expose whole
seconds in the EVM. Four 250 ms intervals advance time by one second.
Check whether the backend allows consecutive blocks with equal timestamps
before relying on this schedule. The [backend checks](../../evml/revm-audit.md#backend-history-and-clock-checks)
show that this can depend on node configuration. The proposed fallback
for a backend that requires increasing timestamps is a one-second minimum
with a warning once per affected chain. This applies only when a known
interval is shorter than one second.

### Transaction nonces

When simulating or projecting an ordinary transaction, use the sender's
next nonce on the active chain at that point in the sequence. An explicit
`--nonce` must match it. Apply the same check to signed transactions
using the recovered sender. Check each transaction in a composed block
after its predecessors, including any mined reverts.

Reject stale and future nonces before inclusion. Report the chain,
sender, expected nonce and supplied nonce. Leave the head, clock, account
state and history unchanged. Never rewrite the account to make the check
pass or queue a transaction for a missing predecessor.

Keep encoding lazy. A structural run can encode an explicit nonce and
predict a CREATE address without starting a fork. Once projected, derive
the address from the validated nonce and count each prior transaction
once. Do not add a reservation already reflected in the fork. This rule
applies to the outer transaction. Safe proposal and permit nonces follow
their own contracts.

For intentional test setup, use `sim:set-nonce <address> <nonce>` in an
explicit simulation. This fork-local edit creates no transaction or
receipt. It participates in checkpoint rollback. Check backend support
before applying it.

### Sender balances and fees

For each ordinary transaction in simulation or projection, check the
effective sender's native balance on the active chain after earlier
transactions. Require enough to cover the value sent before execution.
Apply the same rule to impersonated senders. Never
silently fund a shortfall. In an explicit fork an author can use
`sim:set-balance` to arrange the starting balance.

With no fee fields, require the transfer value alone. A gas limit by
itself does not request a fee. Preserve fee fields when decoding signed
transactions. With explicit fees, validate the fee terms against the
execution block's base fee and execute provisionally. Check affordability
using `gasUsed × effectiveGasPrice`. Do not require the sender to cover
`gasLimit × maxFeePerGas` up front.

On success, check the fee against the sender's remaining balance. On a
revert, undo the call's writes and value transfer before checking the fee.
If affordable, charge it once and publish the transaction and receipt
together. A simulation can therefore succeed even when a live node would
reject the transaction for insufficient upfront funds.

Insufficient funds are a rejection before inclusion. Show the sender,
chain, available balance and required value and fee. Discard any work
performed to determine the cost. No sender funds, nonce, block, receipt
or relay effects change. Explicit funding of a simulated external actor,
such as a CoW solver, remains a separate protocol operation.

### Reverted transactions

The [backend checks](../../evml/revm-audit.md#backend-history-and-clock-checks)
found that the same reverting call can leave a mined receipt on one
backend and no transaction on another. This is observable when a script
handles the revert with `-!>` or `-?!>` and continues.

Use inclusion in a block to decide which effects survive. A backend can
throw even after mining a transaction. Check the execution result or
receipt before classifying a send. If inclusion is unknown, stop dependent
work until the outcome is known.

| Outcome | Visible effects |
| --- | --- |
| Rejection before inclusion, read, estimate or discarded trial | No new block, receipt, fee or nonce change |
| Included transaction that reverts | Keep the block, failed receipt, gas used, applicable fee and sender nonce increment. Discard the call's writes, value transfer and logs |
| Failed inner call caught by a successful transaction | Discard the inner call's writes and logs. Only the enclosing transaction has a receipt |

Record an included failure once before matching `-!>` or `-?!>`. Advance
the read window so the next command sees the updated nonce, balance and
clock. Count gas using the same fee rules as a successful transaction.
In a composed block, include that gas in the cumulative total and preserve
the transaction's index. A caught revert changes control flow only. An
enclosing fork rollback still discards the entire child history.

### Entering and leaving `sim:fork`

Entering a fork makes earlier complete actions visible even if nothing
has read their effects yet. Branch from the parent's current view. Inside
a live run, start from confirmed chain state. Inside a simulation, include
the outer fork's writes and simulated service state. A child can switch
chains without overwriting the parent's active chain or account.

Inherit the parent's backend by default. Allow an explicit `--using`
to select another backend when the child can start from the same
unmodified base. Preserve any pinned block. Reading the base alone
does not lock in a backend.

If the child needs modified fork state, keep the same backend. This
includes earlier transfers, storage edits and clock changes. Reject an
incompatible `--using` before entering the block and explain which
backend the child must inherit. Never drop earlier changes, replay them
on a different backend or silently ignore the requested backend. Isolate
the child with a checkpoint or equivalent mechanism. If the backend
cannot isolate the child, report that limitation before changing state.

Ordinary EVML variables obey their existing lexical scopes. Values assigned
or reassigned in a fork remain available outside it. Smart-block locals
retain their existing lifetime. Fork balances, storage, time, nonces, caches,
overlays, relay queues, registrations and pending claims stay local. Restore
the parent session in a finally path on success, failure and cancellation.
Never clear a parent's state when ending a child.

## Tasks, values and reporting boxes

Every SDK task has a lifecycle, even if it has no useful plain value.
A box displays the task's progress. The lifecycle works without a console.
Only commands that declare a task output expose a reference to EVML.
Capturing that output is optional. Ordinary command outputs such as a
signature or proof remain ordinary values. A note or a busy indicator
alone creates no task.

A task reference identifies one task. Its state belongs to the execution
scope. A child fork inherits pending tasks and can advance them locally.
A result saved as an ordinary value can leave the fork. Reading the
parent's reference still observes the parent's state.

An order placement, bridge send or Safe proposal starts a task.
Project the effects of the actual transactions, including approvals and
burns. Leave the solver, relayer or signers' decisions pending until there
is evidence of progress or the script asks to simulate it. Reading a
reference never waits. Share one observer per task in each scope
between background reporting, status helpers and explicit waits.

### Grouped progress

The module names the steps a user follows. Calculations, conditions and
iterations inside a step update that step in the same box. Reuse the
[task's progress reporting](../../../packages/core/src/interpreter/task.ts)
to show a count when the total is known. A skipped branch adds no row.

For a simulated CCTP claim with three required attesters, the box can
show two steps even when setup needs several transactions.

```text
✓ Prepare attestation (3/3)
○ Claim transfer
```

Count each attester once when it is ready, including those already
enabled. If setup fails, mark “Prepare attestation” failed and identify
the affected address and reason in its detail. The claim stays unsent.
Grouping only changes presentation. Preserve individual action outcomes
and receipts, and keep wallet requests visible.

### Plain values and task identity

A task can carry a plain EVML value of a declared type. For example,
a Governor proposal carries its numeric proposal ID. If the ID is 42, both
of these lines pass the number 42, even while the vote is open.

```evml
governor:vote $governor $proposal for
exec $governor "castVote(uint256,uint8)" $proposal 1
```

These are alternative examples of the same vote. Ordinary arguments and
ABI encoding use the plain value, with the usual type checks. The value
remains the proposal ID even after the vote ends. The eventual outcome
is a separate result. If the identifier requires a receipt, explain why
it is unavailable until that receipt exists. Never invent an ID.

Copying a variable preserves the task reference. Arithmetic on the ID
produces an ordinary number. A plain 42 can never reconstruct the
reference. Two governors can each have proposal 42.

The original box and a script waiting for the task share the same
observation in that scope. Waiting again creates no duplicate watcher
or progress box. Stopping observation or reaching a display time limit
does not cancel the underlying task. A child fork's simulated progress
must never change a live box.

Keep the identity of the task separate from the box ID and its
display state. A proposal box can end when the proposal passes and needs
queueing. The queue command can have its own box and wait for execution
to become possible. Both stages can carry the same numeric proposal ID.
Define each stage's success in the protocol, independently of whether
any host displays a box.

### Selecting a transfer in a source transaction

Keep selection available through the existing `@bridges:status` and
`bridges:claim` interfaces. Use the same selection for a direct `exec`,
an executed proposal and a bridge command, including in a later run
when the source receipt is available. No additional helper is needed.

Reuse the [source receipt checks](../../../modules/bridges/src/utils/receipts.ts)
and the module's recognition rules. If the receipt identifies one
transfer or one group the adapter can follow as a unit, the hash is
enough. For multiple independent transfers require an occurrence.

Both interfaces take the source hash followed by an optional zero-based
transfer index. In the helper, declare `adapter` and `fromChain` as
optional [named-only arguments](../../../packages/sdk/src/utils/namedArgs.ts).
The command uses `--using` and `--from-chain` for the same choices.

```evml
set $status @bridges:status($txHash 1)
set $status @bridges:status($txHash 1 adapter:CCTPv2 fromChain:mainnet)
# Once claimable, on the destination chain
bridges:claim $txHash 1 --using CCTPv2 --from-chain mainnet
```

Follow [EVML event capture](../../../packages/sdk/src/utils/events.ts)
numbering. Count matching transfers from zero in receipt order after
adapter selection, skipping unrelated logs. With an ambiguous
hash alone, status stays `unknown` and claim refuses to choose. Reject an
explicit occurrence outside the available range in both interfaces.
Keep the selected transfer's identity when following or claiming it,
even when its plain transaction hash is shared with another transfer.

Recognition and lookup reuse the same task in the current scope. Neither
opens an additional box or starts a watcher. An explicit `wait for` shows
the task's progress. For CCTP this still stops at claimable.

### Resuming a task in another run

A protocol helper can recover a task reference from a persistent identifier
and the context needed to interpret it. A new run can follow the task on a
different computer. It needs no stored box, local watcher or original script.

```evml
load safe
switch mainnet
set $proposal @safe:proposal($safe $safeTxHash)
wait for $proposal
```

Bind the chain at lookup. Include the protocol, contract, identifier and
stage in the lookup where applicable. A Safe transaction hash identifies
the proposal. A transaction hash from the chain identifies a submission.
Recover the Safe nonce and enough history to check execution or replacement.
For CoW, recover the original order terms needed to check the fill. If the
evidence is incomplete, report what is unknown. A failed lookup never
authorizes a retry of the original action.

Recovery is read-only. Never replay a command, prompt for a signature or
resubmit a request. Only recover tasks with a durable identity and
sufficient evidence. A simulated task in a discarded fork supplies no live
evidence.

Looking up or inspecting a recovered task opens no console box and starts
no background watcher. `wait for` shows the task's box, including when the
task has already ended. Show the observed state without inventing progress
for the time between runs. Commands that start tasks keep their existing
automatic reporting.

In a fork, `sim:trigger` updates the task's box if one is already visible
in that scope. For a recovered task without a box, a trigger may show a
simulated box to report a change such as a fill or a new confirmation.
It need not open one for every trigger. A subsequent `wait for` reuses
that box and any existing observer in the same scope. There is no separate
`watch` command.

### Task boxes in editor hovers

Hovering over a variable that holds a task reference shows its plain
value when available and the task's box. Hovering over the command that
started the task shows the box alongside its documentation, even when
the script omitted `=>`. Before execution, keep the usual documentation.
Reuse the console's [EntryCard](../../../packages/editor/src/console/EntryCard.tsx)
so progress, failures and simulation labels agree across both views.

When a command runs more than once, show one box at a time with previous
and next controls and a position such as `3 of 10`. Order executions by
when they started. Omit the controls for a single execution. Open on the
most recent execution and keep the selected box in view while the hover
is open. New iterations update the count without moving the selection.

| Task in the selected run | What the hover shows |
| --- | --- |
| Currently monitored | The live entry, updated by the existing observer |
| Recorded in a completed run | The last recorded state with its timestamp and execution mode |
| Recovered without a console entry in an active run | A temporary card from a read-only observation |

Associate the command occurrence and variable binding with the task in
the matching run, script revision and execution scope. A variable can be
reassigned, and a fork can give the same task a different outcome. If the
editor cannot identify the correct occurrence, keep the ordinary hover.
Never infer task identity from a variable name or its plain value alone.

Hovering never runs a command, opens a permanent console entry, starts a
persistent watcher or keeps a run alive. Reuse an available observation.
Discard late hover responses when the target changes. Keep historical
entries as recorded, even if the task has progressed since the run ended.

### Waiting and triggering

Keep `wait <duration>` for elapsed time. Use `wait for <reference>` for a
task. The connector selects the meaning before unwrapping any plain value.
Reject `wait for 42` because it lacks a task reference. Reject a bare
task reference in the duration position and suggest `wait for $proposal`
so a numeric ID cannot accidentally become a delay.

| Command | When the next line runs |
| --- | --- |
| `wait 30s` or `wait $duration` | After the duration has elapsed |
| `wait for $order` | After successful fulfillment of this order |
| `sim:trigger $order fill --received 0.05e18` | After the simulated fill has settled and its effects are visible |
| `sim:trigger $proposal confirm --as $alice` | After Alice's simulated confirmation, even if the proposal is still pending |

Keep numeric variables as durations. The protocol defines the completion
condition for a task. For CCTP, wait until the transfer is claimable.
The user still calls `bridges:claim`. Keep `loop until` for arbitrary
predicates. Neither task waits nor triggers belong inside atomic batches.

In live execution, `wait for` observes the real outcome and refreshes the
relevant chain view before continuing. In simulation, a wait on a pending
task uses the module's default successful scenario when feasible.
Respect existing progress, prerequisites, deadlines and terminal outcomes.
A repeated wait never performs the task twice. In preparation, a
simulated outcome can support a conditional preview. Never return dependent
calldata as unconditionally executable from an action list that cannot
represent the dependency. Re-evaluate dependent steps against the live result.

`sim:trigger` is available only in explicit simulation. The task's
module declares its supported events, options and handlers. Use those
declarations for validation, completion and dispatch. Wait for the selected
event's effects, including receipt processing, before continuing. A trigger
can leave the task pending. It never implicitly runs the next event.

For CoW, use the same solver for a default fill at the limit and a chosen
fill. A sell fixes the input and accepts `--received`. A buy fixes the
output and accepts `--spent`. Adjust solver funding and clearing prices,
preserve the signed terms and verify settlement. Reject incompatible
options and fills outside the limit. A failed settlement cannot count as
a fill.

### Reading a CoW order

Use one helper, `@cow:order`, imported as `@order`. It returns a snapshot
of the status and result from the same observation. Calling it never
waits for settlement. The reference stays usable for subsequent reads.

```evml
load cow [@order]
cow:sell 100e18 $dai to $weth --min 0.04e18 => [$order]
set [$status $result] @order($order)
wait for $order => [$spent $received]
```

Proposed result shape for spot orders: `[spent received]` in base units
for both buys and sells. Return an empty result until a fill is verified.
An earlier snapshot stays unchanged after a wait. With a strict wait the
script can destructure the amounts directly. Otherwise check the status
before unpacking the result.

### Capturing results and handling failures

| Source | Success | Required failure | Optional failure |
| --- | --- | --- | --- |
| Command | `=> [slots]` | `=!>` | `=?!>` |
| Contract call | `-> [slots]` | `-!>` | `-?!>` |

Replace the unreleased refusal arrows `-/>` and `-?/>` directly with
`=!>` and `=?!>`. Preserve refusal matching and the existing event and
transaction hash captures. The command declares its outputs independently
of any underlying contract's ABI.

Report a background failure in the original task and run summary. Allow
independent work to continue. A strict `wait for` stops the script on failure.
Use `=>` to bind the successful result without a separate status check.
Keep `set` unchanged. Allow ordinary result captures for task waits
outside smart blocks. Duration waits still produce no result.

`wait for` observes an existing task. It dispatches no user
transaction of its own. Declare failures such as `Expired`, `Cancelled`
and `Timeout` on `wait for` and use the command refusal captures. Keep
`-!>` and `-?!>` exclusively for on-chain reverts.

```evml
sim:fork (
  cow:sell 100e18 $dai to $weth --min 0.04e18 => [$order]
  sim:trigger $order expire
  wait for $order => [_ $received] =?!> Expired $expired
  if $expired (
    print "Order expired"
  ) else (
    print $received
  )
)
```

On success, bind the result and set `$expired` to false. On expiry, set
it to true and make the success slots unavailable, even if a name held
a value from a previous iteration. Other failures propagate. To assert
expiry in a test, write `wait for $order =!> Expired`. This fails if the
order succeeds or the refusal has a different cause.

A timeout ends one wait. The task can still succeed later. An
unavailable observer gives no evidence that a task failed or that
resubmitting is safe. Cancelling the script must never be caught as a
protocol cancellation.

## Atomic batches and proposals

Collect the actions of child tasks at the existing [block collection](../../../packages/sdk/src/utils/block.ts)
boundary. Preserve sender, chain, transaction option and receipt checks.
An ordinary batch needs fixed calls before signing. Resolve a command's
preparation-time reads against the state at its position in the batch.
A decision that must be made on-chain still needs a supported live
expression. Never split the batch into separate sends.

### Reading the state after earlier calls

For example, assume the resolver for `example.eth` is A.

```evml
batch (
  ens:set-resolver example.eth $resolverB
  ens:set-text example.eth url "https://example.com"
)
```

The [text command](../../../modules/ens/src/commands/set-text.ts) looks
up the resolver to choose the destination of its call. In a local Revm
fixture the current batch succeeded but wrote to A. Preparing the second
call after simulating the first selected B. Rebuilding the atomic batch
with that destination wrote only to B. The same rule must work if an
arbitrary `exec` changes the registry.

Keep each command occurrence's outputs and encoded actions as the
interpreter advances. Two identical
commands in a loop are separate occurrences. Never rerun command bodies,
wallet prompts or external requests to answer a later read.

On the first dependent read, start a disposable view at batch entry.
Apply the collected calls in order, preserving the execution account,
call route, value and enclosing context. Remember how many calls the
view includes. Reuse it for reads at that position. Where the route and
backend support resuming the transaction, apply only the newly collected
calls at the next dependent read. One command can emit several
calls or none. Keep the latest view and checkpoints needed for rollback.
There is no need to copy the entire fork after every command.

Reuse requires the same prefix and transaction context, including
transaction-local state. Restore the matching position on rollback.
If the wrapper or earlier inputs change, invalidate affected results.
Where the backend cannot resume faithfully, replay the encoded prefix
from a valid checkpoint only if that reproduces the required state.

The [batch comparison](../../evml/execution-design-audit.md#a-reading-an-unfinished-batch)
found that separate Frames calls on both Revm and EthereumJS lost
transient state and changed the transaction origin. A checkpoint alone
cannot support this optimization. Appending a call can even change
which Safe executor handles earlier calls. If the suffix could affect
an earlier read, check that read at its boundary in the final wrapper
from entry. Refuse an inconsistent or unverifiable dependency before
signing. Never rebuild a command by repeating its external effects.

Read at the boundary before the next call. Finishing a shortened batch
can run wrapper cleanup or change the execution context. Where that
affects the answer, use a backend capable of inspecting the intermediate
state or report the unsupported read. Never substitute the entry state.
Keep trials private. Discard provisional effects, logs, fees, nonces
and task updates before processing the complete batch once from entry.
In a proposal this view belongs to the proposed execution alone.

Keep each child's outcome linked to the enclosing transaction. For
[Aragon OSx](../../../modules/aragonosx/src/commands/propose.ts), the same
submission can create a proposal and execute it immediately. Only advance
the children whose execution the receipt confirms. Preserve per-call
failure handling when the proposal allows some calls to fail.

A closed batch enters the pending sequence as one unit. Inside an ordinary
batch, allow plain helpers declared `batchable: false`, such as `@balance`,
only in the consecutive `set` commands at the beginning of the batch.
The current command and every preceding command in the batch must be
`set`. The first other command closes this allowance before evaluating
its arguments, even if it emits no actions. A nested block cannot reopen it.

```evml
batch (
  set $owner @me
  set $openingBalance @balance($token $owner)
  exec $token "transfer(address,uint256)" $alice $openingBalance
)
```

The value is fixed at preparation and includes the effects of earlier
transactions visible at batch entry. It can also be captured before the
batch. For a balance that must be current at execution, use `@balance!`
in a smart batch.

This restriction applies to helper invocations in the script. Commands
still read the projected effects of earlier calls through
`module.getClient()`. Preserve the existing rules for smart batches,
inline reads, wallet requests and control flow. Enforce the same rules
during simulation.

```evml
safe:propose $safe !(
  token:transfer 100 $token to $alice
  set $remaining! @balance!($token @sender)
  token:transfer $remaining! $token to $bob
)
```

The balance is read after the first transfer when the Safe executes.
Outside the proposal, neither transfer affects the balance just because
someone proposed it. Process only what the submitting action actually
does. Apply the same rule to scheduling, cancellation and proposals that
can execute immediately. Use receipt evidence for conditional execution.

### Automatic approvals

Apply the following rules in the [SDK approval helper](../../../packages/sdk/src/onchain/approvals.ts)
when a call consumes an ERC-20 allowance as it executes.

| Context | How to approve a spend |
| --- | --- |
| Standalone command | Read the allowance through `module.getClient()`. During preparation this includes earlier complete transactions. Skip approval when sufficient, otherwise approve the amount required. |
| Ordinary atomic batch | Use the same allowance check against the projected state after earlier calls. Skip approval when sufficient, otherwise approve the amount required. |
| Smart batch | Capture the required amount once. Test the allowance on-chain at the spending step. Approve only when insufficient and use the same amount for the spend. |

Keep explicit exact-allowance requests and `--no-approve` intact. Use the
allowance at the spending step to decide whether a token needs a zero
reset before replacement. Show the approvals in transaction review.
In an ordinary batch this decision is fixed at preparation. A subsequent
external spend can still exhaust the allowance before execution. Use
a smart batch when the decision must reflect the allowance at execution.

### Allowance reservations for deferred spending

An order or schedule can leave the allowance untouched at registration.
Projection sees the allowance on the contract. The SDK also needs to
know how much of it pending tasks may still spend.

Let a task declare its remaining, bounded ERC-20 spending requirement.
The SDK sums these requirements by chain, owner, token and spender in
the current execution scope. Each task contributes once, even when
several references or receipt events identify it. Keep the reservation
on the task. It neither changes the value returned by `allowance` nor
predicts a token transfer.

For example, two open CoW orders selling 100 and 200 DAI through the
same relayer require 300 DAI of allowance. If the relayer already has
250, the automatic approval targets 300. If it has 400, a standalone
command needs no approval. Do not add the existing allowance to the
required amount. For an immediate spend sharing this key, include the
outstanding reservations when calculating how much the spend needs
to leave available.

`--no-approve` skips the current command's approval and any related
zero reset. A successfully registered task still reserves its full
outstanding amount. For example, with 100 DAI already approved, a
100 DAI order using `--no-approve true` sends no approval. If that order
remains open, a subsequent 200 DAI order with automatic approvals
enabled requests 300 DAI for the shared relayer. Show that full amount
in the second command's review.

Use the [Safe TWAP accounting](../../../modules/cow/src/twap/safe.ts)
as a migration case. Keep Safe setup in CoW. Apply the same SDK rule to
[spot orders](../../../modules/cow/src/order/place.ts) and a Superfluid
[scheduled start amount](../../../modules/superfluid/src/commands/schedule-flow.ts).
Operator permissions and open-ended spending limits have different
semantics. Never infer an unlimited allowance from a reservation.

Use the task's execution scope and outcome. Include earlier registrations
while constructing the same batch. A proposed batch creates no active
orders in the parent until execution. Discard a failed registration's
reservation. Reduce a reservation as spending is confirmed and release
the remainder on confirmed cancellation or expiry. A wait timeout alone
changes nothing. Releasing a reservation issues no on-chain approval.
Child forks inherit reservations and change them locally.

### One amount keyword

Keep the single spelling `max`. The command defines what is maximized and
the enclosing block determines when a read may happen. A separate live
spelling would repeat the choice already made by the smart block.

| Context | Meaning of `giveth:stake max` |
| --- | --- |
| Between transactions | Read the sender's available GIV, including earlier complete transactions, and encode that amount |
| Ordinary batch | Read the projected GIV balance after all preceding calls and encode that amount at preparation |
| Smart batch | Read the sender's GIV at the staking step, then use that same amount for approval and staking |

```evml
safe:propose $safe !(
  token:transfer 100 $giv to $alice
  giveth:stake max
)
```

Suppose the Safe holds 150 GIV at preparation and receives another 20
before execution. The smart block above stakes 70 GIV. With an ordinary
`(...)` block the command sees the earlier transfer during preparation,
encodes 50 GIV and leaves the additional 20 in the Safe. Both forms
allow `max`. The command resolves it internally, so the restriction on
explicit plain non-batchable helpers still applies.

Use the protocol's native maximum sentinel when available, including in an
ordinary batch. The pool can resolve a withdrawal itself. Check dependent
operations separately. For Aave and Compound repayments keep the existing
finite approval based on projected debt plus a buffer outside smart blocks.
If the projection cannot be reproduced, report the unsupported read.
Within a smart block snapshot the execution-time
debt for both operations. Never infer an unlimited approval from a maximum
repayment. Preserve restrictions on repaying on behalf of another account.

Where `max` needs a live calculation that cannot be expressed on-chain,
reject it in a smart block and explain why. Never fall back to a prepared
number in a smart block. Do not implicitly change account or block type.

### Giveth lock and unstake

Both use the same available stake. The [GIVpower ABI](../../../modules/giveth/src/abis.ts)
exposes the aggregate through `userLocks(account)`. Only the per-round
breakdown needs direct storage reads. At Gnosis block 50087705 and Optimism
block 161602211 the getter matched the stored total for a nonzero lock
on each network. These checks cover the two deployments only.

We propose exposing the live calculation through
`@giveth:lockable!` and sharing it with both commands, passing the effective
sender explicitly. Read gGIV `balanceOf` on Gnosis or `depositTokenBalance`
on Optimism. Subtract the locked total, flooring at zero. Snapshot the result
once and skip the operation at zero. Expired locks still count until an
unlock executes. Keep the time-aware `@giveth:unstakable` semantics separate.
Test a partial lock, expiry without unlock, an earlier unlock in the same
batch, and a fully locked position.

### Live command outputs

A command can bind a value it computes on-chain directly to a
`=> [$variable!]`. Apply the same snapshot and scope rules as
`set $variable! …`. Subsequent steps see the assigned value even if the
inputs later change. The binding ends with its smart block or narrower
scope. A live output must never become a guessed preparation-time value.
Keep ordinary bindings for fixed results and `-> [$result!]` for values
returned by contract calls.

Share assignment logic with `set` in the SDK. Preserve the output
slot's live marker when resolving it. Keep restrictions on build-time
side effects in runtime branches, and check scope in both analysis and
execution.

### CoW TWAP proposal for review

For smart Safe orders, snapshot the sell balance at registration, divide
by the part count rounding down, reject a zero part and leave the remainder
in the Safe. Construct the schedule bytes at execution with the existing
smart ABI encoder. Retain the Safe's setup, bounded approval accounting,
schedule checks and the fixed choice of handler, salt and receiver. Do not
count the same funds twice across orders. Registration leaves the tokens
in the Safe until settlement.

Start with explicit offline registration and a minimum output per unit
of input that scales with the live amount. A fixed total minimum alone
could weaken the effective rate if the balance grows. A quote for a guessed
amount cannot authorize a different quantity. Preserve the existing fixed
amount path. Verify the registration event against the expected contract,
Safe, handler, salt and schedule before publishing the actual order hash
and starting the watcher. A proposal alone has no registration receipt.

In `cow:twap max … => [$order!]`, compute the live hash from the same parameters
used to register the order. The smart block can use `$order!` immediately.
Afterward the verified event provides the confirmed reference. Keep the
ordinary `$order` output for fixed orders. Test a balance change between
proposal and registration. Consume the live hash in a later step, compare
it with the hash derived from the event, and check that the binding cannot
escape its scope.

## Command output migration

Move the positional output variable to `=> [slots]` after the arguments,
options and block. Preserve each output's type, availability and meaning.
Keep `set`, loop variables, event captures, transaction hashes and contract
return captures unchanged. Examples show the new spelling.

```evml
sign "hello" => [$signature]
contracts:deploy $bytecode => [$contract]
ens:create-resolver => [$resolver]
safe:propose-offline $safe (
  token:transfer 100 $token to $recipient
) => [$unsigned]
safe:confirm-offline $safe $unsigned => [$signed]
```

### Existing outputs

The audit compares command definitions and module flags with the
`v0.11.0` and `v0.11.1` tags. Five commands shipped outside experimental
mode. Accept their old positional form with a deprecation warning and
show the new spelling in completions and examples. Refuse a line that
specifies both output forms.

| Released command | Output |
| --- | --- |
| `sign` | Signature bytes, for both message and typed data |
| `contracts:deploy` | Predicted contract address |
| `aragonos:new-dao` | Predicted DAO address |
| `aragonos:new-token` | Predicted token address |
| `aragonos:install` | Predicted app proxy address |

Change the following 15 directly, without a deprecation period. Six
shipped only in experimental modules. Nine were absent from both tags.

| Command | Output | Earlier availability |
| --- | --- | --- |
| `aragonosx:install` | Predicted plugin address | Experimental |
| `aragonosx:new-dao` | Predicted DAO address | Experimental |
| `governor:propose` | Numeric proposal ID | Experimental |
| `governor:timelock-schedule` | Operation ID (bytes32) | Experimental |
| `proxies:clone` | Predicted clone address | Experimental |
| `superfluid:create-pool` | Predicted pool address | Experimental |
| `ens:create-resolver` | Predicted resolver address | Unreleased |
| `cow:twap` | Order hash (bytes32) | Unreleased |
| `safe:propose-offline` | Unsigned JSON | Unreleased |
| `safe:confirm-offline` | Signed JSON | Unreleased |
| `circom:prove` | Proof JSON with public signals | Unreleased |
| `noir:prove` | Proof JSON with public inputs and oracle | Unreleased |
| `semaphore:create-group` | Numeric group ID | Unreleased |
| `semaphore:identity` | Public identity commitment | Unreleased |
| `semaphore:prove` | Proof JSON | Unreleased |

Keep both Governor captures optional. Test variable-valued inputs in
the first position, especially for variadic commands. Never silently
reinterpret an old output variable as a different transaction input.
Check both forms of `sign`, deployment from bytecode and by mirroring,
and captures following a closing block. Update examples and fixtures
with their commands.

### Additional output candidates for review

These are additions, independent of the positional syntax migration.
Existing invocations without a capture continue to work.

| Commands | Proposed output |
| --- | --- |
| `safe:new`, `safe:install-delay`, `safe:install-roles`, `safe:install-scope-guard` | Predicted Safe, module or guard address |
| `eez:deploy-proxy` | Proxy address, including an existing deployment |
| `cow:buy`, `cow:sell` | Order |
| `bridges:bridge` | Transfer |
| `safe:propose`, `aragonosx:propose` | Proposal |
| `governor:queue` | Queued proposal |
| `acl:schedule`, `acl:begin-default-admin-transfer`, `acl:change-default-admin-delay` | Scheduled operation, admin transfer or delay change |
| `vault:request-deposit`, `vault:request-redeem` | Deposit or redemption request |

For the default modules, task waits capture the successful result as
described above. Further candidates are a vote from `aragonos:forward`
when the forwarder starts one, and a lock reference or unlock date from
`giveth:lock`. Specify availability on each execution path before adding
either output.

## Implicit reads and migration

Commands use the projected view when selecting calls, recipients,
thresholds, permissions or amounts internally. When a value must remain
current through execution, prefer a protocol-native
operation, then a live expression where supported. Otherwise accept an
explicit input or check the fixed assumption on-chain before using it.
Reject the affected combination if no faithful route exists. Document
these rules in AGENTS.md and the module guide.

- Use the CFA forwarder's setters for ordinary and operator streams where
  supported. Preserve custom user data, which the setters cannot carry.
- Centralize approval handling in the SDK. Two spends cannot both count
  the same initial allowance. Preserve exact spending bounds, token reset
  requirements and explicit opt-outs. Preserve Safe review and authorization.
- Cover ENS resolver changes, Giveth claim selection, Safe thresholds and
  list predecessors, Aragon permission creation, proxy administration and
  deployment predictions. Keep swap and bridge bounds and the Compound
  withdrawal check at execution.
- Retire manual predictions as equivalent behavior is verified. Never add
  a ledger delta or reserved nonce to a fork that already includes it.
  Keep simulated service state separate from chain state.

## Implementation decisions

The [execution design audit](../../evml/execution-design-audit.md) records
the backend probes, effect policy, diagnostics and migration order.
Keep command results by occurrence. Start with complete transactions,
then enable inspection and resumption of open batches independently
for each verified execution route.

Check authority at each wallet request, service write or live dispatch,
including effects inside immediate task work. Keep ordinary inputs and
local calculations available during preparation. Replaying a transaction
cannot repeat those requests or grant authority to send. Preserve both
the responsible action and the dependent read in typed failures across
the worker boundary. An optional fallback cannot clear a failed projection.

Keep the public action-list API and existing execution and simulation
entry points. Load the registered sim provider only on demand. Prefer the
existing local Revm backend for implicit projection. Refuse an unavailable
backend at the dependent read. An explicit historical fork that conflicts
with inherited changes should fail clearly. Do not silently drop history.
Use snapshot/restore or isolated reconstruction from the pinned base and
recorded effects when equivalent. Restore or invalidate the cached
position together with the state it describes.

For implicit projection, require an established atomic route, such as a
supported existing delegation or a route supplied by the host. A wallet
that chooses a route only at dispatch can still receive the original batch.
If a later preparation read needs that batch, explain the unavailable
route. Only explicit simulation may install a hypothetical delegation.
Until dependencies can be proved independent, an earlier unhandled failure
on any chain blocks later projected reads. Keep clock changes local to the
chain that executed the wait, matching current fork behavior.

Keep the grammar and completion spelling for `max` unchanged. Update guidance and
tests for commands that currently predict amounts inside ordinary batches,
including Giveth and CoW TWAP. Keep the existing smart behavior of stake,
unwrap and vault reads. Cover every amount keyword in the module audit.

External module loading, a new permission system, serialization of running
tasks and performance shortcuts are outside this work.

## Acceptance checks

- Run the [two-call fixture](../../evml/execution-design-audit.md#differential-test)
  on Revm and EthereumJS. Require the second call to return transient
  value 42, persistent value 7, the wrapper as `msg.sender` and the
  original EOA as `tx.origin`. Overwrite 42 in a nested frame and revert
  it. Expect 42 again. Check storage ownership under `DELEGATECALL` and
  isolation under `CALL`. Start another transaction in the same block
  from a different sender and expect transient zero and the new origin.
- Compare a real wrapper with the same calls on a resumable backend.
  Check transient storage, caller, origin, warm slots after rollback,
  gas, refunds and a suffix that changes the Safe executor. Inspect
  twice at the same boundary and verify that the transaction is unchanged.
- Prepare an EEZ faucet call with a mock key and transport. Assert zero
  transaction preparation, signing and submission requests. Keep quote
  requests separate from order placement even when both use HTTP POST.
- Inject a missing capability into an optional read. Check the original
  action, dependent read and cause survive a worker round trip and that
  no later action is dispatched. Compare with an answered optional view
  that reverts and legitimately uses a fallback.
- Prepare a transfer with `task.send`. Check the action list stays the
  same and execution dispatches it once. Project a read after an earlier
  `ask` or `work` and check that neither the request nor its box repeats.
  Keep execution-time decisions live in a smart batch.
- Change an ENS resolver from A to B and set text in one ordinary batch.
  Inspect the prepared target, execute the entire batch and check that
  only B was written. Repeat with `exec` and inside a proposal. Check
  that the preview publishes no receipts or task progress, that a later
  revert rolls back both calls and that proposing alone changes neither
  resolver. Fail a dependent read if the prefix cannot be reproduced.
- Count command evaluations and provisional calls separately. On a
  resumable backend, read after each new call, then read twice without
  adding a call. Expect one evaluation per command occurrence and one
  provisional execution per call. Check a repeated identical deposit
  spends twice and a discarded branch contributes no cached effects.
- Fail a simulated CoW settlement after placement. Check the original
  order survives and no fill result is published. On a successful fill,
  wait twice and check the solver executed once.
- Declare deferred task steps without touching a fork. Reject an out-of-scope
  snapshot, a forward reference, an incompatible ABI argument and an
  unsupported operation before any write.
- Credit the same recipient twice. The second credit sees the first.
  Reuse one expression before and after each write and check that only
  the snapshots retain their earlier values. Repeat in a child fork.
- Count `task.compute` callback evaluations during construction, in a
  skipped branch, for two uses in one step and through a snapshot shared
  by two steps. Expect zero, zero, one and one respectively.
- Run `task.forEach` with an empty list and an oversized list. Neither
  may write. Reject an oversized CCTP threshold before generating attesters.
  In a separate loop fixture, repeat an address. The second `task.when`
  sees the first enablement and skips the duplicate transaction.
- Prepare a CCTP claim with one of three attesters already enabled.
  Check two enablement transactions, one preparation step reaching 3/3
  and a distinct claim step in the same box. Fail the second enablement
  and check the preparation step names the failing address and reason.
- Fail a calculation after a fork write. Check that the task and fork
  both roll back. Change the CCTP threshold and retry. Check the nonce
  stays the same and the attester count changes. Cancel while signing
  locally and check that a late signature cannot enable an attester or
  send the claim.
- Make Safe's approval readback fail and check that no storage edit or
  simulated confirmation survives. Propose a CCTP claim and check that
  only its later execution with the matching event consumes the transfer.
- Load Bridges and initiate a transfer through `exec` with suggestions
  disabled. Check one pending task, no delivery on chain switch and no
  duplicate after processing the same receipt twice. Repeat through the
  bridge command and check that its task receives the event. Ignore the
  same event signature from an unrelated emitter.
- Put two independent CCTP burns in one transaction. Preserve both tasks
  and reject a claim by hash alone. Preserve the native adapter's grouped
  Arbitrum deposit lookup when it can account for all tickets.
- Check that `@bridges:status($tx adapter:CCTPv2)` works without an
  index and that `@bridges:status($tx CCTPv2 mainnet)` is rejected.
  Check that status and claim select the same transfer with index 1.
- Interleave unrelated logs with the two burns. Keep the existing
  `unknown` status for an ambiguous hash and reject occurrence 2.
  Look up occurrence 1 twice and check no extra box opens. When it
  becomes claimable, claim it and check the first burn remains pending.
  Repeat the lookup in a fresh run with the same source receipt.
- On Revm and EthereumJS, compare a native transfer with the equivalent
  `frames:tx` under `suggest: true`. Check the recipient delta and a
  single gas charge. Emit a bridge event inside a frame and look up its
  transfer by the enclosing transaction hash.
- Fail a Frames post-verification check after a transfer and a bridge
  event. Keep one receipt and the surviving validation and fee effects.
  Check no transfer suggestion or delivery survives the body rollback.
  Reject validation before inclusion and check that no receipt appears.
- Pin at block N. Execute different transactions on the fork and upstream
  at N+1. Check both hashes, their receipts, block membership and filtered
  logs spanning the pin. Only the fork transaction is visible at N+1.
  Repeat after switching chains and returning.
- Send two transactions emitting one log each. By default they occupy
  separate blocks. Under explicit composition they share a header and
  their log indices are 0 and 1. Retry a cold read and verify no duplicates.
- With sender nonce 7, reject 6 and 8 without advancing state. Accept 7,
  then reject its replay. Repeat with signed bytes and an impersonated
  sender. Verify that other accounts and chains retain their own nonces.
- In a child fork, set the sender nonce to 7, deploy with `--nonce 7`
  and verify the CREATE address and next nonce 8. Leaving the child
  restores the parent's nonce. Keep the structural prediction test
  independent of simulated inclusion.
- Send the entire native balance with a gas limit and no fee fields.
  Repeat with one wei too much and with explicit fees the sender cannot
  afford. Both failures leave state and history intact. Fund the account
  explicitly, retry and check that value and gas are charged once.
  Repeat with an impersonated sender and a signed transaction.
- Give a sender exactly the transfer value plus the cost of 21,000 gas
  at the effective price. A plain transfer using 21,000 gas must succeed
  with a 100,000 gas limit and a higher fee cap. Repeat one wei short
  and verify that neither account changes and no receipt is published.
- Catch a mined revert after a contract writes storage and emits a log.
  Check for a failed receipt, one nonce increment, the applicable fee and
  no persisted write, value transfer or log. Verify the next deployment
  uses the incremented nonce. Repeat inside a child and discard the child.
- Reject a transaction before inclusion and discard a reverting trial.
  Both leave the head, clock, nonce, balance and history unchanged.
  Include a backend that throws after mining a failed receipt and verify
  that processing the error cannot count it twice.
- Commit an inner checkpoint, then discard the enclosing fork. A saved
  child hash resolves to nothing in the parent and the parent's earlier
  receipts remain readable. Repeat after cancellation and a failed trial.
- Check that a wait followed by a read and a transaction exposes the
  advanced clock, records only the transaction and preserves earlier
  headers. Compare contract `NUMBER` and `TIMESTAMP` with the receipt's block.
- Repeat on chains with 12-second and 250 ms intervals. Compare separate
  and composed transactions near a permit deadline and a CoW order expiry.
  Roll back a child after three 250 ms blocks and check that its elapsed
  time does not affect the parent's next block.
- When viem omits `blockTime` or supplies an invalid value, check that each
  ordinary block advances time by one second. Verify that interval selection
  makes no RPC requests with or without metadata.
- Simulate two independent top-level forks with different backends.
  Check that no enclosing EVM fork starts, the second fork cannot see
  the first fork's writes and ordinary variable assignments survive.
- Change backends after a read of a pinned base and check the same block.
  Repeat after a transfer and after a clock change. In both modified cases
  reject a different backend before running the child, and check that a
  child without an override inherits the modified state.
- Call `.simulate()` on a script that transfers to Alice, transfers to Bob
  inside `sim:fork`, then transfers to Carol. Check that the child sees
  Alice's transfer, the root sees only Alice's and Carol's transfers, and
  no live send occurs. Repeat with an imported alias for `fork`. Check
  diagnostics against the original source lines.
- Run two sibling forks and one nested fork with different final balances
  for the same recipient. Compare direct and worker results. Check the
  tree, action order, gas and suggestions in each scope. Make tracing
  unavailable in one sibling and check the other's suggestions survive.
- Send to the same address on Ethereum, Gnosis and Ethereum again.
  Check global send order, two Ethereum receipts and one Gnosis receipt.
  Verify each chain's balance assertions against its own final state.
  Disable tracing on Gnosis only and retain the Ethereum suggestions.
  Disable suggestions altogether and check gas totals are unchanged.
- Check a CoW fill with separate user, manager and solver addresses.
  Sum their gas and fees against the chain's receipts. Repeat with fees
  disabled. Have one account pay for its own transfer and use a sponsor
  for a Frames transaction. Check the sponsor's net charge after refunds
  and that only the first transfer affects the user's gas allowance.
- Have the same owner approve a token and simulate an off-chain signature.
  Keep both receipts and count only the approval toward the live estimate.
  Check that an actual Safe pre-signature still counts.
- End a simulation after placing an order and sending a bridge transfer.
  Expect success, two pending tasks, no warning and no settlement or
  delivery. Repeat with a CCTP transfer that reached claimable. Preserve
  that state without claiming. Check that the fork box and programmatic
  result agree on a failed strict wait and a handled expiry.
- Two prepared Semaphore group creations produce successive IDs. An
  arbitrary earlier `exec` changes the next plain read. A script doing
  no dependent read needs no backend. Repeated and concurrent reads apply
  each action once. A failed action never yields an old balance as success.
- With automatic approvals disabled and sufficient allowance, deposit
  80 in the one-to-one vault fixture and redeem `max`. Check the encoded
  redemption for both initial balances above. Repeat with a direct
  `exec` credit and verify the source chain remains unchanged.
- Spend 80 twice with initial allowance 100. Check one approval for 80
  before the second spend in standalone, ordinary and smart execution.
  Start with 160 and check neither spend issues an approval. Repeat with
  a reset-required token and `--no-approve`. Count resets separately.
  Reduce the allowance from 160 to 100 after preparing the batch. Check
  the ordinary calls remain fixed and the smart batch adapts.
- Register two deferred spends of 100 and 200 against allowance 250.
  Check an approval for 300, unchanged allowance reads before execution
  and no double counting on repeated lookup. Change each key field in
  turn to verify isolation. Settle the first order in a child and cancel
  the second. Check that the parent still reserves 300. Repeat with a
  failed registration, an unexecuted proposal and a timed-out wait.
- Start with allowance 100. Place the 100 order with `--no-approve true`
  and check it emits neither a reset nor an approval. Check that the
  automatic 200 order then approves 300. Reverse the order of the
  commands and check that the opted-out command still emits neither
  call, even when the remaining allowance cannot cover both orders.
  If the opted-out registration fails, retain no reservation for it.
- A stake before a fork is visible once through both `balanceOf` and the
  Giveth helper. A child fork inherits its parent's writes and restores
  its account, chain, client, queues and caches on every exit. Check new
  and reassigned variables after the fork.
- Accept plain `@balance` in the first or any consecutive opening `set`
  of an ordinary batch and before the batch. Reject it in the first
  non-`set` command's arguments, in a `set` after `print` or a call, and
  inside a nested `if`. Check validation, interpretation and simulation
  agree. Verify a command's internal read still sees preceding calls.
- Prepare the Giveth example with 150 GIV and transfer 100 before
  `giveth:stake max`. Add 20 before execution. Verify the ordinary
  batch stakes 50 and the smart batch stakes 70. Repeat with the first
  transfer encoded by `exec` to catch stale or double-counted balances.
- Change the Safe balance between proposal and execution. The live transfer uses the actual
  remainder. A proposal alone changes no token balance. A failed atomic
  execution leaves no partial writes or consumed claims.
- Run allowance consumption, resolver replacement and repeated operator
  streams against real contract fixtures. Check the actual effects or a
  clear refusal before signing. Test native, compiled and unsupported
  `max` paths, including zero, a later change of balance and an ordinary
  batch that would otherwise count a balance twice.
- Check that a duration wait changes the next projected timestamp without sleeping,
  historical reads remain historical and post-signature checks see a nonce
  change. A missing backend must not prevent a purely structural run.
- Verify that projection performs no external writes or wallet requests,
  even on cancellation. Compare effects across supported backends and
  check explicit errors for missing capabilities.
- Give two governors proposal ID 42. Check that `wait for $proposal` follows
  the captured task and shares its box's observer. Verify that `wait 42`
  remains a duration and that `wait $proposal` and `wait for 42` are rejected.
- Recover a pending Safe proposal in a fresh run and check its eventual
  execution. Repeat with an already executed proposal, a replacement and
  incomplete history. Check for no box or watcher at lookup, one box on
  wait, no duplicate watchers, no wallet prompts and no service writes.
  In a fork, check that a trigger followed by a wait reuses any box the
  trigger opened and leaves the parent box unchanged.
- Hover over a captured variable, an alias and a command without a capture.
  Check that the live view shares its observer, a recovered task leaves
  the console untouched and a historical view makes no fresh request.
  Reassign the variable, switch fork scopes and edit the script. No hover
  should display a different binding's task or a stale revision's result.
- Run one command in a loop. Navigate to an earlier execution while the
  loop continues. Check that the selected box stays visible and its
  position and total count remain correct even if tasks finish out of order.
- Branch twice from one pending order. Fill it at a chosen amount in one
  child and expire it in the other. Check actual balances immediately after
  the fill, wait again without another settlement, and confirm the parent
  still has the pending order. Test strict, optional and required refusals,
  unmatched errors, stale result bindings, timeout followed by fulfillment,
  and a confirmation that leaves a Safe pending.
