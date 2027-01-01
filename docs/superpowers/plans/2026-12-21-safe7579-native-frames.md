# Safe7579 native Frames implementation plan

> Use Superpowers executing-plans, test-driven development and independent review. Track each step here.

**Goal** — Prove the module limitation and test a reversible singleton for the [approved Safe7579 design](../specs/2026-12-21-safe7579-native-frames-design.md).

**Architecture** — A test-only migration helper changes the proxy’s singleton using a signed Safe transaction. The new implementation has one verification selector and delegates other calls to the original. Use existing Anvil fixtures, viem, Solidity 0.8.28, Bun and revm. Paths below are relative to `modules/frames`.

## Global constraints

Local chain 31337 only, Safe 1.5.0, current 2-of-3 owners or explicitly selected installed K1 validator, no guards or hooks. Signed combined approval, 1–8 atomic ETH payments and a 0.01 ETH fee ceiling. No live upgrades, RPC writes to wallet storage or code, public sends, new host route or ERC-8286 dependency.

## 1. Show the module limitation

- [x] In `test/integration/safe-native.test.ts` deploy the unmodified Safe7579 fixture. Exercise a read-only delegatecall from the enabled module in ordinary and static contexts. Require a trace of Safe’s attempted result log and failure in static execution. Compare with `simulateAndRevert` on a successful nested call. Test the lack of approval before migration.

```ts
expect(ordinary.success).toBe(true);
expect(verification.success).toBe(false);
```

- [x] Run `bun --no-env-file test --timeout 60000 ./test/integration/safe-native.test.ts` and see the unmodified account fail the positive approval check. Keep the missing-selector case as a negative control.

## 2. Change and restore the singleton

- [x] Add `contracts/SafeFrames.sol`, `test/fixtures/SafeFramesMigration.sol` and extend `scripts/compile-treasury.ts`. Restrict migration to a fixed wallet, chain and pair of singletons. Read slot zero before writing it. Pin code and refuse selector conflicts. Test invalid signatures and stale transitions.

```ts
await safe.native({to: helper, operation: 1, data: activate});
expect(await singleton()).toBe(getAddress(replacement));
```

- [x] Reuse the verification trace checks in `test/integration/native-fork.ts` with the explicit fixture keys, variable proof count and expected claims. Require the exact wallet address on every claim and one combined approval. Verify owner and K1 selection, installed roles and current authority. Reject guards, hooks, malformed payments and split groups. Rerun the focused command and commit the working experiment.

## 3. Compare behavior and independently review

- [x] Compare the signed atomic body with both signed ERC-4337 paths using the same snapshot. Check 7 + 12 wei, reversion on 13 wei and skipped calls. Exercise K1 removal or rotation, owner changes, adapter roles, hooks, guards, ERC-1271 and post-restore payments. Require the original address, threshold, validator and adapter after restoration.

```ts
expect((await safe.handleOps(await safe.sign([actions], authority))).status).toBe("success");
```

- [x] Confirm each matching EntryPoint operation outcome, measure both eight-payment prefixes and run `bun --no-env-file test --timeout 60000 ./test/unit ./test/integration` with the pinned Python signer. Type-check and format changed files. Obtain independent review, resolve findings and retest. Record results and modeled behavior in `../../docs/frames-safe7579-native.md` and the Phase 12 roadmap.

## Results

[Local evidence and limits](../../frames-safe7579-native.md) · `8b664567`, `6244ef42` and `89a50537`. Two independent reviews led to tests through both installed fallback handlers, a chain ID check before setup and call traces for signed ERC-4337 batches. All 314 Frames tests and 27 test-utils tests passed. TypeScript and Biome checks passed. Independent execution-client replay and public submission remain outside this experiment.
