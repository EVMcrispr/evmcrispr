# Revm audit for fork composition and Frames

1 January 2027 · Companion to the [execution design](../superpowers/specs/2027-01-01-execution-state-design.md#backend-capabilities).

**Upstream validation.** [Revm PR #3839](https://github.com/bluealloy/revm/pull/3839)
addresses [issue #3838](https://github.com/bluealloy/revm/issues/3838).
The two-transaction test below failed on upstream `main` at `61eb0f231`
and passed with the patch from `e9f74e62d` applied. All 30 database library
tests passed with the patch. The [validation comment](https://github.com/bluealloy/revm/pull/3839#issuecomment-8282636372)
records both slot values before and after the patch. The current
EVMcrispr wrapper does not merge forks with `CacheDB::flatten()`. This
finding constrains how we build that feature.

**Since this audit.** EEZ calls are composed on Revm, without layered forks
or `flatten()`: a trial runs on the fork and a copy from before it is put
back. The backend's `runBlock` runs each transaction by itself under one
block header, so a cold read replays only the one that met it. The calls come
from a [tracer of our own](../../modules/sim/rust/src/trace.rs) over Revm's
inspector interface, instead of `revm-inspectors`: the composer needs one
trace format, and it adds 44 KB to the WebAssembly file. The
[EEZ suite](../../modules/eez/test/integration/sim.test.ts) runs each case on
Revm and on Anvil, from the same recording.

## Scope and evidence

I compared the working copy of [revm-sim](../../modules/sim/rust) on
`next` at `d46a71633`, including the local release-review nonce fix,
with [Frames at 5657cd29e](https://github.com/EVMcrispr/evmcrispr/tree/5657cd29e/modules/sim/rust).
Both pin Revm 43.0.3 and resolve revm-database 43.0.1. I checked the
installed source against the public upstream APIs and used temporary
copies for the experiments. The probes did not send transactions or
contact a chain.

| Check | Result |
| --- | --- |
| Rust tests, separate target directories | 18 passed in the working copy, 20 passed on Frames |
| `cargo check --target wasm32-unknown-unknown` | Both wrappers passed with their lockfiles |
| Bundled WASM, two senders calling the same counter | Both saw block 45,900,001 and timestamp 1,700,000,012. The counters were 1 and 2. A separate reverting second call left the first write in place |
| Revm `transact_many_finalize` with success, revert, success | Three outcomes, two transfers, sender nonce 3 in the returned state. The underlying database nonce stayed 0 before commit |
| Borrow `&mut self.db` in the working wrapper's ordinary execution path | All 18 tests passed and the WASM target checked |
| `revm-inspectors` 0.44.1 with Revm 43.0.3 | A native trace exposed a successful parent and a reverting child, including the child's address and return word 42. The probe passed WASM type checking |
| Nested cache discard and merge | Discard preserved the parent slot. Flatten lost the parent slot, both with direct inserts and with actual EVM writes |
| Additional Frames checkpoint probes | Block changes and an explicit nonce override survived rollback. See below |

The inspector experiment used the cached 0.44.1 release. Its browser
runtime behavior, built asset size, trace cost, compatibility with the
Frames inspector and full EEZ replay still need testing. The existing
WASM counter experiment did not use this inspector.

## Backend history and clock checks

These follow-up probes used isolated local nodes and the working copy on
`next`. They sent no transactions to public networks. The RPC adapter used
Anvil's implementation of `eth_simulateV1`. Other providers and Tenderly
were not tested here.

| Backend | Read back a local transaction, receipt and logs | Consecutive blocks with equal timestamps | Top-level revert with an explicit gas limit |
| --- | --- | --- | --- |
| Revm and EthereumJS | Only the immediate synthetic receipt was available | Yes, with explicit mining | Threw, preserving height and nonce |
| RPC | Only the immediate synthetic receipt was available | The test node accepted equal times directly. The adapter enforces increasing times | Withdrew the call, preserving height and nonce |
| Anvil 1.5.1 | Yes, including after dump, reset and reload | Yes | Mined a failed receipt and advanced height and nonce |
| Hardhat 2.28.6 and 3.17.0 | Yes, through snapshot and revert. Neither supported `hardhat_dumpState` | Only with `allowBlocksWithSameTimestamp` enabled in these tests | The send threw, yet the node mined a failed receipt and advanced height and nonce |

**History isolation.** Pin a fork at N, then send distinct transactions
at N+1 on the fork and its upstream. Query each hash and the logs spanning
the pin. The three adapters forwarded history lookups upstream, returning
the foreign transaction, receipt and log. Both Hardhat versions returned
the foreign transaction and receipt by hash. Anvil returned the foreign
transaction only. Anvil and Hardhat kept the foreign event out of the log
range. Check membership in the fork's block even for native history.

**Clock.** Manually advancing the Revm and EthereumJS adapters by four
blocks with elapsed times of 0, 0, 0 and 1 seconds gave those same offsets
from the initial timestamp in a contract reading `TIMESTAMP`. This checks
what the engines can express. The proposed automatic clock still needs
implementation. The RPC adapter's [block builder](../../modules/sim/src/lib/rpc-backend.ts)
currently starts at 12 seconds and advances by at least one second.

**Reverts.** Install a contract containing `0x5f5ffd`, send a transaction
with gas limit 131072, then read the head and the sender's nonce. Even
when the send throws, inspect the new block and look up its transaction's
receipt. A thrown error alone cannot tell the runtime whether the
transaction was mined. The existing [backend suite](../../modules/sim/test/unit/backend-suite.ts)
also requires a failed attempt to discard its temporary nonce override
and balance top-up.

## What to reuse

1. **Transaction execution.** Use individual `transact` calls under one
   block header. The pinned release supports the multi-transaction
   probe above, but upstream [deprecated the batch APIs in #4014](https://github.com/bluealloy/revm/pull/4014).
   An EVM revert
   is a transaction result. A validation or database error can instead
   abort the API call. Inspect every result before accepting a composition.
   A disposable trial must discard all effects. For a real simulation,
   apply the composer's failure rules and account for gas and nonces.
   The [current wrapper](../../modules/sim/rust/src/exec.rs) charges
   explicit fees itself, overrides nonces and commits only successes.
   Replacing that path wholesale with a multi-transaction commit would
   change behavior.
2. **Tracing.** Prototype the existing [TracingInspector](https://docs.rs/revm-inspectors/latest/revm_inspectors/tracing/struct.TracingInspector.html)
   behind the typed SDK trace API. Exercise nested calls, creations,
   revert data and temporary code and balance overrides used by
   [EEZ](../../modules/eez/src/utils/forkComposer.ts). Frames already
   uses an [inspector](https://github.com/EVMcrispr/evmcrispr/blob/5657cd29e/modules/sim/rust/src/frame.rs)
   for execution rules and gas. Its account and storage deltas alone
   cannot describe the call tree. Preserve those rules when adding traces.
3. **Borrowed database.** The comment in `Fork::execute` about moving
   the cache into the EVM predates the pinned API. Compute the block
   environment before borrowing the database and build the EVM with
   `.with_db(&mut self.db)`. Keep recording, retry and nonce cleanup.
   The experiment covered the ordinary wrapper only.
4. **Cold reads.** Keep [MissDb](../../modules/sim/rust/src/db.rs) and
   the [TypeScript replay loop](../../modules/sim/src/lib/revm-backend.ts).
   They batch absent accounts and slots, fetch from the pinned base,
   discard speculative results and retry. The pinned upstream
   [async database implementation](https://github.com/bluealloy/revm/blob/6b2e655b91f21c3a21770bed78def5b379ed1d17/crates/database/interface/src/async_db.rs)
   uses coroutine stacks and Tokio. It offers no demonstrated drop-in
   replacement for this browser workflow. See also the earlier
   [WASM discussion](https://github.com/bluealloy/revm/issues/554).
   Benchmark replay counts, RPC requests and memory before proposing
   a separate example upstream.

## What belongs in EVMcrispr

- Reuse the Frames account journal for nested rollback after preserving
  the working copy's nonce fix. In a separate test on Frames, I seeded
  nonce 0, opened a checkpoint, submitted a reverting call with nonce 7
  and reverted the checkpoint. The nonce remained 7. The working copy
  restores the previous nonce before applying successful writes and has
  a regression for the reverting call. Retest both ordinary transactions
  and transactions inside a checkpoint after merging.
- The Frames checkpoint records account changes. Mining two blocks after
  a checkpoint and rolling it back left block 45,900,002 instead of
  45,900,000. For nested forks, also checkpoint the block and clock,
  applicable rules, synthetic receipt counters, task state and relay
  queues. Restore state on every touched chain on trial exit, failure
  or cancellation. Never expose a discarded trial's receipts as final.
- Build the composition adapter around the existing EVM primitives.
  Include transaction ordering, cumulative gas, per-transaction receipts,
  block-wide log indices and retry isolation. Verify that a cold-state
  replay cannot apply an earlier successful transaction twice. Compare
  EEZ results with Anvil on the same recorded inputs before advertising
  the capability.
- Keep the EEZ operator policy, fork session lifecycle and experimental
  Frames rules local. No maintainer request is needed to start using
  the existing generic interfaces.

## Upstream regression case

The [pinned cache implementation](https://github.com/bluealloy/revm/blob/6b2e655b91f21c3a21770bed78def5b379ed1d17/crates/database/src/in_memory_db.rs)
replaces complete account entries from the outer cache. The test below
uses a contract that stores the first calldata word at the slot given by
the second. The child writes slot 1 without reading slot 0. After the
merge, slot 1 is 7 and slot 0 reads 0 instead of 42.

Run this in a temporary copy of `modules/sim/rust` as
`tests/flatten_probe.rs` with `cargo test --locked --test flatten_probe`.
The last assertion fails on the pinned version. A proposed upstream fix
should also cover overlapping slots, explicit storage clearing, deleted
accounts, recreation and nested discard. An unconditional union of slots
could resurrect cleared storage.

```rust
use revm::{
    context::TxEnv,
    database::InMemoryDB,
    primitives::{bytes, Address, TxKind, U256},
    state::{AccountInfo, Bytecode},
    Context, Database, ExecuteCommitEvm, MainBuilder, MainContext,
};

#[test]
fn committing_a_child_preserves_the_parents_unrelated_write() {
    let caller = Address::repeat_byte(0x11);
    let contract = Address::repeat_byte(0x22);
    let mut parent = InMemoryDB::default();
    let code = Bytecode::new_legacy(bytes!("6000356020355500"));
    parent.insert_account_info(
        contract,
        AccountInfo {
            code_hash: code.hash_slow(),
            code: Some(code),
            ..Default::default()
        },
    );
    let write = |nonce, slot: u8, value: u8| {
        let mut data = [0; 64];
        data[31] = value;
        data[63] = slot;
        TxEnv {
            caller,
            kind: TxKind::Call(contract),
            nonce,
            gas_limit: 100_000,
            data: data.to_vec().into(),
            ..Default::default()
        }
    };
    assert!(Context::mainnet()
        .with_db(&mut parent)
        .build_mainnet()
        .transact_commit(write(0, 0, 42))
        .unwrap()
        .is_success());
    assert_eq!(
        parent.storage(contract, U256::ZERO).unwrap(),
        U256::from(42)
    );
    let mut child = parent.nest();
    assert!(Context::mainnet()
        .with_db(&mut child)
        .build_mainnet()
        .transact_commit(write(1, 1, 7))
        .unwrap()
        .is_success());
    let mut merged = child.flatten();
    assert_eq!(
        merged.storage(contract, U256::from(1)).unwrap(),
        U256::from(7)
    );
    assert_eq!(
        merged.storage(contract, U256::ZERO).unwrap(),
        U256::from(42)
    );
}
```
