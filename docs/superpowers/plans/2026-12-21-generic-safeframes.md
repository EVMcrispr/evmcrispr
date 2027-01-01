# Reusable SafeFrames implementation plan

> **For agentic workers** — Use Superpowers test-driven development and executing-plans with independent reviews. Check off the steps as they pass.

**Goal** — Run four Safe proxies against two shared deployments with independent authorization and recovery.

**Architecture** — A pinned Safe 1.5.0 singleton backs both deployments. Each proxy supplies its own address and authority. Each migration helper authorizes a fixed transition, with shared configuration checks and an independent restore path.

**Tech stack** — Solidity 0.8.28, Bun, viem, Anvil and revm. [Approved design](../specs/2026-12-21-generic-safeframes-design.md).

## Global constraints

Only local chain 31337. No upstream edits, wallet RPC patches, public sends, new storage fields or host changes. Require one or two owner proofs or one explicitly selected installed K1 on Safe7579. Reject guards, hooks and extra modules. Keep one to eight atomic ETH transfers, 0.01 ETH fee cap and 100,000 modeled verification gas. Paths below are relative to `modules/frames`.

## 1. Shared fixtures

- [x] In `test/integration/safe-native.test.ts` deploy another proxy from the first deployment's contracts with an independent signer set. Run `bun --no-env-file test --timeout 60000 ./test/integration/safe-native.test.ts` and confirm the singleton mismatch.

```ts
const other = await deploySafe7579(client, owner, { shared: safe, ownerIndices: [0], threshold: 1 });
expect(other.singleton).toBe(safe.singleton);
expect(other.address).not.toBe(safe.address);
```

- [x] Extend `../../packages/test-utils/src/onchain/safe7579.ts` with optional shared addresses, mnemonic indices and threshold. Keep defaults. Use current threshold for native operations and support a different validator signer per proxy. Exercise a 1-of-1 native payment and reject insufficient signatures. Rerun the focused command and commit the fixture.

## 2. Verification and migration

- [x] In `test/integration/safe-native.test.ts` require a one-owner approval, plain activation, refusal of a mismatched profile and a second enabled module. Watch the focused tests fail on the original verifier.
- [x] Update `contracts/SafeFrames.sol` and `test/fixtures/SafeFramesMigration.sol`. Share profile checks through a Solidity source compiled by `scripts/compile-treasury.ts`. Check the proxy code, singleton, handler, bounded module list, guards, hooks and live threshold. Check selector occupancy on Safe7579 activation. Keep restore independent of profile checks. Pin the deployment runtimes in the fixture before signing.

```solidity
address wallet = address(this);
uint256 index = selected == address(0) ? threshold : 1;
require(signers.length == index, Denied());
```

- [x] Rerun the focused suite. Confirm restoration works through ordinary Safe signatures even when a threshold of three blocks Frames. Commit the locally verified changes and request an independent review.

## 3. Isolation, comparison and release checks

- [x] Exercise two proxies per profile, a shared signer, wrong-wallet signatures, owner and validator rotation and removal, cross-wallet migration refusal, independent restoration and direct implementation refusal. Reuse `test/integration/treasury-fork.ts` signing and `test/integration/native-fork.ts` for revm execution and payment traces.

```ts
await a.restore();
await a.check(await a.request("owners"), kind === "plain" ? "unhandled" : false);
await b.check(await b.request("owners"), true);
```

- [x] Check the two-payment batch, second-call rollback, skipped third call and eight-payment gas per authority. Preserve the original before/during/after ERC-1271 and ERC-4337 assertions. Commit test evidence.
- [x] Run `bun --no-env-file test --timeout 60000 ./test/unit ./test/integration` with the pinned EELS Python signer, affected fixture tests, Biome and TypeScript checks. Resolve independent review findings, rerun and document results in `../../docs/frames-safe7579-native.md` and the Phase 12 roadmap. Keep client replay and guarded payments open.

## Results

[Local evidence](../../frames-safe7579-native.md) · `1b17a894`, `eda12d99`, `36f0ab47`, `adb64f7d`. Review led to binding the migration helper to its deployment, rehearsing activation before signing and checking the module list cursor. Independent final review passed. The local run passed 333 Frames tests including 46 Safe tests, 80 Accounts tests with loopback Alto and 27 test-utils tests. The highest modeled verification prefix was 64,947 gas.
