# Phase 12.3a · Reusable SafeFrames singleton

## One contract, two deployments

Extend [SafeFrames](../../../modules/frames/contracts/SafeFrames.sol) on loopback chain 31337. The [first experiment](../../frames-safe7579-native.md) bound one implementation to a single wallet. Deploy the same contract twice for a pinned Safe 1.5.0 singleton. Each deployment can serve several proxies. Owners choose a deployment by signing the change to their own Safe.

| Deployment | Required Safe configuration | Who may approve |
| --- | --- | --- |
| Plain | No fallback handler or enabled Safe modules | Current owners meeting the threshold |
| Safe7579 | Pinned adapter as fallback handler and sole enabled Safe module | Current owners meeting the threshold, or the explicitly selected pinned K1 validator |

The plain deployment has zero adapter and validator addresses. The other requires both contracts. Reject partial configurations. No automatic detection or switching. Removing either adapter role disables both Frames routes on that deployment. Plain verification never queries Safe7579 selectors. The original Safe and adapter code stay unchanged.

## Address and authority

Use the calling proxy's address under delegatecall. Check its pinned runtime, active singleton, draft entry caller, signed sender and verification target. Reject direct implementation calls. Keep the existing `verifySafe(address,address[])` selector and forward other calls to the original singleton, preserving caller, value, data, return bytes and reverts. The extra delegatecall costs gas. Never condition ordinary forwarding on eligibility for Frames.

Read the current threshold and membership through Safe's public getters. Start with thresholds of one or two to cover 1-of-1, 2-of-3 and changes between supported thresholds within the existing proof budget. Require exactly that many distinct current owner claims when the selected address is zero. Reject zero and thresholds above two on both routes. A change from two to three therefore suspends Frames approval, while ordinary Safe transactions continue under the new threshold. Restrict proof signers to the local secp256k1 profile. A contract owner's ERC-1271 signature cannot substitute for a proof.

On Safe7579 the signed selection may instead name the pinned K1 validator. Require installation for this proxy, initialization and exactly one claim from its current K1 owner. This is independent authority. Removing K1 disables that route while the owners retain theirs. Never combine owner and validator votes.

Recheck the chosen profile on every verification. Use bounded module enumeration and require the end of the list. Isolate version-specific reads of the singleton, handler and guard slots. Reject both Safe guard types, including Safe{Policies}, and all three supported adapter hook types. These controls would be skipped by direct SENDER payments. Keep policy enforcement for Phase 12.3b.

## Activation and recovery

Keep the [migration helper](../../../modules/frames/test/fixtures/SafeFramesMigration.sol) bound to one wallet, original singleton and replacement. Pin code and check the profile before signing. At activation enforce the expected starting pointer and compatible configuration. On Safe7579 refuse an occupied verification selector. Use an ordinary owner-signed Safe delegatecall for each transition. Only slot zero changes in the helper. Add no wallet storage fields or mutable registry. Never patch wallet code or storage by RPC.

Restore only from the expected replacement. Keep restoration independent of Frames eligibility, subject to the wallet's ordinary authorization and guards. Test mismatched wallets and deployments, insufficient signatures, stale transitions and recovery after an unsupported configuration change. Restoration disables Frames for that proxy alone.

## Local acceptance tests

- Extend the [fixture](../../../packages/test-utils/src/onchain/safe7579.ts) to share the original singleton and, where applicable, the adapter and validator across proxies. Preserve existing fixture defaults. Use two proxies per deployment. Test different owners, a shared signer, rejection of the first wallet’s signatures on the second wallet’s digest, independent rotation and independent restoration.
- Retain the [existing payment rules](../../../modules/frames/test/integration/safe-native.test.ts). Check signatures, chain and native nonce, a single combined approval at the proxy, and one atomic group of one to eight positive ETH transfers with empty calldata. Keep the 0.01 ETH fee ceiling. Measure eight-payment prefixes for each supported authority against the 100,000 gas model.
- Check 7 + 12 wei delivery, caller, recipient balances and logs. A revert on 13 wei must roll back the first payment and skip the third. Compare signed native operations on both profiles and retain ERC-1271 and signed ERC-4337 coverage on Safe7579 before, during and after migration. Keep the original module blocker tests.
- Run the full Frames and affected fixture suites, type checks, formatting checks and independent review. Document Anvil results separately from revm's modeled draft opcodes and atomicity.

This rehearsal leaves inspection and submission gates unchanged. It excludes live upgrades, public sends, other Safe versions, compatibility handlers, client replay and production fee or nonce settlement.
