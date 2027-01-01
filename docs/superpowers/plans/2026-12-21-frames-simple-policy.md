# Simple Frames policies implementation plan

> **For agentic workers:** Use Superpowers subagent-driven-development or executing-plans. Track each step here.

**Goal** — Support a shared ETH allowance across three destinations and verify coexistence with Safe{Policies} on the local Safe7579 fixture.

**Architecture** — Extend the existing treasury executor and offline reviewer with a versioned encoding. Keep the existing single treasury format byte-compatible. Independently exercise Safe's transaction and module guards in the batch execution body.

**Tech stack** — Solidity 0.8.28, pinned Safe guard artifacts compiled with 0.8.30, TypeScript, viem, Bun, Anvil and revm.

**Spec** — [Simple policies](../specs/2026-12-21-frames-declarative-policy-design.md) plus the approved two-guard compatibility test.

## Global constraints

Local chain 31337, no public sends. One to three keys, one to three recipients, one to eight transfers. Keep combined approval, empty nonce keys, fee and cumulative caps, fresh revisions, original APIs, ERC-4337 and PQ review-only behavior. No generic calls or new rule language in the ERC.

## Task 1. Review and enforce ordered recipient selections

Files in `modules/frames` are `src/treasury.ts`, `src/index.ts`, `test/unit/treasury.test.ts`, `test/integration/treasury.test.ts` and `contracts/TreasuryExecutor.sol`.

- [x] Add failing tests for `reviewTreasuryBatch` and `treasuryModuleAction` accepting `RecipientGrant = Omit<TreasuryGrant,"treasury"> & {recipients: readonly Address[]}`. Fix version 1 ID and signing bytes as vectors before editing. Reject ambiguous grant fields, duplicates, zero and self addresses. Run `bun --no-env-file test ./test/unit/treasury.test.ts` and confirm new cases fail.
- [x] Normalize the new list by numeric address. Use the same grant tuple replacing `address treasury` with `address[] recipients` and setting version 2. Keep the old v1 encoder. Encode ordered zero-based indices as one byte per call with `abi.encode(id, revision, indices, amounts)` using `bytes` and `uint256[]`. Check the recipient set and cumulative allowance before review. Verify both test vectors and new rejection cases.
- [x] Add a signed v2 fixture to each wallet integration test. Confirm installation fails with the v1 contract. Then accept both canonical grant shapes and enforce the v2 index count and range before constructing the expected nested calldata. Check every dispatch destination again in the body. Keep any indexing internal to the sender.
- [x] Assert split payments, rollback, stale revision, wrong index, duplicate votes and removal. Reuse the signed harness and confirm maximum prefixes fit. Example acceptance assertions under a 20 wei grant follow.

```ts
expect(await sim.getBalance(first) - beforeFirst).toBe(7n);
expect(await sim.getBalance(second) - beforeSecond).toBe(12n);
expect(await remaining(sim)).toBe(1n);
expect(proofGas + entryGas + verification.gasUsed).toBeLessThanOrEqual(100000n);
```

- [x] Run `bun --no-env-file test --timeout 60000 ./test/unit/treasury.test.ts ./test/integration/treasury.test.ts`. Commit the reviewer and executor with their tests.

## Task 2. Safe guard compatibility

Use `modules/frames/test/integration/safe-policies.ts`, `modules/frames/test/fixtures/safe-policies.json` and `modules/frames/scripts/sync-safe-policies.ts` for reproducible fixtures. Exercise them from `test/integration/safe-policies.test.ts` with the shared `treasury-fork.ts` harness.

- [x] Pin `safe-research/policy-engine@cc90e15a6579703923ccd3c3b432863cb4f56d3a`, compiler version, settings, license and source hashes. Generate only test creation bytecode. Use the existing native owner path on a disposable Safe. Before installing guards prove both recipient calls succeed.
- [x] Add a failing test where both recipients pass sender verification but the second call must revert. Configure the allowed recipient before activating both guards. Use the module guard first and the transaction guard second through signed owner transactions. Check both guard slots. Show the difference between native and module callers using the same payment targets.
- [x] Verify approved payment, denied payment and a denied second call. Ensure the failure is attributable to policy enforcement, with ordinary ETH recipients and funded wallet. Check balances, logs and grant allowance on rollback.

```ts
expect(validation.success).toBe(true);
expect(deniedBody.success).toBe(false);
expect(await sim.getBalance(first)).toBe(beforeFirst);
expect(await remaining(sim)).toBe(beforeAllowance);
```

- [x] Run the local integration test and commit the fixture and guard results. Keep Safe guards out of VERIFY and ordinary host code.

## Task 3. Verification and documentation

- [x] Document grant encoding, supported variants, measured prefix, guard evidence and limits in `docs/frames-treasury-executor.md`. Review policy and test changes independently.
- [x] From `modules/frames` run `bun --no-env-file test --timeout 60000 ./test/unit ./test/integration`, `bun run type-check`, `bun run lint` and `bun run build`. Check all commands exit zero, run `git diff --check` and commit the documentation. Do not publish.
