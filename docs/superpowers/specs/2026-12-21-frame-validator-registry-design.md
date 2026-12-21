# Phase 12.8 · Archived external registry proposal

The [native wallet storage design](2026-12-21-native-frame-validator-design.md) supersedes this proposal. The registry was never implemented.

## Decision

Use one non-upgradeable registry on local chain 31337. The registry stores separate grants for each wallet. Only the wallet can request a change, and the registry independently checks the current administrators’ approval. Safe administration requires the owner threshold even when Safe7579 has a K1 validator.

Exercise all five [Phase 12.7 profiles](2026-12-21-erc8286-wallet-interface-design.md). Keep [Frames7579](../../../modules/frames/contracts/Frames7579.sol) and [SafeFrames](../../../modules/frames/contracts/SafeFrames.sol) separate. Use opt-in local deployments for the extension. Keep the existing payment verifier, Safe storage layout, ERC-7579 methods and [reference account’s type-11 lifecycle](../../../modules/frames/contracts/FrameAccount8286.sol) intact.

A grant makes a validator eligible for **selection**. Phase 12.8 tests selection with an instrumented validator. It grants no new payment path. Phase 12.9 integrates live signer adapters into verification. Public transactions, post-quantum migration and new host support stay out of scope.

## What wallets expose

Add read-only selectors at the wallet address. Kernel uses delegatecall and checks its implementation slot. Nexus uses static fallbacks. Safe uses an opt-in singleton with its route fixed at deployment. Check all new selectors for conflicts and preserve existing handlers. Use the same signed installation and recovery paths as 12.7. Use distinct proxies for the two Safe7579 profiles, with separate extension migration pins. Check all seven slots during activation and discovery. Keep the 12.7 compiler inputs, deployment order and recording hashes unchanged. For Nexus, the wallet is the caller of the handler. The forwarded 20-byte suffix identifies the original caller only.

| Proposed query | Meaning in local version 1 |
| --- | --- |
| `frameConfigVersion()` | Return exactly the ABI word for 1. |
| `frameValidatorRegistry()` | Return the pinned registry address. |
| `supportsFrameMode(bytes32)` | Describe the outer SENDER layout. All unused bytes must be zero. |
| `isFrameValidatorInstalled(address,bytes)` | Check the validator and exact context against the active record. |

All five profiles accept one standalone SENDER (`0x0201`). Only Nexus, plain Safe and unguarded Safe7579 also accept multiple atomic SENDERs (`0x0300`). Kernel and protected Safe7579 wrap one reverting batch in a single SENDER. Continue to use `supportsExecutionMode` for ordinary execution. Keep `executionRoute()` and combined approval mode 3 unchanged.

Give the registry a constructor-fixed table of local wallet addresses, profiles and expected deployments. Use predetermined deployment addresses to avoid circular dependencies. No enrollments or upgrades after deployment. Verify the complete installation, expected route, supported version and registry binding before install and selection. Avoid circular discovery by reading registry state directly for membership. Reject missing, malformed, contradictory or unknown answers. A difference between outer and inner modes is intentional. Never infer a grant from ERC-7579 membership, ERC-1271, a type query or a failed probe.

## How administrators change a grant

1. Submit a zero-value CALL to the registry from the wallet. Kernel and Nexus use signed ERC-4337 operations. Safe uses an owner-signed native Safe transaction. Derive the wallet from `msg.sender`. Accept only the pinned local wallet profiles. Do not accept a caller-selected account or administrator type.
2. Require an additional operation-specific EIP-712 approval. Bind the domain to chain, registry and version. Bind the message to wallet, profile, action, validator, validator runtime hash, context hash, initialization or cleanup data hash, expected wallet revision and expiry. Require zero values for unused fields. Bind removal to the stored grant ID. Use distinct action identifiers for install, revoke and reset. Check the current Kernel ECDSA root owner, Nexus default K1 owner or current Safe owners and threshold on-chain. Use canonical ECDSA signatures from distinct ordered signers. A K1 signature on Safe7579 has no administrative weight unless that signer is itself a current Safe owner. Only the local EOA owner configurations are in scope.
3. On protected Safe, keep both guards and the hook installed. Before enabling the guards, add a dedicated policy requiring a zero module address and limit permission to the exact registry, approved administrative selectors, zero value and the owner transaction path. Deny module-originated changes. Test the original policy without this permission too.

The extra signature round records administrator intent separately from general execution rights. Test a real K1 UserOperation on an unguarded Safe7579 to ensure the registry itself enforces the threshold. For an unguarded Safe, the registry cannot distinguish owner and module submissions from the wallet address alone. The registry authenticates owner intent regardless of the submitter. On protected Safe, test module refusal even with valid owner approval.

## Registry state and callbacks

Keep one record per wallet and validator, with one active context per pair. Allow multiple validators per wallet. Retain a monotonic wallet revision even when every grant is removed. Every successful mutation advances it once, invalidating pending selections for that wallet. Other active grants can be selected again at the new revision. Unrelated wallets keep their revisions.

Identify each grant by registry, wallet, validator and **installation revision**. This ID stays fixed when other grants change. Store the wallet generation on the grant. A validator must isolate state by grant ID and allow a fresh installation even if the previous cleanup never ran.

- **Install.** Require the expected revision, supported profile, deployed compatible validator and no active grant for this pair in the current generation. Pin code identity and exact context. Call a versioned initialization callback with the wallet, grant ID, context and initialization data. Publish the grant and emit the installation event only after an exact success response. A revert, malformed response or reentrant write must leave no partial installation.
- **Inspect and select.** Expose the wallet revision and the validator’s status, context hash, configuration hash and runtime hash. Check exact encoding, grant ID and current generation. Refuse changed code, stale data and unavailable profiles. No fallback to a different validator. Exercise the predicate with the signed selections below.
- **Revoke.** Authenticate against the stored identity and current administrators. Clear the grant and advance the revision before bounded, best-effort cleanup. Skip cleanup for missing or changed code. Cap both forwarded gas and copied return data. Emit removal with the grant ID, new revision and cleanup outcome. Permit revocation after validator failure, code drift or loss of the Frames extension. Keep this recovery path independent of validator callbacks and positive discovery.
- **Reset.** A signed wallet-wide reset advances the revision and invalidates every prior grant in constant time by incrementing the wallet generation. Emit the new generation and revision. No callback runs on reset. It works even when an individual validator cannot be contacted. A new installation always requires fresh approval and initialization. Reject reentrant mutations throughout.

Use explicit wallet-aware callbacks for this extension. The registry invokes them by CALL and the validator authenticates the registry. Never delegatecall a validator. A validator supporting only the native [type-11 callbacks](../../../modules/frames/contracts/interfaces/IFrameValidator.sol) cannot assume the registry is the wallet. Reject it on this path. Future `validateFrame(bytes)` calls must originate in wallet context and keep approval in the wallet.

The test validator records a test signer for each initialized grant. A read-only test harness checks registry eligibility and asks the validator to verify a separate typed selection signed by that signer. Bind chain, registry, wallet, profile, validator, grant ID, context hash, current wallet revision, native nonce and test operation hash. Reuse identical signed bytes at the same nonce after revocation and reinstall, then verify a fresh positive selection. This exercises the selection rules without issuing APPROVE.

## Removal and recovery

Recovery uses the pinned wallet table and live administrator queries independently of discovery. Test signed revocation and reset after selector removal and Safe restoration. Kernel exposes no ordinary implementation getter, so this recovery test assumes the pinned proxy implementation stays in place. The fixture checks its implementation slot independently. Upgraded wallets remain outside the supported profiles.

The supported tooling resets grants before removing the extension or restoring the Safe. Require and verify a fresh reset before reactivation, even when there are no grants. Preserve separate owner recovery if the registry is unavailable or cleanup fails. Removing one validator leaves the wallet’s ERC-7579 roles unchanged.

An out-of-band removal disables selection while the installation is incomplete. Kernel skips delegatecall installation callbacks. An identical raw reinstall can be indistinguishable from an uninterrupted installation. **Only explicit revocation or reset retires the grant.** Document this limitation and test both the supported sequence and the raw removal case. Never present selector removal alone as permanent revocation.

## Acceptance and standards boundary

- Exercise installation, inspection, selection, removal, reset and reinstall through disposable Kernel, Nexus, plain Safe, unguarded Safe7579 and protected Safe7579 wallets. Share a validator across wallets and test independent grants. Install A then B on one wallet. Reselect A at the new wallet revision and reinstall it after both reset and failed cleanup.
- Check insufficient, repeated, expired, wrong-wallet and former-owner signatures, stale revisions, changed action or context, conflicting discovery, unsupported modes, duplicate installation, initialization failure, reentrancy, failed cleanup and failed guard permission. Verify events and state after each transition.
- Confirm existing owner and K1 payments, signed recovery, normal ERC-4337 paths and the reference account still work. Keep Phase 12.7 bytecode and recordings reproducible. Run routine replay from fixtures without starting Nethermind. New deployments remain unqualified for host sessions. Measure their modeled payment verification gas separately from management transactions.
- Independently review the registry, wallet integrations, tests and guides. Document the extra signatures, supported administrators, grant lifetime, limitations and the distinction between discovery and payment authority.

The version, selectors, outer-mode query, wallet-aware callbacks and alternative registration and selection rules are proposed amendments to the [ERC-8286 draft used for this work](https://github.com/ethereum/ERCs/blob/5b768841e1cad79d3e105cea89b89a9a63d20d74/ERCS/erc-8286.md). The shared storage design, local profile pins and administrator signature format are implementation choices. No existing ERC-7579 selector changes meaning.
