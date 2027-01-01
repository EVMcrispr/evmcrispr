# EVMcrispr release handoff · 1 January 2027

**Keep [draft PR 89](https://github.com/EVMcrispr/evmcrispr/pull/89) in review.** The [local release candidate](release-candidate.md) has passed package, compatibility and browser checks. Stable publication remains on hold for human signing review, real-wallet rehearsal and candidate feedback.

- [Fixed issues by subsystem and commit](fixes.md)
- [Mutation results and remaining cases](mutations.md)
- [Runtime and compatibility notes](../../packages/core/README.md) and [value migration](../evml/value-migration.md)

## Where to resume

### Latest checks on the WIP branch

Start with the [candidate evidence and limits](release-candidate.md) and
[final targeted triage](targeted-triage.md). The latter accounts for every
ID still open after the first three replays. The sections below preserve
the evidence and open questions as they stood at earlier checkpoints.

### Before the candidate rehearsal

**Keep the stable release on hold.** The CI pin now passes the Arbitrum
withdrawal test and all 27 [fork nonce cases](../../modules/sim/test/integration/commands/fork-nonces.test.ts)
together. Mutation triage, independent review, migration evidence and a
tested release candidate remain open.

- **Smart call encoding.** A [schedule regression](../../modules/acl/test/integration/commands/manager-ops.test.ts)
  reproduced a smart batch silently dropping a live argument supplied to
  `pause()`. The [encoder](../../packages/sdk/src/onchain/smart-encoding.ts)
  now checks argument counts before building calls and nested parameter
  lists. It selects a unique overload by argument count and rejects ties.
  The [command tests](../../packages/core/test/unit/interpreter/smart-command-hook.test.ts)
  compare the call recovered for review with viem calldata and check its
  value and return capture.
- **Unit test discovery.** The root unit command skipped HTTP, Lang and
  Receipts because those packages lacked a `test:unit` script. Coverage
  already ran them directly. The three scripts now run 85 tests together.
  A [discovery check](../../scripts/test/mutants.test.ts) flags workspaces
  that have a unit suite but no unit task.
- **Anvil compatibility.** The [withdrawal test](../../modules/bridges/test/integration/crosschain.test.ts)
  sends ETH and WETH in separate blocks, claims both on Ethereum and
  checks the balance on returning to Arbitrum. It passed on the CI nightly
  (`3e21718f`), the January 1 nightly (`8ee757fb`) and Anvil 1.7.1.
  When Anvil's native ArbSys rejects `arbChainID` with `PrecompileError`,
  the [fork manager](../../modules/sim/src/lib/forks.ts) uses the same
  local node's `eth_simulateV1` and repeats the code override per block.
  The [fork notes](../../modules/sim/src/commands/fork.md) describe replay
  limits. Keep the existing CI pin.

- **Execution.** An [optional task](../../packages/core/test/unit/interpreter/task-work.test.ts)
  swallowed an explicit exit and sent the next transaction to the mock
  wallet. Optional work now propagates control-flow signals. A background
  watch could start polling before the interpreter had marked it as a
  watch. The [read-window tests](../../packages/core/test/unit/interpreter/window.test.ts)
  now show that the script keeps its block across a background poll
  and advances after a foreground poll.
- **Smart call review.** [Clear signing](../../packages/core/test/unit/clear-signing/details.test.ts)
  and the [terminal](../../apps/evmcrispr-terminal/test/runs/action-summary.test.ts)
  now recover fixed fields from the executor inputs when another field is
  live. The terminal shows fixed native value and warns about an unlimited
  approval even with a live recipient. [Plan restoration](../../packages/core/test/unit/interpreter/smart-batch.test.ts)
  checks step kinds, transaction fields and composable inputs. This is
  structural validation. It does not authenticate descriptions or predict
  the results of live reads.
- **Compilation and captures.** The compiler now reuses a compiled
  [collection argument](../../modules/lang/test/unit/abi-values.test.ts)
  instead of evaluating its helper twice. [Capture tests](../../packages/core/test/unit/interpreter/task-send.test.ts)
  check that a mixed RPC and transaction result is rejected before the
  first send, and that a caught first-send revert restores earlier
  CREATE reservations.
- **Checks.** All 65 coverage suites passed on the CI nightly with cached
  read-only fork sources, including 29 integration workspaces. Unit and
  script tests passed 5,496 cases with three skips in an uncached run.
  Module sync, lint,
  106 build tasks and 105 type checks passed. The packed consumer checks
  and 58 mocked production browser tests passed with the updated encoder
  and ArbSys workaround. Focused tests caught ten more
  [mutations](mutation-replays.tsv). The [cumulative counts](mutations.md#replays-of-the-targeted-sample)
  are 443 caught, 55 uncaught and two inconclusive.

### Earlier simulation and wallet checks

**Keep the stable release on hold.** The CI nightly of Anvil still blocks
the direct Arbitrum withdrawal. This run passed all 65 coverage suites,
including 29 integration workspaces, with Anvil 1.7.1 for bridges and the
CI nightly for the rest. Recheck both the withdrawal and simulation fork
nonces on a single candidate version before changing the pin.

- **Simulation rollback.** The [fork composer tests](../../modules/sim/test/integration/commands/fork-composer.test.ts)
  reproduced a trial continuing after `evm_revert` returned false and
  a failed submission leaving the operator funded. The composer now
  checks the revert result and restores the original operator balances
  when it cleans up a failed submission.
- **Safe proposals.** [Service tests](../../modules/safe/test/unit/next-nonce.test.ts)
  reproduced lost contract signatures when a simulated transaction was
  selected by nonce. The lookup now keeps the original signable after
  checking competing proposals. Cancellation propagates through the
  simulated fallback, and pagination rejects changing totals.
  [Offline tests](../../modules/safe/test/unit/offline-commands.test.ts)
  check nested Safe context and live owner addresses.
- **Wallet and review.** [Single sends](../../packages/core/test/unit/evml/execute-transaction.test.ts)
  retain the configured sender when the wallet has no selected account
  and refuse to send without either. Both single and [batch requests](../../packages/core/test/unit/evml/execute-batched.test.ts)
  carry the requested chain ID even when the network is unregistered.
  [Signing review](../../packages/core/test/unit/clear-signing/describe.test.ts)
  keeps a boolean visible when a malformed comparison contains an array.
- **Restored plans.** The [smart batch tests](../../packages/core/test/unit/interpreter/smart-batch.test.ts)
  cover invalid routes, non-string salts and numeric fields rounded by
  JSON parsing. The loader checks the header and integer tokens. Nested
  steps still require execution-time validation.
- **Checks.** Unit and script tests passed 5,380 cases with three skips.
  All 58 production browser tests passed with mocks. Module sync, lint,
  106 build tasks, 105 type checks and the packed consumer checks passed.
  The latter included 83 Node imports, CLI validation and TypeScript
  consumers. The [mutation follow-up](mutations.md#replays-of-the-targeted-sample)
  caught 68 additional changes, including all eight remaining Safe cases.
  That brings the original sample to 412 caught, 86 uncaught and two
  inconclusive across revisions. See the [replay list](mutation-replays.tsv)
  for the cases that still need investigation.

### Earlier transaction and batch checks

**Keep the stable release on hold.** All 65 coverage suites passed locally,
including the 29 integration workspaces, using two versions of Anvil.
The [targeted unit sample](mutations.md#targeted-unit-sample-on-the-wip-branch)
then had 344 changes caught, 154 surviving and two inconclusive. Use the
[case list](targeted-mutations.tsv) to follow up. The original release
criteria still require independent review, migration evidence and a
tested release candidate.

- **Transaction outcomes.** [Observation](../../packages/core/test/unit/evml/execute-transaction.test.ts)
  checks the transaction hash and compares available block numbers,
  block hashes and positions across separate reads. A disagreement now
  stops execution. [Outcome tests](../../packages/core/test/unit/interpreter/outcomes.test.ts)
  reproduced a wait that never settled when one carrier confirmed and
  another led back to the original action. Closing the run now settles
  that cycle and preserves waits on shared ancestors.
- **Smart batches.** [Command tests](../../packages/core/test/unit/interpreter/smart-command-hook.test.ts)
  showed that a rejected command could leave earlier actions, storage
  writes or overwritten bindings behind. The compiler stages the command
  and validates every output slot before publishing it. [Collection
  tests](../../modules/lang/test/unit/abi-values.test.ts) cover ABI arity,
  declared parameter and result types, and single evaluation of build-time
  inputs in direct callbacks and word templates.
- **Safe verification.** New [review tests](../../modules/safe/test/unit/signables.test.ts)
  cover message hashes, signature lists, redundant approvals, the
  executor's actual contribution and truncated MultiSend entries.
  [Read tests](../../modules/safe/test/unit/reads.test.ts) check ownership
  cycles, code at owner addresses and the scope of pending executions.
- **Verification.** Unit and script tests passed 5,349 cases with three
  skips. All 58 production browser tests passed. Module sync, lint,
  106 build tasks, 105 type checks and the packed consumer checks passed,
  including 83 Node imports, CLI validation and TypeScript consumers.
  The coverage run used cached read-only RPC requests and separate
  local forks. The last changed core, contract and Safe suites were
  refreshed before merging coverage.

The four-worker integration command passed 26 of 29 workspaces.
Simulation and CoW lost their local Anvil connections. Both passed
without splitting their files in the coverage run. The CI nightly still
failed the direct Arbitrum withdrawal. Only bridges used Anvil 1.7.1
in the passing coverage run. That version fails simulation fork nonce
tests, so keep the CI pin and the withdrawal test. A candidate needs both
the ArbSys behavior under test and correct contract creation nonces.
See Foundry's [ArbSys change](https://github.com/foundry-rs/foundry/pull/15666)
and [simulation fix](https://github.com/foundry-rs/foundry/pull/15784).

### Previous WIP checks

**Keep the stable release on hold.** The CI version of Anvil still rejects
the direct Arbitrum withdrawal. Keep the case enabled. Check a replacement
against both [bridge withdrawals](../../modules/bridges/test/integration/crosschain.test.ts)
and [fork nonces](../../modules/sim/test/integration/commands/fork-nonces.test.ts)
before changing CI. The interrupted second mutation sample has 95 results.
The [focused checks](mutations.md#interrupted-run-and-focused-checks) cover
the remaining observed misses from that run.

- **Execution and review.** [Cancellation tests](../../packages/core/test/unit/evml/execute-transaction.test.ts)
  reproduced success after cancellation when a runner returned a late
  action result or finished without dispatching. Both paths now check the
  signal again. Cancellation cannot undo an action already submitted.
  [Clear signing](../../packages/core/test/unit/clear-signing/describe.test.ts)
  falls back to the ABI when labels for the decoded value conflict or are
  malformed. Identical aliases remain valid.
- **Collections.** [Typed row tests](../../modules/lang/test/integration/helpers/typed-collections.test.ts)
  exercise selecting a fixed row, counting its elements, summing signed
  values and reversing strings. [Differential tests](../../modules/lang/test/integration/helpers/collection-inputs.test.ts)
  compare byte lengths, repeated reversal and deduplication on nested data.
  Plain `@len` counts UTF-8 bytes for text and decoded bytes for byte values.
  [Compiled indexing](../../modules/lang/test/unit/abi-values.test.ts)
  evaluates the source once and requires an explicit selection when a call
  returns multiple values. The local EVM also checks the second of two
  nested arrays.
- **Contract matching.** [Bytecode tests](../../modules/contracts/test/unit/verification.test.ts)
  reproduce two false matches. The verifier now rejects incomplete bytes
  and only strips a metadata suffix when some program precedes it.
- **Local verification.** The final unit and script run passed 5,319 tests
  with three skips. The four-worker integration run reported 4,721 passes,
  one skip and three failures. The nested array case passed after the
  compiler fix and the CoW Gnosis read passed on retry. Counting each test
  once after reruns gives **4,724 integration passes and one skip across
  two Anvil versions**. Only bridges used 1.7.1 for that total. The other
  28 workspaces used the CI nightly. Forks used cached public reads with
  all transactions confined to local nodes. All 58 Playwright tests,
  module sync, lint, 106 build tasks, 105 type checks and the packed
  package checks passed, including 83 Node imports, CLI validation and
  TypeScript consumers.

### Earlier session

The previous session's long run lasted from 23:21:27 on 31 December to **06:02:08 on 1 January 2027**, Madrid time (CET, UTC+1). The last Safe edit was at 06:01:21, the Safe suite finished at 06:01:46 and the last tool result arrived at 06:01:57. The session ended before its wrap-up. The times come from the session events and file timestamps, rounded to seconds.

### Follow-up on the WIP branch

The local follow-up used Bun 1.5.0, Node 26 and Anvil 1.7.1. The frozen
install passed. The focused run passed 250 Safe tests, 174 bridge and relay
tests and 69 interpreter and worker tests. Type checks for Safe, bridges,
sim and core passed, as did Biome on the changed TypeScript files. The
original full-suite figures below predate these changes.

1. **Safe verification.** [Local execution tests](../../modules/safe/test/integration/batched-execute.test.ts) exercise direct and parent-wrapped upgrades with and without a handler reset. They check the singleton, handler, enabled module and nonces. Three mismatched migration targets now stop before dispatch. Nested signing checks the owner's installed handler when the older Safe requires the legacy check. Custom handlers still use the owner version as a heuristic. The second pass verified six upgrade-related cases on a Gnosis fork with the CI Foundry version. The repository-wide pass below subsequently ran all 151 Safe integration tests.
2. **Mutation triage.** See the [focused reruns](mutations.md#focused-reruns). The second pass below covers signing review, interpreter outcomes, approvals and smart compilation. Preserve a minimal failing case for each observable defect.
3. **Simulation rollback.** [Local withdrawal tests](../../modules/bridges/test/integration/op-rollback.test.ts) reproduced a payout surviving a reverted batch. A fork-only escrow now executes the withdrawal inside the batch. Revm and EthereumJS both rolled it back and allowed direct and batched retries. Revm also checked messenger success and failure. The [cross-chain suite](../../modules/bridges/test/integration/crosschain.test.ts) subsequently exercised the real portal and messenger on local forks. See the Anvil version constraint below.
4. **Fill the release gaps below.** Compare a corpus of existing scripts with the previous release, check migration with a third-party module and document intentional changes. Get independent review and explicit authorization for any external wallet rehearsal or publication.

### Signing, receipts and smart batches

The second pass reproduced each defect before changing production code.
The [mutation notes](mutations.md#signing-and-smart-batch-follow-up) cover eight more focused checks.

- **Review.** [Terminal tests](../../apps/evmcrispr-terminal/test/runs/action-summary.test.ts) preserve the outer transaction or typed signature request alongside the Safe plan. Review shows each requested signer. Both the terminal and [core](../../packages/core/test/unit/clear-signing/details.test.ts) recover fixed calls from the compiled ERC-8211 inputs, including raw sends, native value and unlimited token approvals. Runtime reads and conditional calls still need execution.
- **Receipts.** [Interpreter tests](../../packages/core/test/unit/interpreter/boxes-run.test.ts) check that a revert or inconsistent log in a fetched receipt stops the next wallet request. A single transaction hash without a status triggers receipt collection. The final hash alone cannot confirm a multi-transaction batch. [Batch tests](../../packages/core/test/unit/evml/execute-batched.test.ts) compare log block numbers and transaction indices with the individual receipts before merging.
- **Approval and rollback.** [Approval tests](../../packages/sdk/test/unit/approvals.test.ts) require evidence of both simulated approvals before skipping a reset. A [caught smart command](../../packages/core/test/unit/interpreter/smart-batch.test.ts) now restores the prior cross-chain flag, including when a previous step already needs cross-chain routing.
- **Simulation.** The public Gnosis RPC returned zero for PREVRANDAO through `eth_simulateV1` with `prevRandao` at block 50,086,000. Both `eth_call` and the same simulation with `random` returned the pinned block’s mix hash. The [RPC engine](../../modules/sim/src/lib/rpc-backend.ts) checks reported mix hashes and retries with the other field after a mismatch. A second mismatch aborts the simulation and rolls back its changes. A node that omits the mix hash still gives no evidence to check. [Mock tests](../../modules/sim/test/unit/rpc-backend-node.test.ts) exercise single and batched reads and a failed send followed by another send.

The fork checks used Anvil `1.10.2-nightly` at the CI commit
`3e21718f4ac6c92c4e1867ddbe84ae9610e8317b`. The public Gnosis endpoint
rate-limited uncached runs. A temporary wrapper used `serveRpcCache` from
`scripts/rpc-cache.ts` at block 50,086,000 and spaced uncached requests
220 ms apart. An explicit RPC override normally bypasses that cache.
The six [Safe fork tests](../../modules/safe/test/integration/safe.test.ts)
matched `upgrade|migration|nested`. They covered migration, missing
dependencies, singleton choice, handler preservation and module guards.

The second pass finished with **5,250 unit tests passed, three skipped
and zero failures** across the workspaces and root scripts. Two skips
limit a 600-slot replay test to Revm. The third needs a sibling
`evml-reference` checkout. The root value tests now resolve
`@evmcrispr/modules` on an isolated install through the dependency
maintained by `scripts/sync-modules.ts`. Frozen install, module sync
and repository type checks passed. Generate workspace types and build
the editor before type checking a fresh checkout. The full integration
matrix and the original 500-site mutation sample were not rerun.

### Repository-wide follow-up

**Keep the stable release on hold.** All 29 integration workspaces were
exercised in groups with retries. Counting each suite once gives 4,708
passes and one skip **across two Anvil versions**. A run using only
the CI pin still fails the direct Arbitrum withdrawal.

- **Anvil compatibility.** The CI nightly ran 151 Safe, 216 simulation
  and 76 CoW integration tests successfully. It intercepts calls at
  ArbSys (`0x64`) on chain 42161 even after `anvil_setCode`. A local
  call to trivial return code at that address gave `PrecompileError`
  on chain 42161 and the expected value on chain 100. Gas estimation
  failed before a misleading balance error. The simulator now reports
  the precompile problem directly. Revm and EthereumJS execute the
  withdrawal. Anvil 1.7.1 passed all 139 bridge tests, including the
  22 cross-chain tests. Keep the CI case enabled and verify both ArbSys
  and contract creation via `eth_simulateV1` before changing the pin.
- **RPCs and fixtures.** Forks used cached public chain reads with
  transactions confined to local nodes. CoW exercised Ethereum, Gnosis,
  Polygon, Base and Arbitrum. The Gnosis provider rejected a hash-pinned
  simulation at block 50,085,000 with `-32602` and accepted the same
  request by number. The [test proxy](../../scripts/rpc-cache.ts)
  checks the canonical hash before and after the retry. Explicit RPC
  overrides normally bypass the proxy. The old EEZ recordings lacked
  system contract reads and the public node had pruned that history.
  Both recordings were refreshed using the [fixture procedure](../../modules/eez/test/forks.ts).
  All 91 tests passed on replay with upstream access disabled and zero
  missing reads.
- **Regression coverage.** A caught smart command now removes only
  snapshots created by its discarded steps. Reusing an earlier amount
  keeps its original read and decimal scale. CoW checks registration
  ranges, transaction positions, settlement receipts and the types of
  orderbook and indexer fields. Bridge receipts check transaction indices.
  Across quote mocks are reset after each test. See the [nine additional
  mutation checks](mutations.md#receipt-simulation-and-callback-follow-up).
- **Local checks.** Frozen install, module sync, build, 105 type-check
  tasks, lint and all 58 browser tests passed. The unit and root suites
  reported 5,265 passes and three skips. Two skips are backend-specific
  replay cases. A declaration comparison and the integration ABI vector
  comparison require a sibling `evml-reference` checkout. The standard
  module's type check now waits for four imported modules' declarations.
  EEZ declares two missing test dependencies. A separate 60-second
  TypeScript/Rust parser comparison used seed 812 and passed.
- **Compatibility.** A clean npm project installed 34 local tarballs
  with independently resolved dependencies. It loaded 83 entry points,
  checked CLI and TypeScript consumers and compiled a standalone module
  using the value migration guide. Its address helper returned text and
  produced the expected viem calldata. Of 772 unique documentation
  examples from v0.11.1, the sole parser acceptance change was a
  non-executable `def` grammar placeholder that the old interpreter
  rejected at runtime. Both versions prepared 23 examples offline with
  matching output and three matching transactions. One capture example
  newly prepared successfully. Expand this comparison with complete
  scripts that have their required modules, bindings and chain state.

### RPC rollback and address resolution

The next local run collected passing coverage for all 65 suites. Lending
and ENS needed an alternate Ethereum read endpoint after HTTP 403 responses.
Bridge tests used Anvil 1.7.1, the other suites the pinned nightly. Running
the [fork nonce tests](../../modules/sim/test/integration/commands/fork-nonces.test.ts)
on 1.7.1 produced eight failures out of 27, including contract creation
and PREVRANDAO checks. Neither version alone has passed the full matrix.

- **Delegatecalls.** The simulator used to replace a library at the address
  it used to park the sender's code. A caught revert also erased unrelated
  code there. [Eight new cases](../../modules/sim/test/integration/commands/delegatecall.test.ts)
  failed across Anvil, Revm, EthereumJS and RPC. The stub now uses an empty
  address distinct from the target. All 30 cases passed after the change.
- **RPC simulation.** A missing response or a failed balance lookup left
  the rejected transaction in the next replay. A truncated history could
  produce an apparent success. The [scripted node tests](../../modules/sim/test/unit/rpc-backend-node.test.ts)
  check the next request, prior history and nonce. The backend checks
  response lengths, commits only after computing the receipt and rejects
  failed reader calls instead of caching their revert data. Malformed
  parameters fail individually. [Batch tests](../../modules/sim/test/unit/batch-fetcher.test.ts)
  cover repeated IDs, mismatched IDs and missing results.
- **Superfluid.** A list could map the editor's quoted `symbol:address`
  completion to another token. The [helper tests](../../modules/superfluid/test/unit/token.test.ts)
  check the prepared transaction destination, a stale choice, duplicate
  symbols and unrelated malformed entries. A qualified choice must still
  match the list. A bare address keeps its underlying-token lookup.
- **Source verification.** [Blockscout tests](../../packages/sdk/test/unit/contract-verification.test.ts)
  reproduced single-file records accepting malformed or conflicting library
  addresses. The legacy and multi-file paths now share validation.

See the [new mutation checks](mutations.md#second-sample-on-the-wip-branch)
for the snapshot boundary and the focused retests.

## Assessment against the plan before the candidate rehearsal

| Workstream | Evidence | What remains |
| --- | --- | --- |
| 1. Differential testing | Strong targeted evidence. A minute of parser comparisons, 256 generated ABI cases exercised via interpreter and live EVM against viem, and comparisons across three simulation engines. | Expand across helper families and Solidity fixtures. Expand previous-release execution coverage. Keep a record of intentional differences such as `facesDiffer`. |
| 2. Property tests | Partial. The session reported 40,000 numeric conversion checks. The branch includes seeded ABI vectors and regressions for round trips, scoping, ordering, limits and failure handling. | Make the broader generators reproducible in CI. The evidence does not establish a full sweep of each proposed property, especially nested collections, tuple reconstruction and scoped context restoration. |
| 3. Mutation tests | Baseline complete. All 65 coverage suites ran. One 500-site sample caught 377 changes, missed 119 and left four inconclusive. The runner now separates infrastructure failures. | Triage and rerun. These counts precede many later fixes. They cannot measure the final branch's defect rate. |
| 4. Representative scripts | Strongest area. Real contract calls on local forks exercise Safe, Aragon, lending, swaps, vaults, approvals, governance, bridge claims and live assertions. All 29 integration suites passed together on the handoff run. | Map scenarios to every supported module and remaining outcome paths. Recheck rollback and nested execution. |
| 5. Production rehearsal | Local portion passed. Clean frozen install, build, tarball checks, CLI output, TypeScript consumers and production browser tests including mobile layouts. | Hosted CI, a real-wallet testnet rehearsal, independent signing review and RC feedback are still unverified. |

**Release gates.** Local checks provide evidence for the CI and packaging criteria. The repository package test links third-party dependencies. The separate npm rehearsal resolved them independently. Browser tests mock wallets and chains. No complete compatibility comparison, all-module sign-off, external review, release candidate or publication is recorded. Keep the [nine original criteria](plan.md#original-release-criteria) open until their evidence is recorded.

## Reproduce from a fresh machine

```sh
git clone --branch wip/evml-release-checks-2027-01-01 https://github.com/EVMcrispr/evmcrispr.git
cd evmcrispr
git diff --stat 00c31726e..c16355bc3
```

Read [AGENTS.md](../../AGENTS.md). Use Bun 1.5.0, Node 26 and the Foundry nightly pinned in [CI](../../.github/workflows/ci.yml). Provide RPC access locally with `VITE_DRPC_API_KEY` or `EVMCRISPR_RPC_URL_<chainId>` overrides for the networks being exercised. Some unit tests need a Gnosis fork. The branch carries no local environment file. Keep wallet secrets out of the test environment.

```sh
bun install --frozen-lockfile
bun scripts/sync-modules.ts --check
bun run build
bun run test:packages
bun run lint
bun run type-check
VITE_PINATA_JWT='' bun run test:unit
VITE_PINATA_JWT='' bun run test:integration --no-cache --jobs 4
(cd apps/evmcrispr-terminal && bunx playwright install --only-shell chromium && bun run test:e2e)
```

For the most recent changes and the differential tests, run these separately.

```sh
bun run test:integration --no-cache --jobs 1 safe cow
EVML_FUZZ_MS=60000 bun test --timeout 100000 packages/core/test/unit/evml/reference-parser.test.ts
EVML_ABI_ROUNDS=256 bun run test:integration --no-cache std
bun run test:coverage --jobs 5
bun run test:check --reuse --sample 500 --seed 811 --jobs 2
```

The test runner filters by workspace path. `--no-cache` disables skipping unchanged suites. RPC reads still use the daily per-chain cache. Rebuild coverage on the machine that runs mutations. Use two workers for mutation tests because a larger run exhausted local ports. Each changed source tree can give a different sample with the same seed.

## How to continue the investigation

- Reproduce the observable problem first. Write a failing test in the affected package. Test the successful case and the refusal or revert, including whether the next wallet request occurred. Fix the shared conversion or dispatch path when multiple commands share it.
- For a live value, compile and **execute** the operand against mocks on Anvil. Compare the returned bytes or state with plain evaluation and an independent expectation. See the [seeded ABI tests](../../modules/std/test/integration/helpers/abi-live-vectors.test.ts) and [replacement tests](../../packages/core/test/integration/replacements.test.ts).
- Compare review text and calldata to the captured wallet request. For nested transactions check the inner event, address, nonce, balance or permission after execution. Pause mining to test cancellation and replacement. Use mock services for invalid replies, timeouts and cancellation races.
- Use forks and mocks. `interpret()` with no action callback still reads RPCs and quotes. Supplying `onAction` enables execution even for a logging callback. The prior session reported that old IPFS tests pinned the fixture strings “This should be pinned in IPFS” and “hello world” on Pinata. The tests now use a local mock. No pins were removed.

## Validation at the handoff

| Check | Result |
| --- | --- |
| Frozen install, build and package checks in a clean snapshot | 106/106 build tasks, 83 Node imports, CLI, documentation and TypeScript consumers passed. |
| Lint | Clean snapshot passed. The original workspace also contains unrelated untracked drafts that cause lint errors. |
| Types, unit and script tests | 105/105 type tasks, 66/66 unit tasks with normal cache reuse and 165 script tests passed. Two existing backend-specific cold-read cases were skipped. |
| Integration | First uncached run passed 27/29. Three Safe CLI subprocess checks failed during a temporary disk quota incident and a Polygon CoW request timed out. The exact cause of the CLI exits was unconfirmed. Both passed serially (141 Safe, 76 CoW). Final uncached run passed 29/29 with eight workers. |
| Browser | The temporary copy hit its disk quota while building browser assets. After clearing that copy, the production browser run in the workspace passed 58/58. |

## Git boundaries

`origin/next` was `0e0e01f52` at handoff. The local base `00c31726e` already contained 16 thematic commits including the EVML value migration. They are ancestors of this branch. The previous session's 651 files, including changes under 220 test paths, form seven further commits ending at `c16355bc3`. Their combined tree matches the selected pre-grouping snapshot `68e5edc5b3d6e9dd34853dbda3dd20fa2f2b17fa` exactly. The final documentation commit only adds this handoff directory. Review the seven changes as a set. Intermediate commits were not independently built.

The branch excludes the pre-existing edits to the root and EVML README files, older untracked plans, drafts, experiments, local caches and raw session logs. The original checkout stays on `next` with its working files and index intact. Continue from the WIP branch on the other machine.
