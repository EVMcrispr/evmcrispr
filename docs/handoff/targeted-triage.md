# Final review of the seed 812 sample

This is a follow-up to the [targeted unit sample](mutations.md#targeted-unit-sample-on-the-wip-branch).
Use the ID column of [the original table](targeted-mutations.tsv) for the exact
file, expression and replacement. The [first three replays](mutation-replays.tsv)
remain historical records.

| Cumulative result | Caught | Survived | Inconclusive |
| --- | ---: | ---: | ---: |
| Initial run | 344 | 154 | 2 |
| After three follow-ups | 443 | 55 | 2 |
| After focused checks on January 1 | 460 | 40 | 0 |

## New catches

Each unmodified test group passed first. A Bun preload matched the source
and applied one edit in memory. Each catch below produced a named failing
test after the preload logged its ID. These totals combine evidence from
several revisions. There was no new 500-site run.

| IDs | Reproduction and observed difference |
| --- | --- |
| 29, 434 | [Recipe addresses](../../packages/sdk/test/unit/recipe-addresses.test.ts) exercise default and overridden deployments. Constructing zip inside a test turns the old discovery error into a named failure. |
| 151 | [Word callback](../../modules/lang/test/unit/word-callback.test.ts) places both markers in the input. The changed loop misses all three byte offsets. This avoids the missing-marker infinite loop. |
| 130, 234, 378, 266, 479 | [Definition boundaries](../../packages/sdk/test/unit/definition-boundaries.test.ts) compare byte tails with viem, reject duplicate rests and invalid selections, preserve inner scope and remember the origin of a helper. |
| 254, 272, 293, 477 | [Plain actions](../../packages/core/test/unit/interpreter/plain-actions.test.ts) reject a text target before RPC, check the exact send list across continue and break, and resolve the standard zero address. |
| 305, 439 | [Fixed reads](../../packages/sdk/test/unit/abi-numbers.test.ts) reject missing arguments and compare the unwrapped static call with the viem encoding. |
| 395 | [List comparison](../../packages/sdk/test/unit/compare.test.ts) distinguishes zero and one part in 10¹⁹, which print alike. |
| 419 | [Signed words](../../modules/std/test/integration/signed-words.test.ts) checks both the nested comparison and the direct assertion on Anvil. The edit rejects a bytes32 inequality against 0xff before execution. |
| 440 | [Live values](../../packages/sdk/test/unit/live-values.test.ts) require a tuple mismatch diagnostic for a scalar supplied to a one-field tuple. |

## All 40 remaining IDs

These are dispositions by inspection, not additional catches. “Likely equivalent”
depends on the stated invariant. “Coverage gap” means an observable difference
is plausible and no failing test has established it. Neither label establishes
a defect in the unmodified program.

| IDs | Disposition | Evidence or remaining distinction |
| --- | --- | --- |
| 281 | Likely equivalent | All 15 outcome tests passed both ways, including a wait attached before the carrier. On a settled wait, resolve is idempotent. A cycle still needs the direct outcome, so redundant forwarding cannot complete it first. An extra promise subscription is possible. |
| 424 | Likely equivalent | All seven task-end tests passed both ways. The initial failed flag is reset on entry to the first step. Before an entry opens, fail returns early. The flag affects the displayed ending of a task, not authorization of a later send. |
| 97, 202 | Defensive fallbacks | Reservation restoration follows a checkpoint or a captured revert with a callback. Both take a snapshot. Ordinary dispatched transactions are stamped with a chain ID before the read window closes. A custom carrier omitting its chain remains worth testing. |
| 302 | Likely equivalent | The hash list and final receipt exist together. An invalid hash throws before the combined condition. |
| 56, 69, 82, 199, 257, 337, 484 | Likely equivalent | Undefined length and zero both fail the positive-length check. The next core method also begins with InputParam. Signedness does not change equal or unequal word bits. Num reduces fractions before floor correction. Equal operands give zero absolute difference in either order. The extra empty-stack lookup returns no operator and shouldPop returns false. |
| 31, 425 | Defensive bounds | The CBOR reader still requires a recognized key, a valid typed value within the suffix and an exact final cursor. The edits weaken an early check. Retain the guards even if later validation rejects the same malformed inputs. |
| 18, 137, 319, 407 | Optimization coverage gap | String arrays, mixed signed zero, fixed row widths and graph caching can choose different encoding paths. Compare trace counts and encoded size alongside result equality. |
| 79, 341, 359, 385 | Reporting coverage gap | Observe delayed entry reveal, assertion hints, block provenance on non-signing actions and preservation of nested error locations. No changed transfer was demonstrated. |
| 22, 36, 76, 101, 144, 177, 213, 329, 405, 441 | Validation coverage gap | These affect missing operands, prefix placement, arity, tolerance, scalar shape and helper lookup. Earlier validation can reject the same input. A rejection alone cannot distinguish the intended reason. |
| 87, 211, 247 | Definition coverage gap | Exercise absent children, non-helper nodes and a helper compiled under another module. Check which module supplies its bindings. |
| 227, 256, 404, 459, 491 | Compiler coverage gap | Check raw output capture with absent ABI metadata, live collection classification, redundant wrapping of guarded reads, grouping of multiple returns and dynamic lens selection. Compare the selected ABI shape and bytes as well as whether compilation succeeds. |

The most consequential open coverage questions involve the chain fallback
for custom carriers and the compiler's choice of output shape. The original
tests and the targeted checks above did not demonstrate a wrong recipient,
amount or authorization in the unmodified paths. Keep these questions
visible during review.

## Separate GitHub sample

The [informational check at 0df2b9bc](https://github.com/EVMcrispr/evmcrispr/actions/runs/53153411231)
noticed 15 of 20 changes with seed 1798814586. This is a separate sample.
It excluded the Bridges integration suite after a failed control, even
though the main integration workflow passed. Running the Across fee test
immediately before the deposit test reproduced a stale request count of
two. Clearing the mock log before each deposit test passed both orders.

Three of the five misses now have isolated failing tests with passing
controls. The transaction history limit must reject both negative integers
and fractions. Token disperse must reject tagged text even if its contents
spell an address. Contract verification must carry the mirrored constructor
arguments when no explicit override is supplied. The remaining two edits
appear redundant on the current input domain. A variable binding cannot
hold null, so dropping the undefined fallback preserves its value. A
missing HTTP completion field still fails the later collection shape
checks or enters the same partial-key branch. Neither is counted as caught.
