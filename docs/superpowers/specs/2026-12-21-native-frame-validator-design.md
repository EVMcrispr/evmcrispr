# Phase 12.8 · Frame validators in wallet storage

## Decision and scope

Store each wallet’s grants in its own ERC-7201 namespace. Share the Solidity library across [Kernel and Nexus](../../../modules/frames/contracts/Frames7579.sol) and [Safe](../../../modules/frames/contracts/SafeFrames.sol). This replaces the external registry proposed in `eba91777`. There is no registry deployment, central wallet list or shared administrator.

The local probe demonstrated signed writes, reads and recovery of a marker on all five [Phase 12.7 profiles](2026-12-21-erc8286-wallet-interface-design.md). The marker survived removing handlers and restoring Safe. The supported removal flow must reset grants explicitly. The same probe showed that ordinary calls from Safe owners and a Safe7579 K1 UserOperation present the same wallet address to the recipient. The writer checks administrator approval separately.

Test the lifecycle and signed selection on disposable chain 31337. Leave payment authority unchanged. Phase 12.9 will connect real signer adapters to `verify(bytes)`. Only the wallet may issue APPROVE. Keep ordinary ERC-7579 methods, the [reference account’s type-11 path](../../../modules/frames/contracts/FrameAccount8286.sol), Phase 12.7 build inputs and recordings unchanged. Use separate opt-in fixtures with independent compiler inputs, deployment order, helper and runtime pins. No public submissions or automatic host qualification.

## Wallet integration

Use a stateless, pinned management helper invoked by DELEGATECALL. The helper uses internal library functions to access wallet storage. It accepts only install, revoke and reset, with zero value, canonical arguments and the expected wallet context. Pin the expected wallet implementation, profile and local chain in the helper. Bind the helper identity and profile in the extension and the signed operation. Reject calls to the helper outside the corresponding wallet context. Never delegatecall a validator.

| Wallet | Read through the wallet address | Submit a change | Required administrators |
| --- | --- | --- | --- |
| Kernel 0.3.1 | Delegatecall fallback, checking the proxy implementation slot | Signed ERC-4337 operation using direct delegatecall mode | Current ECDSA root owner |
| Nexus 1.2.0 | Static fallback with a fixed read through the installed executor | Signed ERC-4337 operation using direct delegatecall mode | Current default K1 owner |
| Plain Safe 1.5.0 | Opt-in SafeFrames singleton | Owner-signed native Safe transaction | Current owner threshold |
| Unguarded Safe7579 | Opt-in SafeFrames singleton | Owner-signed native Safe transaction | Current owner threshold |
| Protected Safe7579 | Opt-in SafeFrames singleton | Owner-signed native Safe transaction with guard permission | Current owner threshold |

**Kernel and Nexus.** Encode the fixed helper target and data in the test UserOperation before signing. Keep the general SDK encoder’s delegatecall refusal. Neither wallet needs an executor for writes. The spike used a second executor for the Nexus read. For the opt-in build, add that fixed reader to the same module as the existing verification callback, so Nexus still installs only one executor. For Nexus reads, the static handler takes the wallet from `msg.sender`, checks and removes the 20-byte caller suffix, and requests only the fixed reader on its own module. Check wallet context, executor and handler bindings, selector, canonical arguments and exact nested result. Never forward a user-selected target or arbitrary call. Use the existing no-hook fixture restrictions.

**Safe.** Keep three Safe deployments with fixed routes and separate proxies for the two Safe7579 configurations. Use new migration pins. Migration changes slot zero only. The grant library writes only its namespace. Forward unrelated calls and preserve the original recovery transaction. On protected Safe, configure a dedicated policy before enabling both guards. Limit it to the pinned helper and runtime, exact management selectors and argument encoding, zero value, delegatecall and owner transactions with no module. Keep both guards and the execution hook installed. Preserve separate permission for restoration.

**Proof of administration.** Require a distinct EIP-712 approval for each change on all five profiles. The extra signature round keeps the same check during normal use and recovery, including when a wallet can call the helper through another path. Bind the domain to chain, wallet and version. Require the exact current revision and an unexpired approval for every mutation. Sign the profile, helper address and runtime hash, action, validator and runtime hash, context and data hashes, grant ID for removal, expected wallet revision and expiry. Require zero values for unused fields. Read the current administrators on-chain. Require canonical ECDSA signatures from distinct ordered current signers, with the exact current Safe threshold. Scope this version to the fixtures’ EOA owners. A Safe7579 K1 signer counts only if it is also a current owner.

A namespace avoids accidental slot overlap. Any code already able to write arbitrary wallet storage remains trusted. These checks cover the management API. They cannot constrain a privileged implementation, upgrade or unrestricted delegatecall.

## Discovery

Keep `verify(bytes)`, `supportsApprovalMode(uint8)` and `executionRoute()`. Add four read-only selectors at the wallet address.

| Proposed query | Local version 1 |
| --- | --- |
| `frameConfigVersion()` | Exactly the ABI word for `uint256(1)` |
| `supportsFrameMode(bytes32)` | `bool` for an outer SENDER layout with all unused bytes zero |
| `isFrameValidatorInstalled(address,bytes)` | `bool` for an active grant matching the validator and exact context |
| `frameValidatorState(address)` | `(uint256 revision, uint256 generation, bool active, bytes32 id, bytes32 contextHash, bytes32 configHash, bytes32 codeHash)` |

All five profiles accept one standalone SENDER (`0x0201`). Only Nexus, plain Safe and unguarded Safe7579 accept multiple atomic SENDERs (`0x0300`). Kernel and protected Safe7579 use one SENDER wrapping a reverting batch. Keep combined approval mode 3 and the existing routes. Use `supportsExecutionMode` for ordinary execution.

For a fresh, revoked or prior-generation entry, return the current wallet counters, false and zero record fields. On code drift retain the stored ID and hashes for revocation, with active false. The context query returns false for every inactive entry. Reject state and membership queries during mutation. Inspect the header and mapping directly in wallet context without querying another discovery selector.

Check all seven selectors for conflicts and complete installation. Verify the pinned profile, route, implementation, handlers, controls and version before installation or selection. Reject unknown, incomplete, malformed or conflicting evidence. Never infer a grant from a module type, an ERC-7579 role or ERC-1271. Fail closed without trying another authority. The helper checks the selector tables where applicable, implementation slots, route, version and live administrator identities against the expected profile. Repeat those checks after initialization and before publishing the grant. These checks must work independently of the locked membership and state queries.

## Storage and transitions

Use the ERC-7201 root for `evmcrispr.frames.validators.v1`. Record the schema version, wallet revision, generation, mutation lock and a validator mapping. Validate the root independently in tests. An all-zero header is uninitialized and starts at revision zero. The first successful write sets schema 1. Reject unknown versions and inconsistent headers. Allow one active context per validator and several validators per wallet.

Every successful mutation advances the wallet revision exactly once. Bind a grant ID to chain, wallet, profile, validator, context hash, configuration hash, generation and installation revision. The ID stays stable when another validator changes. A pending selection must match the **current wallet revision** as well as that stable ID. A change to B invalidates an old selection of A without uninstalling A. A reset invalidates all prior generations. An administrator rotation changes who can manage the wallet immediately. It does not change a test grant’s configured signer. Revoke that grant or reset explicitly.

- **Install.** Require an active profile, expected revision, compatible deployed validator and no stored grant for that validator in the current generation. Revoke a record with changed code before reinstalling. Bind the exact configuration and runtime hash. Call the pinned validator from wallet context using CALL. Publish the grant and emit the installation event only after initialization succeeds. Roll back failures, including malformed callback responses.
- **Inspect and select.** Ignore old generations. Refuse changed or missing code, stale IDs, wrong context or profile and pending mutations. For the test, supply the original configuration, check its hash against wallet storage, and derive the test signer from those bytes. A read-only harness checks eligibility and verifies a distinct typed selection binding chain, wallet, profile, validator, grant ID, context hash, current revision, native nonce and operation hash. Exercise this without issuing APPROVE.
- **Revoke.** Check the signed ID and code hash against the stored grant and verify live administrators. Erase the grant and advance the revision before optional cleanup. Skip missing or changed code. Bound callback gas and copied return data. Emit the grant ID, revision and cleanup outcome. Cleanup failure cannot restore a grant.
- **Reset.** Advance generation and revision even when empty. Emit both values. Never iterate over validators or call them. Old records must neither appear active nor block fresh installation.

Reject nested mutations. Keep the wallet’s record authoritative. Use a disposable validator with versioned callbacks bound to the exact grant and payload. The wallet supplies the caller identity. A direct call to a callback cannot create, replace or erase wallet authority. Keep the test validator’s authority stateless. Bind any callback observations to the wallet and grant ID. Treat initialization as successful only if it returns the exact ABI word for the versioned initialization selector. Reinstallation must succeed after skipped cleanup. Keep native [type-11 callbacks](../../../modules/frames/contracts/interfaces/IFrameValidator.sol) separate.

## Recovery

The supported tooling verifies a signed reset before teardown and a fresh reset before reactivation. Keep a signed revoke or reset available through the same pinned helper after removing every Frames handler and executor or restoring the Safe singleton. Check the proxy, expected implementation or original Safe singleton, and live administrator identity independently of extension discovery. Recovery may skip cleanup entirely when the getters are absent. Test both revoke and reset after full teardown. In the unguarded Safe7579 fixture raise the threshold to 3-of-3 and require all three owners for recovery before and after restoration even though the payment verifier supports thresholds of one and two. Read the namespace directly to verify recovery when getters are absent. Do not require a live validator, working hook or successful cleanup to restore Safe. Ordinary guard restrictions still apply.

Out-of-band removal suspends selection while the installation is incomplete. An identical raw reinstall can make an unrevoked grant visible again. Only revocation or reset retires the grant. Test both supported and raw removal sequences. Preserve unrelated storage, selectors, wallet roles and ERC-4337 behavior.

## Acceptance

1. Exercise every transition on all five profiles. Share a validator across wallets. Install A and B on one wallet, then reject the old selection of A at the same native nonce and reselect A at the new revision. Replay a stale signed management operation too. Reuse identical signed bytes at the same native nonce after revoke, reset and reinstall. Reject them and accept a fresh selection.
2. Check insufficient, repeated, expired, wrong-wallet and former-owner signatures, changed action or context, bad versions, selector conflicts, duplicate installs, reentrancy, failed initialization and failed cleanup. Assert events, storage and revision after each transition. Exercise direct callbacks, including a K1-authorized wallet call, before installation, while active and after revocation. None may change the signer or grant.
3. Submit a valid native threshold transaction carrying insufficient management approval. Reject K1-only administration with and without guards. Check UserOperation validation, execution outcome and unchanged state independently. Check delegated writes separately from ordinary calls. On protected Safe, isolate the guard decision with an otherwise valid helper payload and threshold approval. If an earlier wallet check blocks that path, test the guard separately and record which check ran. Verify the default denial, narrow permission, hook and guard preservation and independent recovery.
4. Retest ordinary payments, signature checks, ERC-4337 and the reference account. Measure modeled payment verification gas separately from management costs. Report any eight-payment prefix above 100,000 gas. Replay existing fixtures without starting Nethermind. Keep new deployments ineligible for host sessions.
5. Independently review the library, wallet integrations, tests and guides. Document the extra approval, profile restrictions and recovery assumptions.

Versioned discovery, separate outer modes and alternative registration and selection require amendments to the [pinned ERC-8286 draft](https://github.com/ethereum/ERCs/blob/5b768841e1cad79d3e105cea89b89a9a63d20d74/ERCS/erc-8286.md). The storage namespace, helper, signatures and test callbacks are local choices.
