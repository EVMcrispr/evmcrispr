# Phase 12.7 wallet interface implementation plan

> **For agentic workers** — Use Superpowers subagent-driven development with independent review. Check off each verified step.

**Goal** — Expose the common ERC-8286 wallet methods on the five supported profiles while preserving existing authority.

**Architecture** — Share the ABI and test assertions. Keep the two contracts separate and pin three Safe singleton configurations. The wallet owns approval and every profile returns the same ABI word.

**Tech stack** — Solidity 0.8.28, Yul, viem, Bun, Anvil 1.7.1, Revm, configured local Nethermind t8n.

**Spec** — [Approved wallet design](../specs/2026-12-21-erc8286-wallet-interface-design.md)

## Global constraints

Local chain 31337 only. Preserve ERC-4337, ETH-only batches of one to eight payments, the 0.01 ETH fee ceiling and the modeled 100,000 gas prefix budget. Keep the type-11 reference account and public submission gates unchanged. Use the independent request builders as an oracle. All paths below are relative to `modules/frames`.

## Task 1 · Shared interface and Kernel/Nexus

- [x] In `test/integration/native-fork.ts` and `frames7579.test.ts`, exercise all approval modes, exact route and return data through each wallet address. Fail first on missing selectors or empty results. Keep approval observation separate from ABI checks.

```ts
expect(await Promise.all([0,1,2,3,4,255].map(supports))).toEqual([false,false,false,true,false,false])
expect(result.returnData).toBe(padHex("0x03"))
```

- [x] Update `contracts/Frames7579.sol`, `test/integration/frames7579.ts`, `kernel-native.test.ts`, `nexus-native.test.ts`. Install three selectors atomically after checking occupancy. Kernel decodes canonical payment tuples. Nexus accepts empty bytes with the original caller appended. Require one exact executor result. Check all handlers on verification and preserve recovery and isolation.

```solidity
assembly ("memory-safe") { mstore(0, 3) }
approve(0, 32, 3);
revert MissingOpcodes();
```

- [x] Run the following tests, confirm malformed packets and partial roles fail, then review the diff and commit.

```sh
bun --no-env-file test --config ./test/eels/wallets.toml --timeout 60000 ./test/integration/{frames7579,kernel-native,nexus-native}.test.ts
```

## Task 2 · Fixed Safe profiles

- [x] In `test/integration/safe-native.test.ts`, `safe-protected.test.ts` and `safe-protected-execution.test.ts`, assert discovery, return words and rejection of route mismatches. Verify the old singleton fails the new checks.
- [x] Update `contracts/SafeFrames.sol`, `contracts/SafeFramesProfile.sol`, `test/fixtures/SafeFramesMigration.sol` and `test/integration/safe-fork.ts`. Match one of three pinned deployments. Keep only the slot zero transition. Reject shadowing any common selector. Refresh `safe-protected-policy.ts` helper binding. Keep owner and K1 approval independent.

```solidity
require(guarded == (route == 1), Denied());
(address selected, address[] memory signers) = abi.decode(data, (address, address[]));
require(keccak256(data) == keccak256(abi.encode(selected, signers)), Denied());
```

- [x] Verify ordinary calls, signature checks and restoration, then review and commit.

```sh
bun --no-env-file test --config ./test/eels/wallets.toml --timeout 60000 ./test/integration/safe-{native,protected,protected-execution,protected-policy}.test.ts
```

## Task 3 · Sessions, evidence and guides

- [x] Exercise the builder independently in `test/unit/native-session.test.ts`. Check emitted bytes for each profile against `test/integration/wallet-replay.ts`. Update `scripts/session/wallet.ts` and `scripts/session/rehearsal.ts` to encode the common call and require the exact result in addition to scope 3.

```ts
const data = encodeFunctionData({abi, functionName:"verify",args:[payload]})
assert.equal(verified.returnData,padHex("0x03"))
```

- [x] Measure and pin the new allocations. Qualify once in explicit recording mode. Replace superseded files in `test/fixtures/native-sessions` only after successful client replay. Rerun with .NET absent. Check all hosts and wallet tests and report measured gas in `test/eels/README.md` and the three native wallet guides in `../../docs`.

```sh
bun --no-env-file run record:session
bun --no-env-file run test:session
bun --no-env-file run test:session:hosts
bun --no-env-file test --config ./test/eels/wallets.toml --timeout 60000 ./test/unit ./test/integration
```

- [x] Run package types, Biome checks, documentation validation and independent whole-branch review. Correct findings, rerun affected checks and record local results. No public calls.

## Local results

Implementation `38020457` keeps the wallet changes, encoders and replacement
recordings together because the deployment hashes and signed bytes changed.
The configured Nethermind tool qualified five wallet profiles across seven
signer paths. A stale protected Safe measurement failed the initial state
check. A fresh node reproduced the exact replay allocation, and the remaining
profile and session capture passed with that pin. The check remains in place.

Routine playback used no Nethermind process. The 22 controls, 16 recorded
transitions, 19 session tests, 14 CLI receipts and 15 browser scenarios
passed. The local suites passed 390 Frames, 98 accounts and 29 test utility
tests. Package type checking, changed-file Biome and documentation checks
passed. Independent review led to additional checks for incomplete discovery,
selector conflicts and discovery during qualification.

See the [wallet interface and gas measurements](../../../modules/frames/test/eels/README.md#common-wallet-interface)
for the scope of the evidence. Public relay and the validator lifecycle remain open.
