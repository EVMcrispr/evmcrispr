# EVML 0.12.0-rc.0 rehearsal · January 1, 2027

This is a local candidate for review. The typed module API is a breaking
change, so the rehearsal used the next minor version on the 0.x line.
No release tag, registry publication or production deployment was made.
The branch keeps its existing manifests.

## What ran

- The six thematic commits ending at `5d1bbfbe` reproduce the original
  160-path working tree. Git reported no difference against tree
  `25793362ee82cc1711d6f0121c14d198b4c4e1de`.
- A separate AI reviewer inspected the signing paths, reproduced the
  discrepancies with mocks, and retested the original examples. The
  follow-up also identified a duplicate simulated confirmation. This
  review does not provide human approval or exercise a real wallet.
- `5a8494d6` pins the reviewed account while a run acquires locks. It shows
  nonce, gas limit, fee caps and literal inputs alongside live reads.
  Conditional approvals are recovered from the encoded branch. The
  [summary tests](../../apps/evmcrispr-terminal/test/runs/action-summary.test.ts)
  distinguish zero from unlimited approval. Fixed strings and bytes32
  follow their ABI types. Ordinary proxy initializers now accept typed
  address and bytes arguments.
- `152cde14` shares Safe signing payload construction with the preview,
  keeps simulated approvals separate from signing and reuses an offline
  confirmation only for the corresponding bound output. The
  [Safe tests](../../modules/safe/test/unit/offline-commands.test.ts)
  compare the simulated and intercepted requests, including the chain,
  Safe, recipient, nonce and value. Tests stop before a real signature
  or service write.
- The [hosted main workflow](https://github.com/EVMcrispr/evmcrispr/actions/runs/53152502695)
  passed at `b0b84e04` after aligning the review dialog and run manager
  test wallets. Use [the PR checks](https://github.com/EVMcrispr/evmcrispr/pull/89/checks)
  for later revisions. The separate sampling workflow is informational.
- The pinned Anvil nightly `3e21718f` passed all 65 coverage suites,
  including 29 integration suites across 27 modules, using a local cache
  of read-only RPC responses. After the additional regressions in
  `bbe4f667`, 5,518 unit and script tests passed. Two backend-specific
  cold-state tests were skipped on RPC and EthereumJS.
- The [targeted review](targeted-triage.md) records 17 further catches,
  including both formerly inconclusive IDs. It explains all 40 survivors.

## Reference checks

The sibling `evml-reference` checkout at `232e8ec` described only arrays
for Lang's `len` and `len!`. Local commit `455990c` synchronizes these two
declarations with the documented array, string and bytes inputs. The
independent ABI vectors already matched. The reference's full `./check.sh`
passed with Rust 1.101.0, including 22 tests, the Alloy comparisons and a
reproducible 102,864-byte WebAssembly build. Its SHA-256 matched the
embedded parser. The one-minute parser comparison passed with seed 1.
The live ABI comparison passed 256 rounds against viem.

The cross-repository checks are conditional in standalone CI. Reproduce
them with both checkouts present and a configured local integration fork.

```sh
(cd ../evml-reference && ./check.sh)
bun test ./scripts/test/reference-declarations.test.ts
EVML_FUZZ_MS=60000 bun test --timeout 100000 ./packages/core/test/unit/evml/reference-parser.test.ts
EVML_ABI_ROUNDS=256 bun scripts/with-anvil.ts bun test --timeout 180000 ./modules/std/test/integration/helpers/abi-{boundaries,live-vectors}.test.ts
```

## Independent installation and compatibility

The rehearsal exported `152cde14` to an isolated directory and installed
the frozen lockfile. Only in that copy, it set the 34 public package
versions to `0.12.0-rc.0`, refreshed the workspace metadata and ran the
build, package checks and production browser tests. All 106 build tasks
and 58 browser tests passed. Subsequent changes were tests and documentation.

An independent npm project installed all 34 Bun tarballs with lifecycle
scripts disabled and a separate npm dependency resolution. No public
workspace package was linked or at another version. Both experimental
modes loaded 83 Node entries, checked documentation and exercised piped
CLI validation. The CLI reported `0.12.0-rc.0`. A standalone checksum
helper was compiled and run against each version. The migration changes
positional module registration to a definition object and returns
`text(account.checksum)` as described in the [migration guide](../evml/value-migration.md).
Both gave the expected viem string calldata. The old declarations required
bundler resolution. The candidate passed strict NodeNext checking. This
was a purpose-built consumer, not a third-party maintainer's sign-off.

Of 772 unique v0.11.1 documentation snippets, 584 parsed on the old npm
release and 583 on the candidate. The one change was the non-executable
`def` grammar placeholder. The same 23 runnable offline examples produced
matching output and three matching actions. The candidate also prepared
one capture example. A separate ABI decoding example could succeed on
either version when a selector lookup was available. The final replay
disables external lookups and excludes that example from offline counts.
Many documentation fragments need bindings or services and are unsuitable
as standalone scripts.

The [complete-script comparison](../../scripts/release/compatibility.mjs)
adds 128 scripts across 16 numeric boundaries. It loads Lang and Token,
sets variables, checks transfers, approvals, arrays, tuples and ordered
sends, then reads and writes a mock contract on a fresh loopback Anvil.
Both installations matched viem and each other for 144 actions, including
targets, calldata, order and native value. Each also passed 16 receipt
and storage checks. Only the storage scenarios sent transactions.

To repeat, copy the script into two separate npm projects with viem 2.56.8
and matching versions of Core, SDK, Std, Lang and Token. Install 0.11.1 in
one and the candidate tarballs in the other. Run from their parent directory
with Anvil in PATH and new output filenames.

```sh
(cd previous && node compatibility.mjs observed.json)
(cd candidate && node compatibility.mjs observed.json)
cmp previous/observed.json candidate/observed.json
```

## Release decision

Keep the draft unmerged. A maintainer still needs to review the signing
changes, rehearse the wallet interaction on a testnet and evaluate feedback
from candidate users. This sample cannot establish complete compatibility
for all external modules or every chain and wallet combination.
