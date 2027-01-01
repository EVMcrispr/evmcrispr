# Protected SafeFrames implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development or superpowers:executing-plans. Track the steps below.

**Goal** — Prove that a protected Safe can migrate, enforce each payment and restore its singleton.

**Architecture** — Keep approval in SafeFrames. Send one canonical batch through the installed Safe7579 adapter. Leave transition checks with the transaction guard and payment checks with the module guard and hook.

**Tech stack** — Solidity 0.8.28, pinned Safe{Policies} 0.8.30 fixtures, Bun, Anvil and revm.

**Spec** — [Phase 12.3b](../specs/2026-12-21-safeframes-protected-design.md)

## Global constraints

Only local chain 31337. Safe 1.5.0 with 2-of-3 owners and separate K1. Keep both guards and the execution hook installed. No wallet storage patches, upstream changes, public sends, new singleton deployments or route changes. Paths below are relative to modules/frames.

### Task 1 · Guarded fixture

- [x] In test/integration/safe-protected-policy.test.ts submit signed batches to the original protected proxy. Require success for both allowed recipients and failure for an unlisted second recipient. Run the file with Bun and confirm the missing policy path.
- [x] Extend test/fixtures/Safe7579BatchPolicy.sol and scripts/sync-safe-policies.ts, regenerate test/fixtures/safe-policies.json offline. Keep the helper selectors separately configurable. Add exact owner-only helper permissions and adapter-only preCheck, postCheck and K1 validation rules. Check each payment via the existing engine.
- [x] Add test/integration/safe-protected-policy.ts with installProtection(node, fixture, options) returning guard and hook addresses and a test hook mode setter. Install the hook before both guards, prefund EntryPoint. Return pinned runtime hashes. Exercise both authorities and preserve the treasury fixture.

```ts
const [signed] = await safe.sign([transfers()], "validator");
const receipt = await safe.handleOps([signed]);
expect(operationResult(receipt, safe.entryPoint, safe.address, signed.userOpHash).success).toBe(true);
```

### Task 2 · Protected verification

- [x] In test/integration/safe-protected.test.ts check that the existing helper refuses the protected profile. Add a positive migration and approval test first. Run it and confirm the refusal.
- [x] Update contracts/SafeFramesProfile.sol and contracts/SafeFrames.sol. Bind the paired guard and hook by runtime and keep direct transfer checks exclusive to unprotected profiles. Enable frameCopy in scripts/compile-treasury.ts. Require exact batch mode, ABI layout and bounded positive transfers. Reject extra frames and altered calldata. Regenerate deterministic pins in test/fixtures/SafeFramesMigration.sol and test/integration/safe-fork.ts.
- [x] Test malformed batches, unsupported controls and one through eight payments. Measure verification for both authorities including proof costs. Verify the original safe-native tests still pass.

```solidity
require(count == index + 2, Denied());
require(frameParam(index + 1, 0) == uint160(address(this)), Denied());
require(frameParam(index + 1, 8) == 0, Denied());
```

### Task 3 · Lifecycle and parity

- [x] Add local integration coverage in test/integration/safe-protected-execution.test.ts for denied activation or restoration, pre- and post-migration native and ERC-4337 payments, and restoration when Frames is unavailable.
- [x] Compare signed operations and the same modeled self-call from equivalent snapshots. Check ordered caller logs, hook arguments, state, balances and traces for a denied second recipient, pre/post rejection, original-caller rejection and a 13 wei recipient revert. Record missing observations as limitations.
- [x] Run the following tests, type checks and formatting, review independently, document results in docs/frames-safe7579-native.md and commit by theme.

```sh
bun --no-env-file test --timeout 60000 ./test/integration/safe-protected-execution.test.ts
bun --no-env-file test --timeout 60000 ./test/unit ./test/integration
../../node_modules/.bin/tsc -p tsconfig.json --pretty false
```
