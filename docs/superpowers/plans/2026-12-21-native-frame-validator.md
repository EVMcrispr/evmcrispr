# Phase 12.8 native Frame validator implementation plan

> **For agentic workers** — Use Superpowers subagent-driven development and independent review. Track each verified step.

**Goal** — Implement wallet-owned grants on all five disposable profiles, including revocation and recovery.

**Architecture** — A shared internal library owns the namespace. A stateless helper with immutable deployment pins authenticates typed changes under delegatecall. Opt-in wallet extensions expose the read side. Keep the 12.7 build and payment verifier intact.

**Tech stack** — Solidity 0.8.28, Yul, viem, Bun, Anvil and Revm.

**Spec** — [Approved native design](../specs/2026-12-21-native-frame-validator-design.md)

## Global constraints

Local chain 31337 only. No public calls, new payment authority, changes to host eligibility, edits to Phase 12.7 contract inputs or recording changes. All paths below are relative to modules/frames. Profiles are Kernel 0, Nexus 1, plain Safe 2, unguarded Safe7579 3, protected Safe7579 4. Use direct mode 0 except Kernel and protected Safe, which use route 1. Run each new suite first against the missing behavior and then after implementation.

## 1 · Grant storage and management

- [x] Write test/integration/frame-grants.test.ts, test/integration/grants.ts and test/fixtures/GrantValidator.sol. Test independent typed signatures, the namespace root, schema, two grants, direct callbacks, cleanup and replay at a fixed nonce. Confirm failure with missing grant logic.
- [x] Build contracts/FrameGrants.sol, contracts/FrameGrantManager.sol and scripts/compile-grants.ts. Compile the new fixtures in isolation and share the existing opcode substitution in scripts/compile-treasury.ts. Use canonical ABI, exact responses and a mutation lock. Bind EIP-712 to the wallet and the pinned helper, with current live administrators. Do not rely on the caller alone.
- [x] Check revision and generation, code drift, revocation after loss of discovery, invalid inputs, callbacks and event assertions. Review before commit.

```solidity
// Read static tuples in wallet context.
FrameGrants.State memory state = FrameGrants.read(validator);
bool installed = state.active && state.contextHash == keccak256(context);
```

## 2 · Kernel and Nexus

- [x] Write test/integration/grants7579.test.ts using disposable shared wallets and test/integration/frames7579.ts. Verify missing selectors on the previous build. Install all seven via signed operations. Exercise malformed calls, incomplete roles, isolated wallets, recovery and original payment behavior.
- [x] Add contracts/GrantFrames7579.sol. Reuse Frames7579 and expose exactly the four proposed queries. Use one fixed static executor read on Nexus. Install no additional executor. Submit authenticated changes through signed delegatecall operations in the fixture only.
- [x] Check the actual UserOperation events, stale operations, removal of every selector and executor, raw namespace and signed recovery. Measure eight-payment prefixes, review and commit.

```ts
expect(await initialized(wallet)).toBe(false)
expect(await client.getStorageAt({ address: wallet, slot: revisionSlot })).toBe(padHex("0x02"))
```

## 3 · Safe

- [x] Exercise the three profiles with new test/integration/grants-safe.test.ts and test/integration/grants-safe.ts. Confirm the original singleton lacks the new queries. Require live owner threshold even for a request made through Safe7579.
- [x] Add contracts/GrantSafeFrames.sol and test/fixtures/GrantSafeMigration.sol. Preserve forwarding, the slot-zero transition and three routes. Install a dedicated test policy in test/fixtures/GrantPolicy.sol limited to owner operations on the pinned helper.
- [x] Check independent guard and helper refusals, real K1 calls, restoration, 3-of-3 recovery, original owner and K1 payments and gas. Verify failed changes leave the namespace untouched. Review and commit.

```ts
expect(await singleton()).toBe(getAddress(safe.singleton))
expect(await client.getStorageAt({ address: wallet, slot: generationSlot })).toBe(padHex("0x01"))
```

## 4 · Verification and documentation

- [x] Run all new tests, earlier wallet regressions, type checking and formatting. Run session tests using existing recordings. Keep no new client or host qualification implicit.
- [x] Update ../../docs/frames-native-grants.md and the wallet guides with measured results and limits. Check internal links. Obtain independent integration review, fix findings, rerun affected checks and commit.

```sh
bun --no-env-file test --config ./test/eels/wallets.toml --timeout 90000 ./test/integration/{frame-grants,grants7579,grants-safe}.test.ts
bun --no-env-file test --config ./test/eels/wallets.toml --timeout 90000 ./test/unit ./test/integration
bun --no-env-file run test:session
bun --no-env-file run test:session:hosts
../../node_modules/.bin/tsc --noEmit
```

## Local results

The [wallet guide](../../frames-native-grants.md) covers the five profiles, the management approvals and recovery procedure, and separate payment and management gas measurements. The independent reviews covered shared storage, each wallet integration and the combined implementation. The grant suites add 47 tests. Session checks use the original recordings. These opt-in deployments still need payment adapters and independent client qualification.
