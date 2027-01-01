# Execution design audit

Research for the [execution state design](../superpowers/specs/2027-01-01-execution-state-design.md),
2027-01-01. The interpreter and module probes used the working tree on
`next` at `d46a71633`. The VM comparison used the Frames worktree
`wip/revm-upstream` at `aad2edc05`. Its action simulation API is absent
from `next`. These are implementation decisions and regression fixtures.
The runtime still has the gaps described below.

## A. Reading an unfinished batch

**Cache each command's result. Resume EVM execution only when the backend
and the actual wrapper preserve the transaction at the read boundary.**
Support complete transactions first. Treat inspecting an open batch and
resuming one as two additional, separately tested abilities.

### Differential test

I installed two small contracts on a disposable local Anvil chain. The
wrapper calls the same target twice. The first call sets transient slot 0
to 42 and storage slot 0 to 7. The second returns both values, caller,
origin and two gas readings around the storage read. Anvil `eth_call` on
the wrapper was the reference. I repeated it through each backend, then
replaced the wrapper with two `sim.call` calls sharing one context and
an open checkpoint. Each row started from a clean backend on the same block.

| Execution | Transient | Stored | Caller | Origin | Gas between samples |
| --- | ---: | ---: | --- | --- | ---: |
| Anvil, whole wrapper | 42 | 7 | wrapper | EOA | 128 |
| Revm, whole wrapper | 42 | 7 | wrapper | EOA | 128 |
| EthereumJS, whole wrapper | 42 | 7 | wrapper | EOA | 128 |
| Revm, separate calls | 0 | 7 | wrapper | wrapper | 128 |
| EthereumJS, separate calls | 0 | 7 | wrapper | wrapper | 128 |
| Revm, undo first call before reading | 0 | 0 | wrapper | wrapper | 128 |
| EthereumJS, undo first call before reading | 0 | 0 | wrapper | wrapper | 2128 |
| Either backend, fresh read alone | 0 | 0 | wrapper | wrapper | 2128 |

The rollback rows wrap the entire first call in an extra host checkpoint
and revert that checkpoint. Revm's `isWarm(target)` stayed true after
rollback. EthereumJS returned false, matching the fresh control. The gas
samples include the surrounding instructions. Their 2,000 gas difference
exposes the warm slot even though both engines restored persistent storage.
This tests the adapters' host checkpoints. The result gives no evidence
of an upstream EVM bug. In this branch Revm's `frame_call` creates a fresh EVM and the
TypeScript adapter carries a separate warm map across calls. EthereumJS
uses separate top-level `runCall` invocations.

The comparison follows [EIP-1153](https://eips.ethereum.org/EIPS/eip-1153)
for contract-owned transient state and [EIP-2929](https://eips.ethereum.org/EIPS/eip-2929)
for reverting access sets. Also test original slot values, repeated writes
and refunds under [EIP-2200](https://eips.ethereum.org/EIPS/eip-2200)
before enabling resume. The probe did not measure those three.

<details>
<summary>Reproduce the VM comparison</summary>

Use chain 31337, a recent Cancun-capable Anvil and its first unlocked
account as the EOA. Install the following runtime bytes at `0x22…22`
and `0x33…33` respectively (20 repeated bytes) with `anvil_setCode`,
then `evm_mine`. Use that block for every fork. No funding, signatures,
public RPC or deployment transaction are needed.

```text
0x3615600e57602a5f5d60075f55005b5f5c5f525a6080525f546020525a60a052336040523260605260c05ff3
0x5f5f60015f5f7322222222222222222222222222222222222222225af15060c05f5f5f5f7322222222222222222222222222222222222222225af15060c05ff3
```

1. Call the wrapper with empty data from the EOA. Split the result into
   six 32-byte words. Subtract the last word from the fifth.
2. On `aad2edc05` use `createRevmBackend` or `createEthereumJSBackend`
   from `modules/sim/src/lib` with `{chainId: 31337, upstreamRpcUrl, blockNumber}`.
   Use `backend.simContext({from: eoa, to: wrapper, data: "0x"}, {report: {}})`
   in a Bun probe. Open `await sim.checkpoint()`. Each `sim.call` takes
   `{caller, to, data, value: 0n, gas: 1000000n, isStatic: false}`.
3. For the whole wrapper repeat step 1 via the context. For separate calls
   set `caller` to the wrapper, `to` to the target, and pass `0x01` then
   `0x`. For rollback, call `checkpoint()` then write, then `revert()`
   before the read. For the control, omit the write. Inspect `isWarm`
   before reading. Decode `returnData` as above. Close the outer checkpoint
   with `revert()` and discard the backend.

</details>

### Which results survive

- Keep outputs and actions by command occurrence, including loop iteration.
  Track how far a disposable view has executed by **call**, since a command
  can contribute zero or several calls. Serialize concurrent reads at the
  same position. Apply a new suffix once on a resumable route.
- Require the same run, branch, pinned state revision, chain, wrapper code
  and route, caller, origin, value, block and transaction environment,
  gas budget and ordered input prefix. A saved cursor is useful only with
  the matching machine state. Rollback restores both or invalidates both.
- Observe a read at the boundary before the next call. Isolate the read
  itself so it cannot change gas, warm slots, refunds, logs or state of
  the transaction being built. Test that reading twice changes nothing.
  Preserve the stack of enclosing calls, delegatecall storage context and
  gas forwarding. Closing a shortened transaction can run cleanup too early.
- With boundary inspection alone, replay encoded calls from a valid
  checkpoint to that boundary. This can cost quadratic VM work. Keep
  commands, prompts and service requests single-shot. Without a faithful
  boundary, refuse the dependent read. A script needing no such read can
  still encode the batch.
- Verify affected reads against the final wrapper from entry before relying
  on the prepared bytes. Compare the observed values at the same boundaries,
  including success or revert, when a suffix could change earlier execution.
  Reject a mismatch or an unverifiable dependency before signing. An outer
  success receipt alone misses the [ENS wrong-resolver case](../superpowers/specs/2027-01-01-execution-state-design.md#reading-the-state-after-earlier-calls).
  Discard trial effects. Publish only one actual outcome. For proposals,
  keep the hypothetical execution separate from submission.

The route matters even for identical earlier bytes. I called
[buildSafeTxContent](../../modules/safe/src/utils/safeTx.ts) with one
ordinary call, two copies and then a third call with `operation: 1`.
The envelope changed from direct call to delegatecall into MultiSendCallOnly,
then to a different MultiSend address. A Safe guard can also inspect the
complete data. A wallet's [EIP-5792](https://eips.ethereum.org/EIPS/eip-5792)
atomic requirement specifies how the calls must be grouped. It does not
identify a particular executor. Require the host's route or an established
delegation for implicit projection. Keep the [hypothetical delegation](../../modules/sim/src/commands/fork.ts)
available for explicit simulation. Smart batches keep their compiled live
operands and must be checked through their own executor.

Start with a known executor and boundary inspection on Revm. Add resume
only after differential tests pass. Neither tested split-call path qualifies.
No end-to-end resumable Safe, wallet or smart executor was demonstrated.

## B. External effects

**Decide at the operation that can act.** Give the interpreter one host
policy for dispatch, wallet requests and service writes. Check it before
opening a wallet, constructing a signing client or invoking a writer.
Keep `task.work` for progress, including local work. A callback, a task
box or a nonempty action list says nothing about authority. The internal
projection engine has a private fork transport and no live dispatch.
Module authors do not classify entire commands.

### What the current paths do

With `script.interpret()`, no action handler, mock `fetch` and an in-memory
viem transport, the following calls produced these results. The transport
answered chain ID, block and fixture reads and rejected everything else.
The faucet used a disposable dummy configuration. No real network, signature
or transaction was involved.

| Probe | Observed |
| --- | --- |
| [HTTP](../../modules/http/src/helpers/fetch.ts) GET to a fixture | One fetch |
| HTTP POST to the same fixture | Refused before fetch |
| [IPFS upload](../../modules/std/src/helpers/ipfs.ts) | Refused before upload |
| [sign](../../modules/std/src/commands/sign.ts) with a result variable | Refused without a wallet |
| [EEZ faucet](../../modules/eez/src/commands/faucet.ts) with recipient and amount | Reached `eth_fillTransaction` and `eth_getTransactionCount(pending)`. The mock stopped preparation |

The faucet checks `report.simulation` then constructs a wallet inside
[task.work](../../packages/core/src/interpreter/task.ts). It bypasses the
returned action list. Close this gap first. Test that preparation never
even starts filling that transaction. In simulation preserve the explicit
skip and leave the recipient's balance unchanged. If a later command
requires the funds, use an explicit local balance edit in the script.

### Policy by operation

| Operation | Prepare an action list | Explicit simulation | Run live |
| --- | --- | --- | --- |
| Read, quote, compile, fetch verified artifacts, local computation | Evaluate at the point of use | Same, prefer the scoped answer where one exists | Evaluate at use and recheck time-sensitive assumptions before dispatch |
| Sign, authenticate or derive an identity from a wallet | Stop at the missing input | Use only a protocol's local model, otherwise refuse | Follow existing review and wallet flow |
| Write to a service | Require live execution if essential. Keep independently preparable bytes and identify any prerequisite | Write only to an isolated local model, or report an explicit skip for optional work | Perform the requested write once and record its outcome |
| Wait for a real receipt or service outcome | A hypothetical result can only support a conditional preview | Advance the scoped task under its protocol rules | Observe the original task on its own chain |

Replaying prepared actions uses recorded inputs. Never repeat a quote,
download, proof, sign-in or POST because the VM restarts. A new command
occurrence can make its own request. Explicit simulation can use the
network for reads, so inputs can leave the machine. Preserve the existing
narrower editor restrictions. For generic HTTP keep GET, HEAD and stdin
as the allowed inputs outside live execution, subject to host policy.
A URL can still disclose data or invoke an endpoint with side effects.
Known service clients must distinguish intent even for the same HTTP verb.

- [CoW](../../modules/cow/src/order/api.ts) uses POST for both a quote
  and an order. Keep the quote available as input. Simulate placement,
  fill and expiry locally. Preserve the [pre-signature warning](../../modules/cow/src/order/place.ts)
  in preparation. A calculated UID provides no evidence of submission.
- [Safe](../../modules/safe/src/utils/simulated.ts), [Giveth](../../modules/giveth/src/commands/boost.ts)
  and IPFS can supply local queues, allocations and content. Capture
  service baselines on demand. A child must own any mutable maps and
  entries it edits. A shallow copy of Safe's queue still shares the
  `executed` flag. Keep local deletions distinguishable from a cache miss
  so a deleted entry cannot reappear through a real service lookup.
- For [CCTP](../../modules/bridges/src/adapters/cctp.ts), never request
  re-attestation from Circle during simulation. Keep simulated attestations
  and authority local. [Contract verification](../../modules/contracts/src/commands/verify.ts)
  can compare bytecode locally. Submitting to an explorer is a separate effect.
- [Semaphore identity](../../modules/semaphore/src/commands/identity.ts)
  requires a real input to derive the user's commitment. A fabricated
  signature changes the identity. [Proof generation](../../modules/semaphore/src/commands/prove.ts)
  can run locally when all required inputs are available. Keep secrets
  out of boxes, errors and replay records.

Cancel observers, pass abort signals and reject late results on a closed
scope. If a live write might already have succeeded, reconcile by its
identifier before any retry. These rules cover bundled modules through
shared APIs, author guidance and tests. They do not sandbox arbitrary
TypeScript or authorize external modules.

## C. Error reporting and recovery

**Preserve the cause and the dependency.** Extend [Origins](../../packages/core/src/interpreter/origins.ts)
with the source of each action occurrence and record the location of the
read that demanded it. Keep the [outcome registry](../../packages/core/src/interpreter/outcomes.ts)
as the link between a wrapper, its children and their boxes. Include a
stable reason, phase, chain, scope, occurrence, both available source spans
and inclusion evidence. Show the actionable cause first.

> Line 4 cannot choose the resolver for `ens:set-text`. The wallet route
> for the batch containing `ens:set-resolver` on line 3 is unknown.
> Supply the executor for this batch or wait for the resolver change to
> confirm before building the second transaction.

| Evidence | Decision |
| --- | --- |
| Missing backend, route, capability or inconsistent boundary | Stop the dependent read. Identify the operation, backend and supported alternative when known. Keep pure encoding available |
| RPC failed to answer or pinned block disappeared | Retry only a safe read on the same state when possible. Otherwise stop. Never replace the pin silently |
| Answered optional contract view reverted or has no usable data | Allow the existing fallback for this view only |
| Rejected before inclusion | No receipt, fee or nonce change. Report rejection separately from a revert |
| Included revert | Record receipt, block, fee and nonce once. Discard reverted writes. Match only the appropriate contract failure capture |
| Earlier call failed inside a successful wrapper | Follow the wrapper's per-call policy and surviving evidence. Do not report every child as successful |
| Sent with unknown outcome | Preserve the identifier. Block dependent work and reconcile before resubmission |
| Declared task refusal, timeout or run cancellation | Match declared refusals on the command. Timeout ends this wait only. Run cancellation bypasses captures |

Use `=!>` and `=?!>` for declared command failures and `-!>` and `-?!>`
for the relevant contract revert. An earlier transaction's revert cannot
be caught by a later helper. Handle the original action's matching capture
once. A pending transfer at scope exit remains pending. A recorded failure
of an independent background task remains visible until explicitly handled.

### Three failure paths to cover

1. I injected a timeout and a synthetic missing-capability exception into
   [tokenMeta](../../packages/sdk/src/utils/format.ts). Both returned
   `undefined`. [rethrowUnanswered](../../packages/sdk/src/errors.ts)
   rethrew the timeout but let the synthetic exception through. It also
   correctly left a fixture containing revert bytes to the contract handler.
   Give projection failures a typed cause checked before generic revert
   heuristics. Latch a failed projection on its scope and check it before
   accepting a command result or dispatching work, even after a broad
   catch. Optional decoration may fall back to raw units while showing
   the original error. It cannot turn a failed projection into success.
2. Round-tripping that exception inside a cause through the [worker codec](../../packages/core/src/worker/protocol.ts)
   preserved its display name and message. Its custom string code and two
   location fields disappeared. [simulate](../../packages/core/src/evml/simulate.ts)
   also reduces a thrown error to text. Add a bounded structured diagnostic
   to both paths, keep the existing message for callers and test identical
   locations in CLI and terminal. Exclude credentials, request bodies,
   signatures and raw client objects.
3. I tested plain `@balance` in six ordinary batches with mock RPC.
   [Analysis](../../packages/core/src/analysis/index.ts) rejected all six.
   The [runtime gate](../../packages/sdk/src/utils/defineHelper.ts) checks
   `hasActions` and rejected only the read after `exec`. Both paths need
   the same rule. Allow a plain non-batchable helper only if the current
   command and every earlier command in the batch are `set`. Apply this
   before evaluating arguments. Commands retain projected internal reads
   and the single `max` keyword.

| Position of the plain helper | Required result |
| --- | --- |
| First `set`, or second consecutive opening `set` | Allow both as fixed snapshots |
| Argument to the first `print`, or a `set` after `print` | Reject both even though `print` emits no transaction |
| A `set` after `exec`, or a `set` inside an opening `if` | Reject both |


## D. SDK and migration

**Keep the module API small.** Core owns when effects become visible. The
SDK supplies the typed operations. Sim implements the backends lazily.
Modules describe protocol behavior. The proposed session, task extensions
and `defineRelay` below are design targets.

| Existing implementation | Decision |
| --- | --- |
| [ReadWindow](../../packages/core/src/interpreter/window.ts) and [Module](../../packages/sdk/src/Module.ts) | Route `module.getClient()` through the active scope. Preserve historical reads and live pinning. Supply fresh observations to revalidation and monitoring callbacks on their original chain |
| [Task](../../packages/sdk/src/types/task.ts), [interpreter](../../packages/core/src/interpreter/task.ts) and [expressions](../../packages/sdk/src/onchain/value.ts) | Keep action lists, task identity, one box and `carry`. Extend the task with snapshots, deferred computations and bounded control flow. Keep `task.plan` for progress titles. No second executable plan |
| [Simulation discovery](../../packages/sdk/src/utils/simulation.ts), [overlay](../../packages/sdk/src/utils/offchain.ts) and [fork command](../../modules/sim/src/commands/fork.ts) | Use `module.context.simulation` for explicit sessions. Replace mutable global mode, queue clearing and structural casts with per-scope state restored on every exit. Keep implicit projection private |
| [Composer](../../modules/sim/src/lib/composer.ts) and relay handlers | Use optional `compose` and `recognize` hooks on `defineRelay`. Keep `defineAction` for custom transactions and `defineEvent` for suggestions. A receipt-only operator needs no tracing |
| [Approvals](../../packages/sdk/src/onchain/approvals.ts) and protocol ledgers | Project executed calls, store bounded future spends on tasks and keep simulated service records separately. A queued order changes neither the token balance nor its contract allowance by itself |

### Implementation order and exit checks

1. **Protect execution boundaries.** Close the faucet dry-run path and
   apply the opening `set` rule in both validation and interpretation.
   Add effect spies and
   the two-location diagnostic through the worker before routing reads.
   Test cancellation before an effect and while its result is in flight.
2. **Unify lifecycle and receipts.** Replace source wrapping in
   [simulate](../../packages/core/src/evml/simulate.ts) and global
   teardown in `sim:fork` with the same core session. Restore the parent
   account, chain, clock, history, observers and service data after
   success, failure and cancellation. Let ordinary variable assignments
   flow out under the existing lexical rules. Fork-local task effects
   stay in the child even when its plain result is used outside.
   Capture state changes before closing the transaction checkpoint.
   Process inclusion, fees, events, task updates and suggestions once.
   Keep [pending deliveries](../../modules/sim/src/lib/fork-entry.ts)
   pending when the script never visits their destination.
3. **Project complete actions.** Start lazily at the first dependent
   current read or child fork. Verify a vault deposit followed by redemption,
   including a deposit through `exec`. Check identical calls execute twice,
   a repeated read adds no execution and a purely structural run starts
   no backend. Move fresh permit and CoW rechecks into task callbacks.
4. **Preserve transaction context on Revm and EthereumJS.** Implement
   [transient storage and `tx.origin` across calls](../superpowers/specs/2027-01-01-execution-state-design.md#transaction-context-on-revm-and-ethereumjs)
   on both backends. Fix Revm's warm-set rollback. Turn the differential
   probe in A into shared regression tests, including nested reverts,
   delegatecalls and consecutive transactions in one block.
5. **Support open batches route by route.** First compare boundary reads
   with whole-wrapper execution. Test ENS, spontaneous `exec` writes,
   Safe wrapper changes, nested rollback, allowances and smart `max`.
   Add a resumable cursor only on routes passing A. Measure command
   evaluations, VM calls and final verification separately.
6. **Replace predictions one protocol at a time.** Compare [Giveth](../../modules/giveth/src/utils/ledger.ts)
   stakes, locks and claims and [Safe](../../modules/safe/src/utils/pending.ts)
   nonces, approvals, owners and thresholds against executed fixtures.
   Switch the read and retire its delta together. Keep queued proposals
   separate from executed transactions. Verify deferred allowance
   reservations with CoW, including `--allowance keep`. Exercise [Superfluid](../../modules/superfluid/src/commands/stream.ts)
   with and without user data and [Lending](../../modules/lending/src/adapters/registry.ts)
   with an unsupported adapter. Document shared patterns in AGENTS.md
   and the module guide as each API lands.
7. **Move external actors and custom transactions.** Use typed balance,
   token credit, storage and impersonation operations for CoW, Safe and
   Bridges. Drive CoW fills and CCTP attestations from the same task
   used by `wait for` and `sim:trigger`. Check a matching claim consumes
   the transfer exactly once. Exercise EEZ composition with isolated peer
   trials and Frames with revert, fee and suggestion parity before
   advertising each capability. Expose the resulting scope summaries and
   task references through the worker and editor.

This sequence leaves the protocol-specific smart Giveth lock/unstake
and CoW TWAP enhancements deferred. External module loading, a new
permissions system and persisting running tasks remain outside this work.
