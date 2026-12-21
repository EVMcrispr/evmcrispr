# Kernel native Frames implementation plan

> Use Superpowers executing-plans with test-driven development and independent review. Track each step here.

**Goal** — Prove or disprove local same-address approval with the existing ECDSA root.

**Architecture** — Install a type 3 selector using Kernel’s delegatecall option. Execute the wallet bytecode on a fork. Keep the experiment in the Frames test fixtures and use the pinned Kernel contracts unchanged.

**Stack** — Solidity 0.8.28, Bun, viem, Anvil and revm. [Approved design](../specs/2026-12-21-kernel-native-frames-design.md)

## Global constraints

Local chain 31337 only. One signed secp256k1 proof, one combined VERIFY and one reverting SENDER batch of 1–8 ETH payments. No ERC-8286 dependency, new signer, implementation upgrade, public sends, CLI or host changes. Paths below are relative to `modules/frames`.

## 1. Approve an exact batch in Kernel context

- [x] In `test/integration/kernel-native.test.ts`, deploy the pinned account and use `submitUserOperation` to install a selector. Build a signed `ProofFrameRequest` with the live nonce. Reuse the treasury fork’s draft opcode implementations in `test/integration/treasury-fork.ts` with separate assertions for Kernel. Record address and scope when APPROVE runs.

```ts
expect(verification.success).toBe(true);
expect(approvals).toEqual([{address: wallet, scope: 3n}]);
```

- [x] Run `bun --no-env-file test --timeout 60000 ./test/integration/kernel-native.test.ts`. See missing approval on the unextended wallet and retain it as a negative control.
- [x] Generalize the existing checked Yul stub compilation in `scripts/compile-treasury.ts` for `contracts/KernelFrames.sol`. Bind wallet and validator at construction. Check the no-hook root and current owner on each verification. Compare the signed body with the exact encoding below and approve only in the expected address context.

```solidity
bytes memory expected = abi.encodeCall(IKernel.execute, (bytes32(bytes1(0x01)), abi.encode(calls)));
require(keccak256(actual) == keccak256(expected));
```

- [x] Rerun the focused test. Require the exact combined approval. Test both 7 + 12 wei and rollback on 7 + 13 using real receiver logs and balance deltas. Compare with signed ERC-4337 operations. Commit the working experiment.

## 2. Verify authority and removal

- [x] Extend the same test with re-signed malformed frames, wrong proofs, fees, direct calls, invalid installation, owner change, unsupported root and removal controls. Run the focused command, confirm the new checks detect a missing restriction, then enforce it. Verify the current root and owner through the pinned getters.

```ts
expect(await account.owner()).toEqual(newOwner.address);
await check(await request(), false);
await check(await request(transfers(), newOwner), true);
```

- [x] Measure prefix gas at eight payments. Re-run the focused test plus `./test/integration/treasury.test.ts`, `./test/unit/treasury.test.ts` and `./test/integration/safe-policies.test.ts`. Check types and formatting. Document outcomes, modeled opcodes, replay and fee limits in `../../docs/frames-kernel-native.md`. Commit, obtain independent review and retest any fixes.

## Local outcome

The [reproduction guide](../../frames-kernel-native.md) describes the eight Kernel cases and the modeled gas figure. The complete Frames unit and integration run passed 272 tests across 26 files with the pinned Python signer enabled. Independent review prompted checks of the signed chain ID, final opcode trace and matching EntryPoint operation outcome. The final review accepted the changes. Public submission and independent client replay remain outside this experiment.
