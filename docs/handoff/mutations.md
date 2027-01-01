# Mutation sample from the previous session

[Handoff](README.md) · [Fixes](fixes.md)

The [January 1 triage](targeted-triage.md) supersedes the pending items
for the seed 812 sample. It records 460 cumulative catches and classifies
all 40 remaining edits. The earlier samples below have different populations.

The runner sampled 500 of 26,727 sites with seed 811 and two workers. Tests caught 377 changes. The 119 remaining changes below produced no failing test. Four more attempts ended without a reliable verdict. The process exited with status 1.

These are historical leads. The code and line numbers changed during later fixes. Find the corresponding expression in the named file, check whether a user could observe the altered behavior, and rerun focused coverage before classifying a miss. Start with transaction handling, signing, smart compilation and interpreter outcomes. An equivalent expression needs an explanation. An observable error needs a regression test.

## Focused reruns

The local follow-up changed each condition in isolation and ran its focused
test. The historic counts below remain the baseline. This was a subset of
the sample, with current equivalents used where the implementation changed.

| Original site | Result on the WIP branch |
| --- | --- |
| Safe `assess.ts:709` | `assess.test.ts` catches an inverted future-nonce check. |
| Safe `nested.ts:127` | `offline-commands.test.ts` catches skipping the legacy compatibility check. The condition now accounts for the installed handler. |
| Safe `txService.ts:44` | `next-nonce.test.ts` catches dropping either the default service or an explicit service on an unsupported chain. |
| Safe `zodiac.ts:25` | `reads.test.ts` catches choosing an address with empty code over a deployed mastercopy. |
| Safe `queue.ts:107` | Equivalent in the current interpreter. `Interpreter.getConnectedAccount` ignores the boolean, returning the same configured account or throwing the same error. Revisit if that argument gains meaning. |
| Bridges `ccip.ts:245` | `adapter-statuses.test.ts` catches requiring both failure and manual readiness. Either alone should give the manual execution link. |
| Bridges `claim.ts:157` | `claim.test.ts` catches treating preparation without a callback as direct execution. An ordinary batch alone missed this because both conditions hold. |
| Core `moduleFiles.ts:101` | `module-files.test.ts` checks the calldata uses the explicit plain helper when the file defines both forms. |
| Core `task.ts:301` | `task-wait.test.ts` catches a second wait reaching a wallet request. |
| Core `worker/client.ts:162` (previously inconclusive) | `crash.test.ts` delivers a late result for a cancelled run. Removing the guard now fails immediately on the missing run. |

### Signing and smart batch follow-up

Eight more variants were applied individually at load time with a Bun
preload. The focused suites caught four before adding tests. All eight
failed a test on the updated branch. These runs cover the expressions
below and do not replace the original sample.

| Original site | Result on the WIP branch |
| --- | --- |
| Review `Review.tsx:54` | `Review.test.tsx` catches inverting the singular action count. |
| Review `Review.tsx:129,205` | New tests catch requiring validation and simulation to be busy at once and inverting the close handler. Neither busy state offers an immediate run. Closing starts no script. |
| Terminal `handlers.ts:39,49` | The chain mismatch was covered. Changing the delegatecall guard to require a planned call too still produced a generic refusal from `walletBatchCalls`. The test now checks for Safe-specific instructions and no submission. |
| SDK `smart.ts:333,484` | `smart-command-hook.test.ts` catches removing the chain check and taking the first of several calls without a declared primary call. |
| SDK `smart.ts:606` | A new short-calldata test catches accepting an output capture on a raw send and verifies that the failed command adds no steps or captures. |

### Receipt, simulation and callback follow-up

Nine further single changes from the historical list now fail targeted tests.
Each was applied in memory with a Bun preload after the baseline passed.
The locations below refer to the original sample. Match the expressions
when repeating the checks, since several lines have moved.

| Original location | Check that failed with the change |
| --- | --- |
| CoW order `watch.ts:69` | A confirmed placement needs no fallback action. |
| CoW TWAP `api.ts:177` | The trade API accepts 100 results and rejects 101. |
| CoW TWAP `evidence.ts:350` | The settlement log query requests strict decoding. |
| CoW TWAP `reference.ts:100` | A chain at block 5,000 needs two inclusive queries to reach genesis. |
| CoW TWAP `status.ts:18,92` | A fractional page offset is invalid. Another owner's order cannot prove submission. |
| Sim `rpc-backend.ts:253` | A consistently retryable rejection stops after three attempts. |
| SDK `direct-callback.ts:79` | A map callback declared as uint256 cannot return an ABI int256. The mutated compiler accepted it. |
| SDK `smart.ts:839` | A six-decimal snapshot retains its scale when a subsequent command is refused. |

A wider exploratory pass located candidate expressions for 109 of the
123 historical entries. It used subsets of tests and included unexecuted
paths. Only the individually checked cases above count as new evidence.
Rerun the release sample with full coverage before using a mutation rate.

## Second sample on the WIP branch

The second run used seed 811, two workers and 500 of 28,971 eligible
sites. Its copies include the delegatecall and Superfluid fixes, before
the RPC response and Blockscout changes. The sample differs from the
original one below. Each focused retest applies a single change with a
Bun preload in the working tree after the unmodified test passes.

| Sample site | Focused result |
| --- | --- |
| Lang `bytes.not.ts:45` | `abi-values.test.ts` refuses a live uint256 where the helper needs bytes. |
| Lang `sum.ts:49` | Removing the helper's own arity guard still rejects a second array. The interpreter checks the declared arity first. This covers the public script path only. |
| Terminal `RevisionRow.tsx:179` | `moving.test.tsx` checks that Cancel dismisses the removal dialog and preserves the revision before reopening it. |
| SDK `compile.ts:1547` | `operand-scale.test.ts` rejects signed live bases and signed exponents for unsigned fixed-point power. |
| SDK `blockscout.ts:118` | `contract-verification.test.ts` rejects an invalid library address even when present. The expression moved into `checkedLibraries`. |
| Swaps `quote.ts:18` | `uniswap-api.test.ts` refuses conflicting route options before looking up a quote. |
| Sim `revm-backend.ts:427` | `revm-prefetch.test.ts` reads a listed slot the contract never touches. It should need no additional RPC. The control passed ten consecutive runs. |
| Core `analysis/index.ts:1787` | `onchain-read-hops.test.ts` flags a build-time read in the argument of a live hop outside an assertion. |
| Core `evml/tag.ts:39` | The runner reported an inconclusive integration exit. A focused rerun of `tag.test.ts` caught the inverted module registration check. |
| Contracts `verify.ts:414` | All 51 verification tests passed against mocks. Dividing instead of multiplying let a finite duration outside the safe millisecond range reach submission. The timing test caught it. |

Additional historical checks caught changing CoW's cancellation flag
before the first poll, refusing an explicit on-chain lending adapter in a
fork, dropping the smart branch capture diagnostic, treating mixed
boolean/numeric operands as bitwise xor, and removing the reverse token
lookup's address guard. Both zero-amount swaps checks now exercise the
shared `smart-amounts.ts` guard. Changing its `<=` to `<` failed both.
The old RPC batch loop's extra iteration at an exact multiple of the
limit submits no reads. `createBatchFetcher` returns immediately for an
empty request list.

### Interrupted run and focused checks

The second run stopped after **95 of 500** results. Tests caught 75
changes, missed 19 and returned one inconclusive result. The first ten
exceptions are in the table above. The other ten are below. The 405 sites
without a result remain unmeasured. Use fresh coverage for a new sample
because the source and tests have changed.

| Sample site | What the current tests check |
| --- | --- |
| SDK `shareEnvelope.ts:214` | `shareEnvelope.test.ts` rejects a missing or non-text script. The old fallback could open malformed data as an empty script. |
| SDK `smart-execution.ts:70` | `smart-execution.test.ts` distinguishes an empty address from a deployed executor with different code. |
| Terminal `host.ts:140` | `host.test.ts` refuses missing and non-text explanations for assistant edits. |
| CoW `serviceCheck.ts:19` | `twap-service.test.ts` rejects malformed evidence, including a bad owner. |
| SDK `assertion.ts:191` | `compare.test.ts` calls `prepareAssertion` without optional hints. Removing the initializer loses a helper's cross-chain flag. Ordinary scripts already supply hints. |
| Contracts `verification.ts:278` | `verification.test.ts` rejects a metadata trailer with an invalid content hash length. |
| API `api/index.ts:25` | `providers.test.ts` checks that an OPTIONS request stays local. |
| AragonOS `app.ts:55` | `app.test.ts` exercises the DAO kernel address fallback on a fork. |
| Contracts `verification.ts:252` | The sampled change was the fix. A CBOR map starting at zero could make two different programs compare equal. Restoring the old boundary now fails a test. |
| Safe `owners.ts:17` | `offline-commands.test.ts` calls the helper with no argument and checks the connected Safe's owners. |

The last focused run caught **29 of 29** individually applied variants.
Each unmodified suite passed first. Each variant loaded and produced a
failing test. These include the ten sites above using current equivalents,
eight historical sites and eleven checks of new behavior.

- Historical checks covered signing enums and paths, missing helpers,
  pre-cancelled runs, short return data, loop exits outside a loop,
  reads before the first smart action and signed number scaling.
- New checks covered cancellation after an action and after an empty run,
  conflicting enum labels, two fixed-row paths, UTF-8 and bytes lengths,
  incomplete bytecode, repeated evaluation and missing or ignored array
  selections.

## Targeted unit sample on the WIP branch

The [500 individual results](targeted-mutations.tsv) cover five workspaces.
This sample is independent of the two seed 811 runs. It gives no verdict
for the 405 unfinished cases above. The first six columns describe the
sampled source before the observer, batch and outcome fixes. Lines start
at one. Offsets count UTF-16 code units from zero. The two fragments use
JSON string escaping. Match the surrounding expression before replaying
an edit because offsets have moved.

| Workspace | Caught | Survived | Inconclusive |
| --- | ---: | ---: | ---: |
| SDK | 139 | 100 | 1 |
| Core | 125 | 33 | 0 |
| Safe | 60 | 8 | 0 |
| Contracts | 13 | 2 | 0 |
| Lang | 7 | 11 | 1 |
| **Total** | **344** | **154** | **2** |

1. A local harness gathered separate LCOV reports for 34 passing unit
   files. It selected covered lines in SDK on-chain compilation and value
   utilities, core execution, interpretation and clear signing, and the
   Safe, Lang and Contracts modules. The repository sampler drew 500 of
   5,738 sites in sorted path order with seed 812.
2. A Bun preload replaced one expression at a time in memory. Running the
   selected files covering each line caught 271 changes. Running the
   source workspace's whole unit suite for the other 229 caught another
   46. These runs did not exhaust dependent workspaces or integration tests.
3. Focused controls passed on the updated code. Each of 27 replays
   loaded the change and failed a test. The TSV records the last verdict
   and first failing test where available. New tests cover observer
   matching and retry boundaries, cyclic and failed carriers, inner
   outcomes, smart call selection, Safe approvals, pending executions,
   owner paths, and bytecode metadata and references.

Keep the two inconclusive cases separate. Removing the default collection
address (29) caused an error during test discovery in `call-host.test.ts`.
Inverting the marker search (151) timed out. The inverted loop can keep
appending offsets when no marker exists. Use a resource-limited process
for that case. Neither attempt produced a named failing test.

## Replays of the targeted sample

The [replay results](mutation-replays.tsv) follow all 154 surviving IDs
from the [original table](targeted-mutations.tsv). The first follow-up
caught 68 more changes. The next two caught 21 and 10 respectively,
leaving 55 that passed their replay groups. The two inconclusive
cases above remain separate.

| Workspace | Previously caught | Newly caught | Still uncaught | Inconclusive |
| --- | ---: | ---: | ---: | ---: |
| SDK | 139 | 64 | 36 | 1 |
| Core | 125 | 21 | 12 | 0 |
| Safe | 60 | 8 | 0 | 0 |
| Contracts | 13 | 0 | 2 | 0 |
| Lang | 7 | 6 | 5 | 1 |
| **Total** | **344** | **99** | **55** | **2** |

These are cumulative results across revisions. The 443 catches include
the 344 earlier results, which were not replayed here. ID 135 disables
the expanded restored-plan check, including the step validation.
ID 436 changes the join between the two literal word checks after
the call decoder began handling fixed and live fields independently.
ID 429 removes the new fallback that supplies a chain for an unregistered
ID. The previous fallback supplied `null` at the send site.

The first follow-up ran 231 individual changes across 131 IDs. Each group
first passed with the unmodified source. A Bun preload matched the source
fragment before replacing it and logged the ID when loaded. A catch
required a named failing test. An ID that failed several groups counts once.
The last two columns identify the first failure in a group that caught it.

- The 11 unit groups ran the individual files listed in the table.
  The `batch` and `math` groups also ran IDs 302 and 257 respectively.
- Integration groups used separate local forks and selected sites on
  lines covered in their controls. The Lang `collections` group ran
  76 changes, the Std `compare` group ran 54 across helper and assertion
  tests, and `smart` ran 64 against the Std local smart-account suite.
  The integration selection excluded ID 246, which removes the check
  for repeated callback arguments in the direct compilation path.
- The second follow-up ran 26 isolated changes in 12 unit groups, including
  the 23 previously untested IDs. Of the three repeats, 135 still failed
  a test, and 447 and 463 now fail tests for captured ABI words and
  conditional actions. The table keeps the latest line number and first
  failing test for these IDs. ID 246 now fails in the Lang unit test
  for a callback passing the same bytes parameter in two argument slots.
  The `metadata` group ran IDs 31 and 425 in
  [verification.test.ts](../../modules/contracts/test/unit/verification.test.ts).
  The `window` group caught 204 and 356, while 202 survived.
- The third follow-up applied ten edits separately after passing controls.
  The `loop` cases caught a build-time effect after a conditional continue
  (45) and an ordinary record interpreted as an ABI tuple (49). The
  `raw-send` case (307) compares the restored plan's call with viem calldata
  and checks its ABI, value and output capture. The `lang` cases caught a
  callback accepting bytes against a string annotation (230) and a split
  accepting an empty delimiter (157). Two catches concern diagnostics.
  A literal callback gets the wrong explanation (65) and an unknown
  definition produces an internal error (239).
- Three of the ten ran against local Anvil. The `arrays` case compares
  two unsigned arrays containing `uint256.max` (89). The `bounds` case
  passes a signed read as `uint8` to a mock that ignores its first argument.
  With the upper guard removed, 256 reached the mock (153). The `width`
  case (363) maps a callback returning `uint8`. Both versions rejected
  256. Only the original accepted a valid 255 followed by a trailing
  return word.

Several surviving edits appear equivalent under current invariants. In 302,
`hashes` is created only when the last receipt exists, and invalid hashes
throw before the combined check. Both sides therefore agree. In 257,
`Num` reduces each ratio. An integer has denominator one. For a negative
non-integer, dividing the truncated quotient by the denominator cannot
recover the numerator, so the floor correction still applies. In 337,
selecting the other subtraction for equal operands in absolute difference
still returns zero. All three IDs remain in the uncaught column.

The [next review](targeted-triage.md) checked receipt forwarding for waits already attached to an action
(281), when a failed task stops subsequent actions (424), and the handling
of a live bytes32 value compared to a short bytes constant (419).

The [mutation generator](../../scripts/mutants.ts) now skips operators
inside comments, removes complete nullish fallbacks and avoids redundant
edits to negations and constant branches. A local syntax scan applied and
reparsed 31,125 variants across 1,355 source files. It found no syntax
errors, identical outputs or duplicate variants per file. This scan does
not measure test sensitivity.

## Missed changes

```text
apps/evmcrispr-terminal/src/components/scripts/NewScriptButton.tsx:21  showLabel → false
apps/evmcrispr-terminal/src/editor/monaco-binding.ts:230  selection → false
apps/evmcrispr-terminal/src/panel/agents/ChatMessageList.tsx:172  === → !==
apps/evmcrispr-terminal/src/panel/agents/useChatList.ts:28  / → *
apps/evmcrispr-terminal/src/review/Review.tsx:54  === → !==
apps/evmcrispr-terminal/src/review/Review.tsx:129  || → &&
apps/evmcrispr-terminal/src/review/Review.tsx:205  ! → (removed)
apps/evmcrispr-terminal/src/runs/handlers.ts:39  || → &&
apps/evmcrispr-terminal/src/runs/handlers.ts:49  !== → ===
apps/evmcrispr-terminal/src/space/live-space.ts:252  false → true
apps/evmcrispr-terminal/src/storage/migrate.ts:38  && → ||
apps/evmcrispr-terminal/src/storage/migrate.ts:63  local.getItem(UUIDS_DONE) → false
modules/acl/src/commands/renounce.ts:22  true → false
modules/acl/src/commands/schedule.ts:42  true → false
modules/acl/src/commands/set-role-admin.ts:25  true → false
modules/aragonos/src/commands/revoke.ts:133  ! → (removed)
modules/aragonos/src/commands/revoke.ts:133  || → &&
modules/aragonos/src/subgraph.ts:63  || → &&
modules/aragonos/src/utils/commands.ts:90  managerAddress && !isAddress(managerAddress) → false
modules/aragonosx/src/argTypes.ts:14  typeof value !== "string" → false
modules/aragonosx/src/commands/uninstall.ts:62  (params as any[]).length → false
modules/aragonosx/src/follow.ts:139  > → >=
modules/bridges/src/adapters/ccip.ts:245  || → &&
modules/bridges/src/commands/claim.ts:157  || → &&
modules/contracts/src/commands/deploy.ts:247  constructorAbi.type !== "constructor" → false
modules/contracts/src/known/install.ts:172  > → >=
modules/contracts/src/utils/verification.ts:192  matches[0] → false
modules/cow/src/commands/twap.ts:146  native && isAddressEqual(tokenIn, tokenOut) → false
modules/cow/src/helpers/twapStatus.ts:25  ! → (removed)
modules/cow/src/order/watch.ts:69  outcome.kind === "confirmed" → false
modules/cow/src/twap/api.ts:177  !Array.isArray(data) || data.length > 100 → false
modules/cow/src/twap/evidence.ts:350  true → false
modules/cow/src/twap/reference.ts:100  + → -
modules/cow/src/twap/status.ts:18  || → &&
modules/cow/src/twap/status.ts:92  || → &&
modules/cow/src/twap/watch.ts:249  true → false
modules/eez/src/helpers/on.ts:88  !(await isDeployed(module, proxy)) → false
modules/eez/src/utils/forkComposer.ts:290  (await proxyCalls(first, isNearProxy)).length === 0 → false
modules/ens/src/commands/migrate.ts:145  locked && opts.subregistry?.value !== undefined → false
modules/giveth/src/helpers/boostedBy.ts:22  true → false
modules/giveth/src/utils/givpower.ts:144  until === undefined → false
modules/http/src/utils.ts:148  path[i] === "[" → false
modules/lang/src/helpers/all.ts:24  node.args.length !== 2 → false
modules/lang/src/helpers/bytes.slice.ts:39  node.args.length < 2 || node.args.length > 3 → false
modules/lang/src/helpers/str.charset.ts:23  + → -
modules/lending/src/adapters/registry.ts:48  && → ||
modules/safe/src/utils/assess.ts:709  === → !==
modules/safe/src/utils/nested.ts:127  !usesHashEip1271(version) && usesHashEip1271(ownerVersion) → false
modules/safe/src/utils/queue.ts:107  true → false
modules/safe/src/utils/txService.ts:44  || → &&
modules/safe/src/utils/zodiac.ts:25  && → ||
modules/sim/src/commands/fork.ts:851  && → ||
modules/sim/src/lib/ethereumjs-backend.ts:356  / → *
modules/sim/src/lib/revm/pkg/revm_sim.js:433  offset !== len → false
modules/sim/src/lib/rpc-backend.ts:253  >= → >
modules/sim/src/lib/rpc-backend.ts:479  < → <=
modules/std/src/commands/load.ts:178  true → false
modules/std/src/helpers/gas.estimate.ts:11  false → true
modules/std/src/helpers/reverts.ts:70  ch === "," && depth === 0 → false
modules/std/src/helpers/sigValid.ts:50  && → ||
modules/superfluid/src/commands/auto-wrap.ts:110  getSmartCompileContext(module) && !skipsApproval(opts) && opts.allowance === und → false
modules/swaps/src/commands/wrap.ts:31  !wrapped → false
modules/swaps/src/helpers/quote.ts:45  <= → <
modules/swaps/src/helpers/uniswapRoute.ts:44  <= → <
modules/swaps/src/route/build.ts:212  v4.protocol !== "v4" → false
modules/swaps/src/route/search.ts:707  !out → false
modules/vault/src/helpers/claimableDeposit.ts:6  false → true
packages/core/src/analysis/cursor.ts:41  ! → (removed)
packages/core/src/analysis/index.ts:124   ?? 1 → (removed)
packages/core/src/analysis/index.ts:819  && → ||
packages/core/src/analysis/index.ts:1073  batchStack.some((frame) => frame.conditional) && (cmd.smartSupport?.kind !== "ru → false
packages/core/src/analysis/index.ts:1088  && → ||
packages/core/src/analysis/index.ts:1784  node.type === NodeType.BlockExpression → false
packages/core/src/analysis/index.ts:2431  || → &&
packages/core/src/analysis/names.ts:362  || → &&
packages/core/src/autoImport.ts:267  node.type === NodeType.CallExpression → false
packages/core/src/autoImport.ts:505  > → >=
packages/core/src/clear-signing/describe.ts:402  || → &&
packages/core/src/clear-signing/paths.ts:168  || → &&
packages/core/src/completions.ts:1204  !== → ===
packages/core/src/evml/execute.ts:1371  options.signal?.aborted → false
packages/core/src/hover/index.ts:917  < → <=
packages/core/src/interpreter/index.ts:725  === → !==
packages/core/src/interpreter/index.ts:1270  true → false
packages/core/src/interpreter/moduleFiles.ts:101  !== → ===
packages/core/src/interpreter/task.ts:301  this.#wait → false
packages/core/src/rename.ts:96  false → true
packages/core/src/scriptWalk.ts:454  !start || !end → false
packages/core/src/signature.ts:139  && → ||
packages/core/src/Workspace.ts:324  false → true
packages/core/src/Workspace.ts:395  && → ||
packages/editor/src/console/entries.ts:187  > → >=
packages/editor/src/viewer/Viewer.tsx:170  ! → (removed)
packages/modules/src/order.ts:11  === → !==
packages/sdk/src/onchain/assertion.ts:282  !(spec.operator in MIRRORED) → false
packages/sdk/src/onchain/assertion.ts:404  live.notOf → false
packages/sdk/src/onchain/composition.ts:218  && → ||
packages/sdk/src/onchain/decode.ts:31  / → *
packages/sdk/src/onchain/direct-callback.ts:79  def.returnAbiType && formatParamType(def.returnAbiType) !== formatParamType(fn.o → false
packages/sdk/src/onchain/lambda.ts:192  === → !==
packages/sdk/src/onchain/membership.ts:156  inputs.length === 1 → false
packages/sdk/src/onchain/smart-control.ts:145  !frame → false
packages/sdk/src/onchain/smart.ts:333  action.chainId !== undefined && action.chainId !== plan.chainId → false
packages/sdk/src/onchain/smart.ts:484  result.actions.length !== 1 → false
packages/sdk/src/onchain/smart.ts:606  capture → false
packages/sdk/src/onchain/smart.ts:839  !== → ===
packages/sdk/src/onchain/smart.ts:887  false → true
packages/sdk/src/utils/blockscout.ts:152  || → &&
packages/sdk/src/utils/contract-source.ts:160  && → ||
packages/sdk/src/utils/contract-verification.ts:57  * → /
packages/sdk/src/utils/declaredErrors.ts:176  !isPlainObject(raw) → false
packages/sdk/src/utils/events.ts:89  > → >=
packages/sdk/src/utils/fixed.ts:67  x <= -42139678854452767551n → false
packages/sdk/src/utils/Num.ts:253  false → true
packages/sdk/src/utils/proxies.ts:106  && → ||
packages/sdk/src/utils/tokenlist.ts:59  !isAddress(address) → false
packages/space/src/import.ts:313  && → ||
packages/ui/src/components/Row.tsx:86  && → ||
packages/ui/src/components/Row.tsx:125  ! → (removed)
```

## Inconclusive attempts

```text
packages/sdk/src/utils/declaredErrors.ts:228  === → !==  [packages/sdk/integration: no failed test reported (exit 1)]
packages/core/src/autoImport.ts:172   ?? (listArg?.type === NodeType.DestructurePattern ? listArg.loc : undefined → (removed)  [packages/core/unit: no failed test reported (exit 1)]
apps/evmcrispr-terminal/src/panel/agents/ToolCards.tsx:70   ?? (artifact.valid === false ? `${artifact.diagnosticsCount ?? 0} validation is → (removed)  [apps/evmcrispr-terminal: no failed test reported (exit 1)]
packages/core/src/worker/client.ts:162  ! → (removed)  [packages/core/unit: timed out]
```
