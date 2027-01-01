# Nexus native Frames implementation plan

> Use Superpowers executing-plans, test-driven development and independent review. Track each step here.

**Goal** — Prove or disprove native approval using one Nexus module in two roles. [Approved design](../specs/2026-12-21-nexus-native-frames-design.md)

**Architecture** — Sign an installation batch with the existing K1 key. Route VERIFY through a static fallback and a fixed executor delegatecall. Use native atomic transfers in the body. Compare the same transfers with an EntryPoint operation.

**Stack** — Solidity 0.8.28, Bun, viem, Anvil and revm. Paths below are relative to `modules/frames`.

## Global constraints

Local chain 31337 only, pinned Nexus 1.2.0, existing K1 owner, no hooks or registry. One signed secp256k1 proof, combined VERIFY, 1–8 native ETH transfers and a 0.01 ETH fee ceiling. No implementation upgrade, ERC-8286 dependency, public sends, CLI or host changes.

## 1. Exercise both roles and observe approval

- [x] Create `test/integration/nexus-native.test.ts`. Deploy with `deploySmartAccount(client, owner, "nexus", false)`. Use the Kernel fixture’s signed snapshot, nonce, chain and final trace checks. Extract shared testing logic into `test/integration/native-fork.ts` and preserve `test/integration/kernel-native.test.ts` assertions.
- [x] Run `bun --no-env-file test --timeout 60000 ./test/integration/nexus-native.test.ts`. Expect missing approval before installation and preserve the negative control. Check this trace on success.

```ts
expect(result.steps?.map(step => step.opcode)).toEqual([0xb4, 0xaa]);
expect(approvals).toEqual([{address: getAddress(wallet), scope: 3n}]);
```

- [x] Add `contracts/NexusFrames.sol` and compile through `scripts/compile-treasury.ts`. Restrict the executor callback to the bound module and fixed verification selector. Verify roles, implementation, current K1 owner, absent hooks and registry and every signed frame. Use a static handler and sign a single installation batch with two calls.

```ts
const fallbackData = concatHex([selector, "0xfe"]);
const actions = [install(2n, "0x"), install(3n, fallbackData)];
```

- [x] Run the focused test and Kernel regression. Require the exact wallet address on both opcodes, outer success and unchanged implementation slots. Commit the experiment.

## 2. Compare atomic delivery and lifecycle

- [x] Add signed negative cases for malformed flags, extra calls, invalid scope, fee, data, recipients, wrong key and direct entry. Reject missing roles, hooks and registry. Confirm tests detect a missing restriction before fixing it. Exercise failed and unauthorized installation, owner rotation and each role’s removal on isolated snapshots.
- [x] Compare 7 + 12 wei and a second payment that reverts on 13 wei with the matching signed UserOperation outcome. Use the approved snapshot’s targets, values and flags. Test skipped trailing payments and balances after rollback.

```ts
await sim.checkpoint();
// Call each signed SENDER frame in order until the first failure.
if (failed) await sim.revert();
else await sim.commit();
```

- [x] Measure the eight-payment prefix. Run `bun --no-env-file test --timeout 60000 ./test/unit ./test/integration` with the pinned Python signer, type-check the module and check formatting. Write `../../docs/frames-nexus-native.md` with results and simulator limits. Obtain independent review, retest changes and update the roadmap.

## Local outcome

All 15 Nexus cases passed. The full Frames suite passed 287 tests across 27 files with the pinned Python signer enabled. TypeScript, Biome and whitespace checks passed. Both independent reviews found no blockers. The final regression run included extra empty-batch and blob checks and reconciled ERC-4337 wallet debits with the EntryPoint deposit and gas charge. [Evidence and remaining client checks](../../frames-nexus-native.md).
