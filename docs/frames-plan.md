# EVMcrispr Frames and Hegotá implementation plan

20 December 2026 · Published 2 January 2027 · [Original Frames baseline](https://github.com/EVMcrispr/evmcrispr/tree/5657cd29e3f5cbcfa281eb544bae38b8ecac8bf1)

## Implementation status

The [Frames branch](https://github.com/EVMcrispr/evmcrispr/tree/d9a12ba4a3d70910231e2656abb4b82f652f427b) includes the reference account and the local wallet work through Phase 12.5. The [migration branch](https://github.com/EVMcrispr/evmcrispr/tree/c3fe8cff6fc56e73f79a167fff27c4071a85276a) adds the shared Frames7579 deployment, the [ERC-8286 wallet interface](#127--common-erc-8286-wallet-interface) and [wallet-local validator grants](#128--frame-validator-lifecycle-for-existing-accounts). Wallets can manage grants. Using a grant to authorize a payment is still pending.

| Work | Status |
| --- | --- |
| [Devnet 1](#10-align-the-proof-profile-with-hegotá-devnet-1) | Offline fixtures on a separate local branch. Verify the release and clients before enabling a new profile. |
| [CLI and terminal](#11-run-frames-from-the-terminal-and-cli) | Local checks passed. A standalone ERC-8286 batch committed on Hegotá Devnet 0 in block 50,341. Public tests through both interfaces are deferred. |
| [Existing wallets](#129--reusable-validators-for-current-owners) | Choose the owner adapters, test same-address leanSPHINCS migration and qualify each payment path independently. |
| [Migration and recovery](#13-rehearse-post-quantum-migration-and-recovery) | In design. Start with disposable reference accounts while the wallet adapters are pending. |
| [Sponsorship](#14-expand-sponsorship-and-account-policies), [client comparisons](#15-close-simulator-and-client-differences) and [developer workflow](#16-simplify-the-developer-workflow) | Planned. Run client comparisons alongside each experiment. |

The milestone notes preserve the original local branches, commit IDs and measurements. Some IDs predate regrouping and are only available in the development checkout. Phase 9 supersedes earlier instructions to preserve the legacy owner and devnet paths. The [decision dates](#decision-dates) record the December schedule. They do not establish network availability.

## Milestones

**First account milestone.** Run the same atomic EVML batch from existing Kernel, Nexus and Safe7579 accounts through ERC-4337. Keep the application calls unchanged when a compatible account gains Frames support.

**First Frames milestone.** A developer runs an ordinary `frames:tx` with a funded ERC-8286 test account, reviews the validator, two calls and total fee cap, signs with leanSPHINCS, and sees which effects committed. A second example deliberately reverts the second call in an atomic batch and proves the first call rolled back.

**Migration demo.** Start with a secp256k1 validator, install and exercise a leanSPHINCS validator on the same account, then retire the legacy authorization paths in a rehearsal. Confirm the address, assets and smart-batch executor still work. Repeat the rehearsal with an EOA that also needs to retire its protocol-level key in phase 6.

The Phase 1 baseline recorded 251 passing unit tests across the Frames module, viem-frames, and the development wallet. These cover the existing ethrex and workshop conventions. The branch's `hegotaDevnet` refers to a November ethrex network. The joint Hegotá devnets use different transaction formats. [ACDT #107](https://pq.ethereum.org/briefs/acdt107/) reports that Devnet 0 launched December 14. The next joint network depends on new fixtures and client builds.

## Architecture and draft compatibility

For native migration the existing wallet must be the EIP-8141 sender and issue execution approval in its own address context. Reuse ERC-7579 encoding and the wallet’s existing authority. Require evidence for each wallet version. Keep account policy in `modules/frames` and serialization in `packages/viem-frames`. The reference account remains available separately.

| Responsibility | Where it belongs |
|---|---|
| Verify a proof and expose its claim | EIP-8141 verifier selected by the proof frame |
| Check authority, fees, scope and every authorized call | Wallet-specific verification code, using a delegatecall selector on Kernel, a static fallback and installed executor on Nexus, or a reversible SafeFrames singleton on Safe |
| Issue execution approval | Code running in the sender wallet’s context |
| Run an atomic payment batch | Kernel’s `execute` or a signed group of native SENDER transfers for the supported Nexus and Safe fixtures without hooks or guards |
| Verify the experimental ERC-8286 route | Reference account’s `verify(bytes)` and type 11 validator |
| Exercise limited delegated spending | Separate type 2 TreasuryExecutor with its own sender address |
| Identify a proven configuration, review and simulate | EVMcrispr, with submission gated separately |

Pin the EIP-8141 revision for every profile and the ERC-8286 revision only for reference accounts. The published ERC-8286 examples refer to an earlier EIP-8141. Track these differences in the guide and fixtures. [ERC-8286 validation](https://eips.ethereum.org/EIPS/eip-8286#eip-8141-frame-validator) · [EIP-8141 introspection](https://eips.ethereum.org/EIPS/eip-8141#introspection)

| Earlier assumption | Joint-devnet design to verify against the pinned client |
|---|---|
| Signature list and `SIGPARAM` | Generate leading `PROOF` frames. Check authorized claims through `HASCLAIM`. |
| Canonical hash through `TXPARAM(0x08)` | Use the profile's canonical-message marker and length when checking the claim. |
| Validator selection via keyed nonce | Keep nonce keys empty. The reference account decodes `abi.encode(validator, validatorData)` from the signed `verify(bytes)` argument. Third-party adapters supply their own selection encoding. |
| Native P-256 verifier | Advertise P-256 only on profiles with a tested verifier path. |

## 0. Support Kernel, Nexus and Safe7579 through ERC-7579

[ERC-7579](https://eips.ethereum.org/EIPS/eip-7579) gives us common call encoding and module queries. [ERC-4337](https://eips.ethereum.org/EIPS/eip-4337) supplies the first submission path. Phase 12 investigates native EIP-8141 support independently of [ERC-8286](https://eips.ethereum.org/EIPS/eip-8286). Track account capabilities, network support and remaining signing authorities separately.

### Phase 0 implementation status

Phase 0 is preserved at `cfce0820` on local branch `phase0-erc7579`. Its six commits replace 17 local development commits. The original tip is at `backup/phase0-before-regroup` (`c671582c`). Both tips have tree `2a7d11778a1b337f1f9705fb6b8ac764ab9b0488`. Development continued on `phase1-8141`. All signed tests use disposable local networks.

The first two commits share ERC-7579 encoding and correlate ERC-4337 receipts (`7c304a2e`), then add the inspection helper and structured printing (`cee74761`).

- [x] 0.1 · Safe7579 fixtures (`69bb896e`). Real Safe 1.5.0 proxy with two of three owners, the pinned adapter, and a separately selected K1 validator. The tests exercise mixed bundles, rollback, replay, missing roles, and native Safe execution.
- [x] 0.2 · Verified deployment profiles (`69bb896e`). [Inspection](../modules/accounts/src/helpers/inspect.md) takes a second optional validator address. It checks code and authority at one block. The published Ethereum runtimes were cross-checked through EVMcrispr MCP and reproduced locally for Kernel 0.3.1, two Nexus 1.2.0 implementations and SafeL2 1.4.1 and 1.5.0.
- [x] 0.3 · Self-paid ERC-4337 v0.7 client (`548e17b8`). Bind calls, nonce, fee terms and signing authority to one reviewed operation. Confirm its exact event with the chain RPC. Local Alto 0.0.17 passed all four authorization routes with default validation on Anvil and Geth 1.17.11. Alto 0.0.21 failed to decode the v0.7 trace with its default validation on both clients. Public relay admission remains untested.
- [x] 0.4 · [`accounts:tx`](../modules/accounts/src/commands/tx.md) (`410492bc`). Explicit review in CLI, SDK and terminal, wallet signing, execution-only previews, and account-scoped `@me`. The four CLI routes passed with local Alto. Chromium on a local Kernel account verified that cancellation produced no prompt, and approval produced one signature and the expected transfer.
- [x] 0.5 · [Guide, permissions and offline setup](../apps/evmcrispr-website/src/content/docs/guides/smart-accounts.md) (`cfce0820`). Four signed routes ran the same two-call batch. Tests cover restricted Kernel permissions, stale nonces, guards, hooks and Safe adapter state. The separate native setup proposal is limited to the documented Safe 1.5.0 profile. Recheck adapter state before signing. Changing handlers affects ERC-1271 signatures.

### Phase 0 review and verification

The reviewed changes in `410492bc` recheck composable dependencies after signing, hide transport details on wallet and inspection failures, clarify review data and report ambiguous bundler responses. Recreate any older CLI approval digest from a fresh review. State may still change between the last check and block inclusion.

- EVMcrispr MCP supplied read-only Ethereum code checks for the pinned implementations, validators, adapter, execution helper, EntryPoint, SenderCreator, fallback handler and MultiSendCallOnly versions. The current and older Safe7579 adapters reported the same account ID but different runtime hashes.
- All four routes executed the guide's two calls through Alto 0.0.17 on local Anvil. The packaged CLI also passed all four. An injected test wallet in Chromium exercised cancellation, approval, refusal and resume. Public relay admission and production browser wallet integrations remain untested.
- The [setup procedure](../apps/evmcrispr-website/src/content/docs/guides/smart-accounts.md#optional-safe7579-setup) stops for previously initialized validator or executor lists and active hooks. It only constructs an offline proposal. Selected Safe owners for ERC-4337 must supply recoverable 65-byte ECDSA signatures. Test ERC-1271 integrations before changing the handler.
- 138 focused tests, 71 workspace unit pipeline tasks excluding the simulation module, 82 script tests and 89 build and type-check tasks passed. All seven terminal browser regressions passed. The separate public-fork simulation suite passed 215 tests and skipped 24. Two Gnosis block reads hit HTTP 429 on dRPC and passed separately on viem’s default Gnosis endpoint. An earlier PREVRANDAO mismatch also reproduced on unchanged `frames` and passed on the last full run.

### Shared EVML and SDK work

1. Extract the single and reverting batch encoders from `packages/sdk/src/onchain/smart-execution.ts` into shared SDK helpers. Preserve destinations, values, calldata, ordering, atomic boundaries and source lines. Ordinary calls need no extra executor. Keep the installed type-2 executor and bytecode checks for composable `batch !(...)`.
2. Use `@accounts:inspect($account)` in `modules/accounts` to return a JSON report. Like `@safe:verify`, it can be printed as structured data or queried through `@http:json`. Use `accounts:tx` for submission. Use the same sender scoping as `modules/frames/src/commands/tx.ts` so `@me` resolves to the account while the wallet signs as an authorized owner or validator. Preserve the connected-account handler in `packages/core/src/evml/execute.ts` and existing `safe:propose` and `safe:execute` flows.
3. Begin with deployed accounts. Identify the chain, proxy, implementation or singleton, adapter code, EntryPoint version, supported modes and relevant installed modules. Use versioned profiles and on-chain checks. Replace the simulation helper's account-name substring match. Report unknown configurations and missing capabilities before signing. Never install a module, change a handler or switch submission paths implicitly.
4. Share a bundler client for estimation, submission and receipt lookup. Give each adapter its own nonce selection, signature format, validator context and execution wrapper. Show the effective authority, account, payer and fee bound. Match the receipt by EntryPoint, sender and UserOperation hash. An EntryPoint impersonation call previews execution only. Test real signed validation separately.

### Initial adapter matrix

| Account | First ERC-4337 fixture | Same-address Frames prerequisite |
|---|---|---|
| [Kernel 0.3.1](https://github.com/zerodevapp/kernel/blob/03f7f5cf5871cda0070e4223f196f5b577f6cde2/src/Kernel.sol#L314) | Extend the existing direct owner test with a signed UserOperation and a restricted permission case. | Self-calls to `execute` are possible. Require a verified account-level approval path and equivalent permission and hook checks. |
| [Nexus 1.2.0](https://github.com/bcnmy/nexus/blob/8db1a6e41780dd0cc85298b0cbe6ab493adc6bb5/contracts/Nexus.sol#L149) | Reuse the signed K1 `handleOps` fixture and add bundler coverage. | This version restricts `execute` to the EntryPoint. Contract dispatch needs a compatible implementation that accepts authorized frame self-calls and preserves hooks. |
| [Safe7579](https://github.com/rhinestonewtf/safe7579/blob/1d7e41b2782b0a78b31df486c335debb4bf3b386/src/Safe7579.sol#L253) | Pin the Safe singleton and adapter in `scripts/sync-smart-account-fixtures.ts`. Test a 2-of-3 Safe and an explicitly selected installed validator separately. | [Safe's fallback handler](https://github.com/safe-global/safe-smart-account/blob/v1.5.0/contracts/base/FallbackManager.sol) receives a normal call. The adapter alone cannot issue [`APPROVE` for the Safe](https://eips.ethereum.org/EIPS/eip-8141#approve-calling-convention). Require a proven Safe-context validation path. |

For Safe7579, reuse `modules/safe` to check owners, threshold, enabled modules, transaction guard, module guard and fallback handler. Verify [both adapter roles](https://github.com/rhinestonewtf/safe7579#how-safe7579-works) and initialization. Show whether Safe owner signatures or an installed validator authorizes this operation. Reject a missing requested validator before it can fall back to owner signatures. For a plain Safe, keep native execution available. Offer setup only as a separate owner-reviewed Safe proposal that shows changes to the previous handler and ERC-1271 behavior.

**Done when** each adapter runs the same two-call batch via a signed UserOperation, rolls back the first effect when the second fails, and reports the correct result when another operation shares the bundle. Test an invalid signer, a stale nonce, an unavailable executor and a rejected hook. For Safe7579, test insufficient owners, both missing adapter roles individually, a missing selected validator and continued native Safe operation.

## 1. Pin the protocol revision and build the codec offline

### Phase 1 implementation status

Local branch `phase1-8141` starts at `cfce0820`. The two commits preserve the tree at `backup/phase1-before-regroup` (`19a972ea`).

- [x] 1.1 · [Offline codec](../packages/viem-frames/README.md#offline-proof-frames) (`329fabfc`). The [December 19 revision](https://github.com/ethereum/EIPs/blob/c1f411a6865502735085d31db56703b33103ff21/EIPS/eip-8141.md) uses a seven-field envelope. The installed legacy decoders expect nine or eleven. The new codec keeps total fees, tips, state gas and execution gas explicit, enforces the [six-blob limit](https://eips.ethereum.org/EIPS/eip-7594#specification) and distinguishes elided hash inputs from complete wire bytes.
- [x] 1.2 · [Review and finalization](../packages/viem-frames/src/proof-review.ts) and [deployment checks](../packages/viem-frames/src/proof-profile.ts) (`2537a182`). A frozen review commits to the calls, fees, claims and proof lengths. Finalization accepts detached proofs or complete bytes and compares the full signing preimage. This checks consistency only. A matching proof length does not establish cryptographic validity.
- [x] 1.3 · [Offline example](../apps/evmcrispr-website/src/content/docs/guides/frame-transactions.md#review-proof-frames-offline) and regression coverage. All [13 Ethereum vectors](https://github.com/ethereum/EIPs/blob/c1f411a6865502735085d31db56703b33103ff21/assets/eip-8141/transaction-hash-vectors.json) were checked in Node and Chromium. Independent checks covered 256 generated envelopes, 22 finalization round trips, 77 modified transactions and an isolated Anvil deployment with dummy proof bytes.
- [ ] **Public deployment** remains gated. [Devnet 0](https://github.com/ethereum/execution-specs/releases/tag/tests-hegota-devnet%40v0.1.0) used a different draft. Check the [Devnet 1 release](https://github.com/ethereum/execution-specs/issues/4191), network metadata and verifier support against this revision before assigning a public chain. The host must verify and pin the release separately. The RPC guard checks chain ID, genesis and fork activation before and after the proof callback.

### Phase 1 verification

All 331 focused tests passed across viem-frames, the Frames module and the development wallet. Both code examples ran against the published API locally. The package, terminal and website builds passed. A separate local run passed all 71 workspace tasks outside simulation and all 82 script tests. The wider unit run passed 71 of 72 tasks. The simulation suite initially had three failures. Two passed on isolated reruns. The remaining Gnosis RPC simulation returned zero for `PREVRANDAO` and reproduced unchanged on the original `frames` commit `5657cd29`.

### Phase 1 requirements

- Preserve the existing ethrex and alt-mempool profiles and commands. Give the candidate joint-devnet profile its own identifier. Record the spec commit, fixture release, chain ID, genesis hash, applicable fork, verifier addresses, and supported RPC methods as they become available. Verify the configured network before signing. An unknown revision can still be used to inspect an offline fixture.
- Audit the pinned `@forshtat/hegota-support@0.0.1` dependency against the new vectors. Reuse compatible upstream code. Isolate revision-specific encoding and signing behind the existing viem-frames API.
- Add the type-0x06 proof-frame envelope, empty reserved nonce keys, total fee budget in wei, priority fee per gas, and execution and state limits. Keep explicit units in the API and review. Reject an ambiguous per-gas cap on this profile.
- Treat wire bytes, signing input, transaction ID and payload hash as separate outputs. For the current draft, commit to claims and proof lengths before signing, use the specified SHAKE256 digest and its 32-byte prefix, and validate the final signed bytes against the reviewed request. Keep the devnet behavior tied to its release.

**Done when** the [EIP-8141 vectors](https://eips.ethereum.org/EIPS/eip-8141#test-cases) match byte for byte, including mixed claims, proof replacement and invalid elision flags. Test that changing a call, fee, chain, nonce, verifier, key or proof length invalidates the reviewed signing input. Keep the legacy suites green.

## 2. Discover ERC-8286 accounts and build both execution routes

### Phase 2 implementation status

Local branch `phase2-8286` builds on `2537a182`. Three commits preserve the reviewed tree at `backup/phase2-before-regroup` (`ce2422fe`).

- [x] 2.1 · [Account discovery](../modules/frames/src/helpers/inspect.md) (`19ca3c4f`). `print @frames:inspect($account $validator)` and the `erc8286` field of `@accounts:inspect` show the same observations. Automatic selection needs one unambiguous validator in a complete list or a configured default. A checked host profile pins the account and validator code, chain, route, selection encoding and signer. A successful type-11 probe alone never qualifies an account.
- [x] 2.2 · [Proof sender](../packages/viem-frames/src/proof-send.ts) and [frame receipts](../packages/viem-frames/src/proof-receipt.ts) (`2b9825c8`). The host rehearses the exact request. The sender checks the secp256k1 signature, gives signed preflight its own status, and retries the same bytes only on an explicit drop. A reverted atomic group can include both earlier successful calls that rolled back and later calls that were skipped.
- [x] 2.3 · [EVML transaction and review](../modules/frames/src/commands/tx.md) (`eebbdbaa`). Use `withFrameAccounts` in the direct host. The fixtures exercise both protocol dispatch and contract dispatch, ABI and packed validator selection, and ordinary and smart batches. The host supplies deployment pins, validator profiles, rehearsal, proof generation, submission and normalized receipts. Keep public routes disabled until a matching EIP-8141 release and actual account deployments have been verified.

### Phase 2 verification

The [host guide](../apps/evmcrispr-website/src/content/docs/guides/frame-transactions.md#erc-8286-accounts-in-a-custom-host) ran in Node and Bun with two Solidity account fixtures. The local host used disposable secp256k1 keys and simulated EIP-8141 submission. Anvil executed the decoded contract calls via `eth_call`. This checks the adapter and the EVM effects. Protocol-level validation and a public devnet run remain separate work.

- Both dispatch routes ran the same EVML through 16 scenarios. Twelve layout checks covered all four modes, mixed groups, final group members and script lines. With ERC-7579 single-call mode refused, the direct route still allowed ordinary calls and stopped a composable batch before signing.
- Four offline Chromium checks of the terminal review covered inner destinations, validator, scheme and fee cap. A separate browser check verified that retrying an explicitly dropped transaction reused the original signature and bytes.
- The receipt decoder matched 1,351 legal patterns and rejected 26,642 impossible ones across groups up to six calls. It also checked gas use for calls targeting reserved protocol verifiers.
- 1,313 focused tests passed, along with 60 Accounts integrations, 47 legacy Frames integrations, 71 workspace tasks outside simulation, 82 script tests and 94 build and type-check tasks. The separate Gnosis simulation run passed 216, skipped 24 and reproduced the single `PREVRANDAO` mismatch seen on the original `frames` commit `5657cd29`.

### Phase 2 requirements

Work in `modules/frames/src/{account,frame-action,layout,commands/tx,describe,send}.ts`, `packages/viem-frames/src/{wallet,send,chain}.ts` and the terminal review. Reuse ERC-7579 call encoding from `packages/sdk/src/onchain/smart-execution.ts`.

- Add an ERC-8286 account variant alongside the existing plain sender and owner-signed account. Read `accountId()`, `executionRoute()`, `supportsModule(11)`, `isModuleInstalled(11, validator, context)`, `supportsApprovalMode` and `supportsExecutionMode`. Select a supported adapter for the account's validator encoding. Fail before signing if the route, validator or required mode is unknown or unsupported.
- Share discovery with `@accounts:inspect`. Test a false positive using [Kernel's scoped execution hook](https://github.com/zerodevapp/kernel/blob/c960b42d2ed4adb0d5328f6e762962debdf8e57a/README.md#scoped-execution-hooks), which also uses type 11. Never infer ERC-8286 support from a module number. Require a verified implementation profile and a successful validation rehearsal for that route before marking it ready.
- Add `@frames:inspect` and optional `frames:tx --validator`. Use a configured default when unambiguous. Identify validators from account-specific enumeration or indexed installation events, then confirm current installation on-chain. Report incomplete discovery explicitly.
- Determine the route before building the transaction. For **protocol dispatch (0x00)**, the reference account's default, send each `SENDER` frame directly to its destination. Enforce all call policy during validation. For **contract dispatch (0x01)**, target the account on every `SENDER` frame and encode the original destination, value and calldata inside ERC-7579 `execute`. Preserve the original atomic groups, authorized executor callbacks and script-line mapping.
- Compute the required frame modes from the final frame list. Count only `SENDER` frames. A frame belongs to an atomic group if its own flag links it forward or the preceding flag links it into the group. Check every distinct mode, including both modes in a mixed transaction. The following two-byte prefixes are right-padded with zeros to `bytes32` for capability checks. Keep ordinary ERC-7579 execution encoding for `execute`.

| Number of sender frames in transaction | Independent frame | Frame in an atomic group |
|---|---|---|
| One | `0x0201` | `0x0200` |
| Multiple | `0x0301` | `0x0300` |

- Preserve the `frames:tx` and `batch` syntax. Derive leading proof frames from the account policy. For the first case, generate one proof, a sender verification approving execution and payment, and the user calls. Map every generated frame back to its role or script line.
- Use a secp256k1 fixture as a control to isolate transport and receipt problems. Review the resolved profile, sender, proof scheme, payer, fee ceiling, and atomic groups. Reject unsupported `post-verify` and relay combinations before a wallet prompt. Preserve cancellation and exact-byte retries.
- Implement per-frame receipt decoding and report committed, reverted, skipped and rolled-back actions. Keep a missing preflight result distinguishable from a successful check. Validate the RPC's returned transaction ID using the selected revision.

**Done when** the same script runs through the normal EVML entry point against fixtures for both routes, including a third-party account with a different validator encoding. Verify all four frame modes, a mixed group, its final member, and a smart batch. Check that the review shows the original inner calls and exact fee cap, the signed payload matches the review, and a failed atomic group is accurately reported.

## 3. Build the ERC-8286 reference account and secp256k1 validator

### Phase 3 implementation status

Local branch `phase3-8286` builds on `eebbdbaa`. Three commits preserve the reviewed tree at `backup/phase3-before-regroup` (`a2d3d3d5`).

- [x] 3.1 · [Account and factory](../modules/frames/contracts/FrameAccount8286.sol) and [secp256k1 validator](../modules/frames/contracts/validators/Secp256k1FrameValidator.sol) (`48a05aca`). The CREATE2 address binds the route, validator, initial configuration and salt. A direct deployment costs more gas than a clone. Module type 2 retains its executor role. Module type 11 authorizes the transaction. Only the account grants approval, after checking the active frame, scope, sender, modes and destinations. The account stores the signer. Its validator reads the signer and tests the canonical claim. The fixed opcode helpers are created by the contracts at nonce 1. Read the actual account nonce for signing.
- [x] 3.2 · [Local execution tests](../modules/frames/test/eels) (`039749b8`). The [ERC-8286 interfaces](https://github.com/ethereum/ERCs/blob/30bfdf9cd3c6c31eb180dded09c2e162a2c248e2/ERCS/erc-8286.md) use the [Phase 2 proof format](https://github.com/ethereum/EIPs/blob/c1f411a6865502735085d31db56703b33103ff21/EIPS/eip-8141.md). The [upstream EELS draft](https://github.com/ethereum/execution-specs/pull/4209) at `23830a1999da3dcdb1b4b64254d53e42c0aa3df4` differs in proof elision, transaction ID and the zero-message rule for HASCLAIM. A test-only adaptation accounts for these differences. EELS still checks secp256k1 proofs, executes the deployed bytecode, applies approval, collects fees and produces receipts.
- [x] 3.3 · [EVML deployment and prediction](../modules/frames/src/commands/new-account.md) (`e122bd04`). Prepare `referenceFrameAccount({ chainId, signer, route, salt })` outside the script and pass its profile to `withFrameAccounts`. The helper `@frames:reference-account($validator $initData $salt $route)` predicts the same address offline. Run `frames:new-account $account --validator $validator --init-data $initData --salt $salt --route $route` on a pinned test chain with the canonical deterministic deployer. Route 0 uses protocol dispatch and route 1 uses contract dispatch. The initial data is the ABI encoding of the signer address. The owner-based command is unchanged.
- [x] **Native client confirmation** passed on the unmodified [Nethermind transition tool](https://github.com/NethermindEth/nethermind/pull/17101) at `cd4c64c9fbc3f5056c0a5c9b5626baf581f3d2f9` built with .NET SDK 11.0.101. The local `Eip8141Prototype` fork processed signed transactions. Nine deployment and funding transactions prepared the state. Of 27 cases, 11 produced receipts and 16 were rejected as expected. The checks covered the signed transaction IDs, fee debits, recipient balances and nonce changes.
- [ ] **Public devnet deployment** remains gated. Unmodified EELS rejected the pinned preimage at proof verification. A separate control signed with EELS’s own preimage reached HASCLAIM and failed because EELS treats the zero message as literal there. The local client run did not exercise public RPC or mempool admission. Recheck the [Devnet 1 tracker](https://github.com/ethereum/execution-specs/issues/4191), release, client, genesis, fork and verifier addresses.

### Phase 3 verification

The [client replay guide](../modules/frames/test/eels/README.md) runs the same 27 cases on Nethermind and the adapted execution specification. The account paid its own fee on both routes. The two self-payment prefixes used 37,146 and 37,239 gas including the proof. Traces from both clients showed five storage reads in the sender, one canonical claim query and a single approval in the account context. A prefunded opcode helper rejected a direct approval attempt. The public validation rule only allows the sender’s storage, so deployment happens separately.

Independent local EVML runs used disposable signing keys and checkpointed Anvil state. In both clients the recipient gained 38 wei from three successful transfers. The rollback case left 11 wei from calls outside the failed group. The real ERC-8211 executor produced the expected storage value of 12 from one constant and one runtime value. The Nethermind transition tool exposes aggregate status. The adapted Python execution spec supplied the per-frame receipt data to the test host.

Verification cost grows with the number of sender frames. In a separate EELS experiment, 48 independent zero-value sender frames fit the 100,000 execution-gas public prefix budget on both routes. With 54, the two prefixes needed 101,755 and 103,429 gas. These figures apply to the tested builds and calls. Rehearse the exact transaction.

### Native control receipts

These IDs refer to the deterministic local fixture on chain 31337. The gas column is the transaction charge reported by Nethermind. The prefix figures above cover proof and verification only.

| Route | Transaction ID | Charged gas | Recipient gain |
|---|---|---:|---:|
| Protocol | `0x5ab31e795b85277a32d8b9cd511e45c3228be8c1bae01fdb153252b23a1ae309` | 255,869 | 38 wei |
| Contract | `0x421aedda893b3e64dc2d2c3d61a3bc10d75855797e85a711ab6243ee5f381926` | 90,098 | 38 wei |

### Deployment and regression checks

The EVML command deployed the factory, validator and first account in three transactions. The second route needed only its account deployment. Reusing the same configuration spent no additional nonce. A wrong genesis, missing profile, zero signer or changed account, validator, factory or helper code stopped the command before any send. Both newly created accounts executed self-paying transfers on the two local clients.

The [deployment example](../apps/evmcrispr-website/src/content/docs/guides/frame-transactions.md#deploy-the-reference-account-on-a-disposable-node) ran twice per route against a fresh Anvil with the built Node packages. The EVML helper and the host agreed on 64 addresses across eight signers, both routes and four salts including the maximum uint256. Offline Chromium and Node also agreed on the runtime hashes.

- Passed 1,320 focused tests, 60 Frames integrations, 60 Accounts integrations, 71 workspace tasks outside simulation, 82 script tests, 73 type generation tasks and 94 build and type-check tasks. The generated Solidity artifacts matched a fresh build. The documentation, module registry and changed TypeScript checks passed.
- The separate simulation suite passed 216 tests and skipped 24. One [Gnosis fork comparison](../modules/sim/test/unit/backend-suite.ts#L525) reproduced the baseline failure on `5657cd29`. The public RPC returned zero for `PREVRANDAO` under `eth_simulateV1` and the block value under `eth_call`. Phase 3 leaves that simulator unchanged.

Final review caught a misleading recipient on contract dispatch. OpenZeppelin interprets a zero address in the ERC-7579 wrapper as the account itself. The reference route now rejects an explicit zero SENDER destination before review, including in an ordinary batch or a smart batch. An intentional self-call must name the account. Protocol dispatch and DEFAULT calls keep their direct targets.

### Phase 3 requirements

Add `FrameAccount8286.sol`, `FrameAccountFactory8286.sol`, interfaces for `IERC8286FrameAccount` and `IFrameValidator`, and `validators/Secp256k1FrameValidator.sol` under `modules/frames/contracts`. Reuse compatible upstream implementations where available. Update contract artifacts, `addresses.ts`, `commands/new-account.ts` and account prediction together.

- Preserve type-2 executors. Add type-11 installation, removal, module-type checks, lifecycle callbacks and queries. Restrict changes to authorized account operations. Bind the initial validator and configuration to deterministic account creation and initialize atomically. Verify an existing deployment before reusing its address.
- Implement `verify(bytes)`, `executionRoute()` and `supportsApprovalMode(uint8)`. Check the active frame is a `VERIFY` targeting this account. Read the actual frame context through introspection. Require an installed type-11 validator and call its read-only `validateFrame(bytes)` with validator-specific data.
- Mask the returned mode with the allowed scope. Bit 0 grants payment and bit 1 grants execution. Only the sender can approve execution. Clear execution if any sender mode is unsupported or a contract-dispatched sender frame resolves outside the account. Enforce supported approval modes on the final result. Revert on zero. The account alone issues `APPROVE`.
- Keep mutable key and policy data in sender storage. Use a stateless validator that can query the account's configuration and check the claim against its trusted verifier, authorized key and canonical transaction message. Trace the full call path against [EIP-8141 public validation rules](https://eips.ethereum.org/EIPS/eip-8141#mempool), including the sender-only storage read restriction.

**Done when** a funded account executes a self-paying secp256k1 control transaction on a compatible client. Exercise all four approval results, excess scope, a missing or removed validator, a type-2 executor selected as a validator, an unauthorized install, a `DEFAULT` call to `verify`, and one external target among contract-dispatched sender frames. Confirm the expected approval or rejection on-chain even when the EVML builder is bypassed.

## 4. Add leanSPHINCS to the same account

### Phase 4 implementation status

Local branch `phase4-lean` builds on `e122bd04`. The four commits have the same final tree as `backup/phase4-before-regroup` (`d1174a31`).

- [x] 4.1 · [Signing adapter and submission](../packages/viem-frames/README.md#experimental-leansphincs-signer) (`b04a5186`). `leanSphincsProvider` pins the public key. The host supplies the signer and trusted local verification. Only the public key and signature cross the signer boundary as outputs. Verification of the final proof precedes preflight and submission, including when a provider returns a complete transaction. The existing loopback wallet keeps its original restrictions.
- [x] 4.2 · [Stateless type-11 validator](../modules/frames/contracts/validators/LeanSphincsFrameValidator.sol) (`1892d5bc`). The account stores a nonzero 36-byte public key. The validator checks a 70-byte claim at `0x81a3` consisting of `0x2420`, the raw public key and a 32-byte zero marker for the canonical digest. Only the account grants approval. The existing 24 contract artifact exports are unchanged.
- [x] 4.3 · [Client checks](../modules/frames/test/eels/README.md) (`c1095cff`). Replayed the same signed local transactions with [Nethermind PR #17101](https://github.com/NethermindEth/nethermind/pull/17101) at `cd4c64c9fbc3f5056c0a5c9b5626baf581f3d2f9` and [EELS PR #4209](https://github.com/ethereum/execution-specs/pull/4209) at `23830a1999da3dcdb1b4b64254d53e42c0aa3df4`. Nethermind used the unchanged `Eip8141Prototype` transition tool built with .NET SDK 11.0.101. EELS used the same three test-only draft adaptations as Phase 3. Both clients use lean-pq 0.23.0 beta 3 for verification.
- [x] 4.4 · [EVML and host configuration](../apps/evmcrispr-website/src/content/docs/guides/frame-transactions.md) (`f4ff7fcf`). For fresh accounts, build `referenceLeanSphincsAccount({ chainId, publicKey, route, salt })` and register its profile through `withFrameAccounts`. Use the returned validator and raw public key in `frames:new-account --validator … --init-data …`. For an existing account, keep its original address, route and code hash. Pin the installed validator, select it with `frames:tx --validator` and verify the on-chain key. Adding another validator leaves existing authorities in place.
- [ ] **Public deployment** stays gated. Confirm the exact fork, genesis, release, verifier, signer and receipt dialect independently. Test mempool admission and public RPC only on a compatible network with a dedicated test signer. This work does not enable mainnet or assert general interoperability.

### Phase 4 verification

The [pinned EIP-8141](https://github.com/ethereum/EIPs/blob/c1f411a6865502735085d31db56703b33103ff21/EIPS/eip-8141.md) uses [ethereum/lean-sphincs e03316d](https://github.com/ethereum/lean-sphincs/tree/e03316dff00781c6e11a9ddaba15d3f6b63a87d5). The signer receives the 32-byte signature hash with four trailing zero bytes. The local signer `py-lean-pq==0.23.0b3` (protocol 6) reproduced all four standard vectors for two keys byte for byte. The independent Python reference verifier also accepted those signatures. The [newer parameter set](https://github.com/ethereum/lean-sphincs) with 40-byte keys and 6,772-byte signatures needs a separate profile. These experiments use disposable keys.

The client suite runs on disposable chain 31337. The same 24 signed cases produced 12 receipts and 12 expected rejections per client. Both routes tested fresh accounts, an installation authorized by secp256k1 and a later removal of secp256k1 authorized by leanSPHINCS. The old validator failed at nonce 5 and the new validator succeeded at the same nonce. A second replay of a successful transaction failed with a stale nonce. The wrong key, wrong verifier and changed call data also failed. The 27 original controls still pass.

The two-call self-payment prefix used 56,284 gas for route 0 and 56,346 for route 1. The proof uses 21,300 including warm access, leaving at most 78,700 for verification within the public gas limit. Both traces read configuration from the account. These measurements do not establish public admission.

### Receipts from the local fixture

The [replay commands](../modules/frames/test/eels/README.md) generate these deterministic IDs. Route 0 uses protocol dispatch and route 1 uses contract dispatch. Each sender paid its own fee at two wei per gas unit. In EELS a frame status of 1 means it executed successfully. The final zero in a rollback case reverses the earlier call in that atomic group. The payer still pays gas and consumes its nonce. Nethermind reports aggregate status 1 for success and 0 for rollback.

| Case | ID | Status by frame | Gas on Nethermind | Gas on EELS | Recipient gain |
|---|---|---|---:|---:|---:|
| fresh self-pay 0 | `0x4cd9a36ae1ae69b7a6a96f5684841a4ba8bab4cee94dc4a682190a89898f7e04` | 1 1 1 1 | 486,200 | 579,536 | 19 wei |
| atomic rollback 0 | `0x764168a48ebeea55e193ce17f859f49c9549c8137d67b19d856d9f01430ec513` | 1 1 1 0 | 301,576 | 394,912 | 0 wei |
| installed self-pay 0 | `0x1989c2412c7ff92bf988372ae122ef78895411fe33980391a23f361a98ea8965` | 1 1 1 1 | 302,600 | 395,936 | 19 wei |
| PQ after removal 0 | `0xc52fdd8daf6b6520269756292c0b20236e80a8d77739d769fa4ae4c709af173e` | 1 1 1 1 | 302,600 | 395,936 | 19 wei |
| fresh self-pay 1 | `0x27698f17347ddfe4869878c53d0f5d0328a7ffd4984d2bb6538f67ae9c2ede11` | 1 1 1 1 | 321,288 | 414,624 | 19 wei |
| atomic rollback 1 | `0x6240a631148dfc196227c7a233b20fe9b1a5dcf095ab3d3dd616481409fe0b67` | 1 1 1 0 | 310,920 | 404,256 | 0 wei |
| installed self-pay 1 | `0xecb5ccf5bbc0fdb01268277678ad56833f8ca64aa2cc924dfda2cb790af8f4c6` | 1 1 1 1 | 321,288 | 414,624 | 19 wei |
| PQ after removal 1 | `0x79add95e427ed9f0748216c2d26d775cc30d026c2bd6971b68ed7c9b39189f21` | 1 1 1 1 | 321,288 | 414,624 | 19 wei |

Nethermind and EELS charge different amounts for the same bytes. In these rows the difference is 93,336 gas. The pinned Nethermind build uses a 9,000 base and 48 gas per protocol proof byte in the floor. The EELS build uses a 12,000 base and 64 gas per byte. For one 5,646-byte signature when the floor applies to both, the difference is 3,000 + 16 × 5,646. Phase 5 should compare charges by profile.

### EVML checks

On a disposable Anvil, a configured host deployed fresh accounts on both routes. The host passed the signed bytes to local state transition tools. A second test began with a secp256k1 account and installed the new validator using an authorized frame. Loading the resulting account state into the local node let EVML discover and use the new key at the original address. In both tests three calls transferred 38 wei. A failed atomic group left only the 11 wei from calls outside that group. A separate ERC-8211 test used an installed executor and produced the expected storage value of 12 from a literal and a runtime value.

The host recorded explicit review, rehearsal, signing, local cryptographic verification, signed preflight and submission. A cancelled request, incorrect public key, altered helper, stale nonce before or after signing and modified proof all stopped before submission. A browser check compared an offline Chromium build against Node using the same external signer. The 6,077-byte envelope and signing hash matched. All 64 secp256k1 predictions and hashes from Phase 3 stayed identical.

The local receipt comparison records transaction IDs, gas, status, fee checks and rejection reasons. Match by case index because a stale replay has the same transaction ID. The [local walkthrough](../modules/frames/test/examples/lean-sphincs.ts) covers both routes through review. For signed execution use the client replay commands.

### Regression checks

The focused run passed 1,338 tests. The Frames suite passed 67 integration tests, and the Accounts suite passed 60 including Kernel, Nexus and Safe7579. All 71 workspace tasks outside simulation and 82 script tests passed. The 73 type generation tasks and 94 build and type-check tasks passed. Documentation validation reported no errors or broken relative links.

One independent Gnosis fork comparison still fails at [backend-suite.ts line 525](../modules/sim/test/unit/backend-suite.ts#L525). The public RPC returned zero for `PREVRANDAO` under `eth_simulateV1` and a nonzero value under `eth_call`. This also reproduced at the original frames revision 5657cd29. The separate simulation suite reported 216 passes, 24 skips and this single failure. Phase 4 leaves that simulator unchanged.

The public joint-devnet proposal and this pinned revision can diverge. Consult the [Ethereum PQ engineering note](https://pq.ethereum.org/briefs/eip8141/) before choosing the signer for another fork. Recheck the verifier address, key representation, claim layout, digest extension and signature size together.

### Phase 4 requirements

Work in `modules/frames/src/{account,addresses}.ts`, the account contracts and wallet integration.

- Pin a maintained signer to the released parameters and verify it against upstream examples. Keep key material in the signer. Use a disposable funded test account. The existing development wallet is loopback-only, so use a separate devnet signer for public testing.
- Add `validators/LeanSphincsFrameValidator.sol` and a matching signer adapter. Use the same account interface and execution routes as phase 3. Check the profile-specific key representation, canonical message and trusted verifier with `HASCLAIM`. Support both a fresh PQ account and a validator installed on an existing modular account.
- Check that the selected signer and on-chain account agree. Test valid authorization, a wrong key, a wrong verifier, changed call data, a stale nonce and cancellation. Confirm a PQ-only policy rejects a legacy signature alone.

**Done when** a real execution client verifies the proof, charges the intended payer and executes the expected calls. Test the same fixture on a second client before describing the flow as interoperable. Record client versions, profile revision, transaction IDs and observed receipts.

## 5. Exercise actual validation in simulation

### Phase 5 implementation status

Local branch `phase5-simulation` starts at `f4ff7fcf`. The four commits preserve the reviewed tree at `backup/phase5-before-regroup` (`36327d63`).

- [x] 5.1 · [Price proof frames](../packages/viem-frames/src/proof-frames.ts) (`ce06704b`). `proofFrameBudget` uses each committed proof length, the encoded frame size, the weighted calldata bytes, the execution and state limits and the transaction's total fee cap. The payer reserves `maxCost`. Settlement applies the refund cap, the execution floor, surviving state charges and actual priority fees. Pricing also supports blobs. The reference simulator handles self-paying transactions without blobs.
- [x] 5.2 · [Run the new gas schedule and read opcode memory](../modules/sim/test/unit/frame-bridge.test.ts) (`42ac7772`). EthereumJS and revm use the proof schedule for this revision. Legacy Hegotá settings remain separate. The opcode bridge reads a bounded slice of live EVM memory for HASCLAIM. Both engines enforce the same unsigned 128-bit effective gas price range and a four MiB bound on these reads, above the draft execution budget.
- [x] 5.3 · [Simulate a reviewed ERC-8286 transaction](../modules/frames/src/simulate) (`ae630d49`). The public `simulateProofFrameTransaction(review, sim, options)` returns a structured receipt. The host can stage matching bytes with `withFrameAccounts({...host, simulation: { rawTransaction }})`. A signed run checks the proof locally, the fork nonce, deployment code, the validator’s HASCLAIM query and the final APPROVE from the account. A leanSPHINCS host must provide a trusted local `verifyLeanSphincs` callback. Omitting the signed input gives an impersonated execution preview with estimated fees and unknown authorization. The receipt separates execution from authorization and relay eligibility. A rolled-back group can still have verified authorization. A rejected proof cannot produce a successful receipt. The simulator never signs or broadcasts.

Both engines support the direct self-paying reference accounts on the two routes. They cannot reproduce general cross-frame state gas refills. Body `APPROVE`, `SELFDESTRUCT` and nested calls to reserved protocol verifiers abort the simulation because the ordinary engines lack the required draft behavior. The synthetic block producer is the zero address. Do not rely on these results for arbitrary validator implementations or public chain support.
- [x] 5.4 · [Reproduce the client comparison](../modules/frames/test/eels/README.md) (`0c130525`). Follow the [setup instructions](../modules/frames/test/eels/README.md) to prepare the pinned clients and public test signer. In `modules/frames`, run `bun run test:compare` for the two local engines and two reference clients. Run `bun run example:proof` for the [EVML walkthrough](../apps/evmcrispr-website/src/content/docs/guides/frame-transactions.md) with a new disposable local chain.

### Phase 5 measurements

The [simulator comparisons](../modules/frames/test/eels/README.md#compare-both-local-simulators) use a disposable chain with ID 31337, a base fee of 1 wei and a priority fee of 1 wei per gas. The table shows total charged gas. Route 0 uses protocol dispatch and route 1 uses contract dispatch. Every row used a real leanSPHINCS signature. The account's validator queried the verified claim. The account approved payment and execution with scope 3.

| Signed example | EthereumJS | revm | Nethermind | EELS | Frame status | Recipient gain |
|---|---:|---:|---:|---:|---|---:|
| Success on route 0 | 486,200 | 486,200 | 486,200 | 579,536 | 1 1 1 1 | 19 wei |
| Rollback on route 0 | 301,576 | 301,576 | 301,576 | 394,912 | 1 1 1 0 | 0 wei |
| Success on route 1 | 321,288 | 321,288 | 321,288 | 414,624 | 1 1 1 1 | 19 wei |
| Rollback on route 1 | 310,920 | 310,920 | 310,920 | 404,256 | 1 1 1 0 | 0 wei |

The two successful calls transfer 7 and 12 wei. A failing second call rolls back the first transfer and its log. Frame status 1 means the call ran successfully even when its effects were later reversed. The sender consumes one nonce and pays the fee in either case. The first success creates the recipient and uses 183,600 state gas. That account already exists at the start of the second route. Each simulation uses the state just before its transaction.

The verification prefixes used 56,284 gas on route 0 and 56,346 on route 1. Nethermind supplies aggregate status and logs. EELS supplies frame-level receipts with the three test adaptations described in Phase 4. EELS charges 93,336 more gas in these four floor-bound examples. The simulator follows the [pinned draft](https://github.com/ethereum/EIPs/blob/c1f411a6865502735085d31db56703b33103ff21/EIPS/eip-8141.md#gas-accounting). This checks local validation and execution. Relay, mempool admission and public network compatibility remain untested.

The Gnosis regression used the authorized dRPC endpoint for read-only fork data. All 72 workspace tasks passed, with 4,670 tests passing and 24 skipped. The Gnosis tests used the automatically selected block 49,892,000 on the last run. The separate simulator rerun at finalized block 49,891,695 passed 283 tests with 24 skipped. The default public RPC returned different PREVRANDAO values at block 49,891,695 in `eth_call` and `eth_simulateV1`. Both dRPC reads matched the finalized block. None of the proof transactions ran on Gnosis.

For the newer block check, an isolated copy of `scripts/anvil-config.ts` selected that exact block instead of rounding down. The backend tests and their assertions were unchanged. The checkout still uses its usual block selection. The receipts file records the finalized block hash and its observed mixHash.

Across the 24 signed transactions each simulator accepted 12 and refused 12. The comparison used the same signed payload digests as Phase 4. Accepted transactions matched the native fees, nonce changes, recipient gains and ordered logs, as well as the adapted EELS frame results. The rejected cases left both sampled balances and the nonce unchanged. Sixteen interpreter runs covered both routes, both engines, success and rollback with and without a signature. Only the eight signed runs verified a proof. None requested signing or submission from the fork.

The focused suite passed 1,350 tests, the Frames integration suite passed 111 and the Accounts suite passed 60, including Kernel, Nexus and Safe7579 through local Alto. The script suite passed 82 tests. All 20 Rust tests passed. The checked-in WebAssembly binary matched the rebuild, and an offline Chromium smoke test using preverified claims executed the account validation code and observed both opcodes on both routes.

The committed comparison also runs all cases sequentially, starting from the setup state. It exposed an EthereumJS cache that had carried warm addresses and original storage across actions. Correcting the transaction boundary restored the route 0 rollback verification cost from 16,284 to 34,984 gas. Among the 12 refusals, two failed proof checks and five failed account validation. Authorization remained unknown for five unsupported or stale requests.

Both clients also passed the 27 secp256k1 cases, including 16 rejections. The example in the guide was executed separately with the documented addresses and both engines. Documentation validation checked 720 blocks and 1,250 relative links. The workspace completed 73 type generation tasks and 96 build and type-check tasks.

The comparison uses the full local fixture verifier so a valid proof for a different key reaches the account, where policy rejects it. A separate run used the signer adapter bound to the configured key. That adapter stopped the same fixture earlier, at its own key check.

Sixteen further signed simulations checked refund cancellation, state gas reuse within a frame, a state budget one gas short and atomic rollback. A refund of 11,616 gas in one frame was canceled by a later write. Both engines allowed a write, clear and rewrite with 97,920 state gas and rolled back with 97,919. The synthetic block producer received the same priority fees as the Nethermind beneficiary in all 12 accepted cases. The beneficiaries have different addresses, so the comparison uses balance changes.

The full workspace run used an isolated Anvil port after two simultaneous fork runs interfered on the default port. The other 71 tasks succeeded before the retry and Turbo reused them. The simulator tests ran again on the isolated port. Each of the first three grouped commits also passed an independent build and focused tests.

### Phase 5 requirements

Start the gas and receipt work alongside step 2. Use `modules/frames/src/simulate` and the EthereumJS and revm backends in `modules/sim`.

- Replace the fixed 65-byte signature assumption for the new profile. Calculate proof and calldata costs, validation budgets, the payer reservation and the settlement from the pinned revision. Compare against execution fixtures.
- Keep unsigned sender impersonation available as an execution preview. For a signed run, validate proofs, expose verified claims to `HASCLAIM`, execute the account's real `verify(bytes)` and validator call, and trace the final `APPROVE`. Use a compatible client where a backend lacks these capabilities. Report execution, authorization and relay eligibility separately, marking untested checks as unknown.
- Run the success and rollback examples on both backends and on the target client. Compare balances, nonce, logs, payer, gas and per-frame status. Verify rollback of the application effects while accounting for fees and the consumed nonce.

**Done when** both examples have reproducible results, any known simulation differences are surfaced, and the guide includes the exact supported network and wallet setup.

## 6. Manage validators and rehearse migration

### Phase 6 implementation status

Local branch `phase6-migration` extends `phase5-simulation`. The rehearsal uses a direct, self-paying reference account on disposable chain 31337. The base chain and public accounts are unchanged.

- [x] 6.1 · Inspect authority (`e5924b25`). `print @accounts:inspect($account)` and `print @frames:inspect($account)` include a structured `migration` section. They report account permissions separately from protocol delegation, flag contradictory validator observations as unknown and disable automatic retries. A balance snapshot covers native currency. A code observation alone cannot verify protocol key revocation.
- [x] 6.2 · Manage validators (`c82530df`). [Install](../modules/frames/src/commands/install-validator.md) and [uninstall](../modules/frames/src/commands/uninstall-validator.md) require standalone, reviewed reference self-calls. Removing a validator requires a different, installed authorizer. The guard covers the supported tooling. Direct contract calls and third-party executors can bypass it. Existing deployments and bytecode pins are unchanged.
- [x] 6.3 · Rehearse migration and rotation (`6a96b4ff`). With a dedicated host, use [`frames:migrate $account`](../modules/frames/src/commands/migrate.md) or [`frames:rotate-key $account`](../modules/frames/src/commands/rotate-key.md). The host prepares reviews with `prepareFrameMigration` and supplies externally signed transactions and three disposable forks. The harness compares the reviewed block number, hash, timestamp and base fee to each fork. These are local consistency checks. The protocol signatures alone do not bind the block hash. Each command returns a JSON report without a send action. A failed initialization rolls back, then the old key works. A recovery rehearsal tests failed and successful reinstatement using the surviving leanSPHINCS key. A fresh final fork proves the new key before retiring the secp256k1 validator. The old key fails at a valid nonce, then the signed smart batch succeeds at that same nonce.
- [x] 6.4 · [Run the example](../modules/frames/test/examples/migration.ts) (`be9a393d`). Follow the [signer setup](../modules/frames/test/eels/README.md) and run `bun --no-env-file run example:migration` from `modules/frames`. The [guide](../apps/evmcrispr-website/src/content/docs/guides/frame-transactions.md) describes the two routes, executor and application checks.

### Phase 6 observations

The local receipts include `example` for the published script, `commands` for independent command runs, `frames` for the additional signed controls and `erc4337` for the existing account profiles. Each run uses different disposable accounts. The command runs used the public test signer and disposable ECDSA keys. Each route ran 15 signed steps on both EthereumJS and revm. Both engines agreed on fees, nonce effects, authorization and execution. This table uses only the five steps of the final branch. Amounts are fees in wei at the test fee settings.

| Dispatch | Install | Prove new key | Remove old key | Rejected old key | New smart batch |
|---|---:|---:|---:|---:|---:|
| Protocol | 1,241,322 | 601,232 | 617,872 | 0 | 1,488,272 |
| Contract | 1,247,236 | 621,968 | 638,608 | 0 | 1,508,752 |

The smart batch captures 7 from one call and uses it in another through the installed composable executor. Independent signed controls observed sender-only storage access during VERIFY. A raw external sender call succeeded on protocol dispatch and failed on contract dispatch. Use contract dispatch when the account must mediate execution. The executor remains installed and needs its own authority review. Relay eligibility is unknown.

Before and after rotation, the original EOA could authorize a separate one-owner Safe and sign an ERC-20 permit for its own allowance. Its signature failed for the Frames account directly, for a Safe relying on that account as a contract owner and for a permit in the account's name. These checks cover the tested applications only. Recovery needs the surviving key and cannot recover from losing all keys. No irreversible transition or protocol-level revocation was attempted.

Kernel, Nexus and Safe7579 remain ERC-4337 only for the inspected deployments. For Kernel, Nexus and both Safe owner and validator paths, the independent EntryPoint checks covered a rejected signature, atomic rollback and successful transfer of 19 wei. None has a documented, authorized upgrade with compatible storage in this work. A future dual-route comparison requires that evidence first. A replacement address would also require an inventory of assets, approvals and roles.

### Phase 6 verification

The workspace test run used a read-only public Gnosis fork. The local migration example and the application probes used their own disposable chain. No public transaction was submitted.

| Check | Result |
|---|---|
| Workspace unit tasks | 4,688 passed, 24 skipped across 72 tasks |
| Script tests | 82 passed |
| Frames integration | 141 passed |
| Kernel, Nexus and Safe7579 integration with local Alto | 60 passed |
| Simulator integration for EthereumJS, revm and frame transactions | 44 passed |
| Type generation, selected builds and type checks | 73 type generation tasks and 96 build and type-check tasks passed |
| Documentation | 726 snippets checked, 493 skipped, 1,260 relative links and 1,466 descriptions checked without errors |

### Phase 6 requirements

- For Kernel, Nexus and Safe7579, classify each deployment as ERC-4337 only, eligible for a specific upgrade rehearsal, or verified for both paths. Require a documented, authorized upgrade or extension compatible with the exact deployment and storage layout. Keep unsupported deployments on their existing path. A new address requires a separate plan for transferable assets, roles and approvals.
- On a fork with Frames enabled, snapshot the address, balances, owners, thresholds, permissions, hooks, guards, modules and recovery paths. Rehearse initialization under the current authority and prove failure leaves the account usable. Prefer contract dispatch for accounts with execution hooks. Compare the same allowed and denied calls on both paths from equivalent snapshots. Check external sender targets, unauthorized self-calls, limits, rollback, ERC-1271 and any validation-time reads outside sender storage. Record relay eligibility separately.
- Treat Frames enablement and post-quantum migration as separate milestones. During coexistence, never retry a rejected Frames operation through ERC-4337 automatically. Inventory all remaining classical authority, including root signers, Safe owners, fallback signature checks, modules, upgrades and recovery, before claiming post-quantum protection.

- Add `frames:install-validator` and `frames:uninstall-validator` as authorized account operations inside `frames:tx`. For `frames:rotate-key`, require a successful rehearsal with the new key and a tested recovery path before removing the old one. Prevent removal of the last usable validator. Surface any remaining ECDSA authority through other validators, executors, recovery paths or ERC-1271.
- Demonstrate a same-address change from secp256k1 to leanSPHINCS. Install the new validator using the current authority, then authorize a separate transaction with the new key. Rehearse removal of the old validator. Confirm a fresh transaction signed by the old key fails for lack of authority at a valid nonce, while the new key can still run the smart batch.
- Add a read-only migration report to `@frames:inspect` and a fork rehearsal to `frames:migrate`. Identify current delegation, check destination code, rehearse key initialization and recovery, and simulate representative Safe, ERC-1271 and permit operations before and after the change. Verify a failed atomic initialization leaves the original authority usable. Keep any real irreversible migration in a separately reviewed change. [EIP-7851](https://eips.ethereum.org/EIPS/eip-7851) · [EIP-8151](https://eips.ethereum.org/EIPS/eip-8151)

**Done when** the rehearsal reports account-level and protocol-level authority independently, tests successful and failed recovery, and demonstrates the expected post-migration permissions on the same address.

## 7. Extend policies and sponsorship

### Phase 7 implementation status

Local branch `phase7-policy` extends `phase6-migration`. The tested route uses direct ERC-8286 accounts, protocol dispatch (route 0) and disposable signatures on local chain 31337. The existing public send paths are unchanged.

- [x] 7.1 · [Authorize a quorum](../modules/frames/contracts/validators/ThresholdFrameValidator.sol) (`b16fb2e4`). Each configured secp256k1 or leanSPHINCS identity with a valid claim counts once. The validator checks the fee bound, every recipient and the sum of all positive native transfers. It permits up to eight keys per role and sixteen empty-calldata transfers. A contract recipient can still execute its receive or fallback code.
- [x] 7.2 · [Review the exact request](../modules/frames/src/policy.ts) (`a6ddd4e4`) and [verify every proof](../packages/viem-frames/src/proof-send.ts) (`62fc29ee`). The host supplies deployment pins, trusted interpreter context and a trusted leanSPHINCS verifier. The review identifies each account, scope, validator, threshold, chosen keys, verifier addresses, recipients, maximum spend and fee. Finalization checks the proofs against the original review. Only execution establishes approval.
- [x] 7.3 · [Settle sponsored transfers](../modules/frames/test/examples/sponsored.ts) (`f27cdf98`). A 2-of-3 sender used secp256k1 and leanSPHINCS for execution (scope 2). A separate account with a disjoint secp256k1 key approved payment (scope 1). The payer pins the sender. The self-funded control uses scope 3.
- [x] 7.4 · Check the identical signed bytes against the pinned [Nethermind pool filter](https://github.com/NethermindEth/nethermind/blob/cd4c64c9fbc3f5056c0a5c9b5626baf581f3d2f9/src/Nethermind/Nethermind.TxPool/Filters/FrameTxVerifyGasFilter.cs) (`f27cdf98`). The filter refused a declared validation budget of 1,027,500 gas against a default limit of 300,000 with `FrameTxVerifyGasTooHigh`. A lower-budget self-paid control passed this filter. No public admission or submission was attempted.

### Phase 7 verification

The signed example, independent controls and local receipts include public identities and measured outcomes. In the independent `hostReview` run, the same signed transaction `0xe0c8b7fa96f01abb772ecc5194a9e65e2e0c2e8bf543db5ae0e6ca6a1eea87fe` paid two recipients 7 and 12 wei. Sender nonce moved from 2 to 3. Payer nonce stayed at 2. At 2 wei per gas, both clients attributed the fee to the payer. Gas accounting differs between clients.

| Transition | Gas used | Sender change | Payer change | Recipient changes |
|---|---:|---:|---:|---:|
| Adapted EELS | 796,800 | −19 wei | −1,593,600 wei | +7 and +12 wei |
| Native Nethermind | 720,788 | −19 wei | −1,441,576 wei | +7 and +12 wei |

The signed fee ceiling was 5,000,000,000,000 wei. The host model estimated a maximum cost of 3,475,986 wei at a base fee of 1 wei. Neither value is a settlement receipt. EELS uses the three existing draft adjustments for proof elision, transaction ID and zero-message claim matching. Nethermind runs unmodified. Its transition tool checks the signed chain ID but exposes 1 for the CHAINID opcode. The host and envelope enforce 31337. The contract in isolation has no local-chain restriction.

The runnable example checks nine refusals including a missing payer claim, wrong signer, wrong sponsored sender, fee caps, denied target, overspend and stale replay. Independent checks covered twelve refusals without balance or nonce changes, a successful sponsored transfer and a successful self-paid transfer. A separate maximum-count case exercised two 8-of-8 roles, sixteen recipients and all 34 frames. The legacy comparison now expects the existing `InvalidSelection` reason specifically when the chosen validator is missing (`8c84a32b`).

| Check | Result |
|---|---|
| Workspace unit suite | 4,701 passed and 24 skipped across 72 tasks |
| Frames integration and scripts | 141 and 82 passed |
| Accounts with local Alto, including Kernel, Nexus and Safe7579 | 60 passed |
| Simulator integrations | 44 passed |
| Signed cases per pinned client | 27 legacy, 24 PQ, 22 threshold and 10 sponsored cases passed |
| EthereumJS and revm comparison | 24 cases matched per engine |
| Migration rehearsal | Four paths of 15 steps, original state preserved |
| Type generation, builds and type checks | 73 and 96 tasks passed |
| Documentation | 727 blocks checked, 493 skipped and 1,260 relative links checked |

The public Gnosis RPC timed out on a simulator storage read. The workspace passed with the authorized dRPC endpoint isolated behind a read-only local relay. No Phase 7 transaction was submitted to Gnosis. Public propagation, default account storage and vouching remain outside the verified route.

Use the [client setup](../modules/frames/test/eels/README.md) and [walkthrough](../apps/evmcrispr-website/src/content/docs/guides/frame-transactions.md) before running the following checks from the repository root.

```bash
cd modules/frames
bun --no-env-file run test:eels --threshold
bun --no-env-file run test:nethermind --threshold
bun --no-env-file run example:sponsored
```

### Phase 7 requirements

- Add `validators/ThresholdFrameValidator.sol` using distinct authorized claims. Test threshold boundaries, duplicate keys and mixed schemes. Exercise transaction-wide spend and target policies across multiple sender frames.
- Enable sponsored transactions only for a tested route. Public relay rules, the default account's key storage and the vouching mechanism are open decisions. Check them against the deployed client before depending on them. [Public propagation](https://github.com/ethereum/EIPs/pull/12991) · [Default account](https://github.com/ethereum/EIPs/pull/12975) · [Vouching](https://github.com/ethereum/EIPs/pull/12983)

**Done when** fixtures cover a successful threshold policy, a rejected policy, separate sender and payer approvals, and a relay refusal. The review identifies exactly who pays and which validators authorized execution.

## 8. Update the Frames guide

Local branch `phase8-frames-guide` extends `phase7-policy`. Commit `44397df7` updates [Frame Transactions](../apps/evmcrispr-website/src/content/docs/guides/frame-transactions.md) and three command references. This documentation pass removes the old devnet walkthroughs and deployment assumptions. Runtime support is unchanged.

- [x] Run the clean-checkout quickstart and the guide's EVML blocks. The two simulators produced 16 outcomes, including authorization followed by rollback. All four migration rehearsals ran 15 steps and preserved the original state.
- [x] Document the distinction between self-paid `frames:tx` and the separate threshold review host. Reproduce the sponsored review from the [Phase 7 results](#phase-7-verification) and check the reported payer, fees and pool refusal. The client runs are the Phase 7 recordings.
- [x] Build the experimental site and check the guide and all Frames reference pages for broken internal documentation links.

## 9. Retire the older Frames runtime

Local branch `retire-legacy-frames` extends `phase8-frames-guide`. This [breaking change](superpowers/specs/2026-12-20-retire-legacy-frames-design.md) supersedes the earlier compatibility assumptions. The [implementation checklist](superpowers/plans/2026-12-20-retire-legacy-frames.md) is complete.

- [x] `0c5cb17a` requires a host-configured ERC-8286 account for `frames:tx`. Use `@frames:reference-account(validator initData salt? route?)` to predict a new reference account. The removed `@frames:account(owner salt?)` predicted a different factory deployment. Inspect an existing account before preparing a new request.
- [x] `e405ed25` removes the older TypeScript clients, wallet signing path, network aliases and launchers. Kernel, Nexus and Safe7579 continue through ERC-4337.
- [x] `7a0c787a` removes the old gas schedule. Both simulators reject obsolete requests. The WASM build reproduces across two Cargo homes.

All 72 workspace test tasks passed with 4,503 tests passing and 23 skipped. Both proof engines matched 24 cases each. Four 15-step migration rehearsals preserved the underlying state. These checks used disposable accounts and local simulations. No account was migrated on a public network.

## 10. Align the proof profile with Hegotá Devnet 1

**Parked.** The offline design and fixtures are on `phase10-devnet1` at `61766c99`, based on `frames` at `94a12550`. Keep the existing local profile and its client evidence intact until a replacement passes replay. The [release tracker](https://github.com/ethereum/execution-specs/issues/4191) describes proposed changes. A tracker date alone does not establish a deployed network.

### Compatibility baseline

| Property | Local profile at `94a12550` | [Proposed verifier revision](https://github.com/ethereum/EIPs/pull/12932) |
|---|---|---|
| leanSPHINCS public key and signature | 36 and 5,646 bytes | 40 and 6,772 bytes |
| Message passed to leanSPHINCS | First 32 digest bytes plus four zeros | All 40 SHAKE256 digest bytes, without padding |
| secp256k1 message | First 32 digest bytes | First 32 digest bytes |
| Proof omitted for signing | Flag 0x40 and fixed-width length | RLP pair of claim bytes and proof length |
| Transaction ID | Same as 32-byte signing hash | Hash of typed RLP containing the signing hash and ordered witness commitment |
| leanSPHINCS verifier gas, before warm access | 21,200 | 23,500 proposed, verify against the released client |

- [x] 10.1 · Compare the [current profile](../packages/viem-frames/src/proof-profile.ts), [draft at 4cebdca7](https://github.com/soispoke/EIPs/blob/4cebdca7c381465dfe83f761be46786e8c63489c/EIPS/eip-8141.md) and [EELS PR 4209](https://github.com/ethereum/execution-specs/pull/4209). The checked client revision `23830a19` still uses the smaller signature. Record the differences before selecting a release.
- [x] 10.2 · Pin the upstream [hash vectors](https://github.com/soispoke/EIPs/blob/4cebdca7c381465dfe83f761be46786e8c63489c/assets/eip-8141/transaction-hash-vectors.json) and [mixed signatures](https://github.com/soispoke/EIPs/blob/4cebdca7c381465dfe83f761be46786e8c63489c/assets/eip-8141/mixed-signatures.json). Reproduce signing preimages, both digest widths, resolved claims, proof digests, witness hashes and transaction IDs offline. Test malformed inputs and same-length proof replacement. Keep each revision explicit.

  In a checkout containing the local draft branch, run `git show phase10-devnet1:packages/viem-frames/README.md` for the offline example. The design and implementation checklist are in that branch’s `docs/superpowers` directory. Both Node and Bun reproduced all 66 expected fields across 12 fixtures from the packed package. The TypeScript consumer compiled and all 22 root exports stayed unchanged. Signature validity and network acceptance still require separate checks.

- [ ] 10.3 · Verify the [signer parameters](https://github.com/ethereum/lean-sphincs/tree/27c690a43fef4df2077002ab50bbbd0fd5c79f49) and published bindings with known answers. Update signer adapters, validator and threshold contracts, helper bytecode, deployment predictions and inspection for the selected revision. Test wrong scheme, wrong key, padding and cross-revision failures before signing.
- [ ] 10.4 · Reconcile the released fixture tag with the draft. Check gas floors, verifier addresses, proof limits, transaction and receipt identifiers, opcode semantics and RPC behavior. Record release, genesis, fork and client versions. Replay successful and rejected transactions with unmodified clients before promoting a profile.

**Done when** the released vectors and client replays agree for both dispatch routes, with explicit evidence for every supported signer. Keep public sends disabled until a separately verified deployment passes the next milestone.

## 11. Run Frames from the terminal and CLI

**Local work complete.** Local branch `phase11-frames-hosts` starts directly from `frames` at `94a12550`. See the [approved design](superpowers/specs/2026-12-21-frames-hosts-design.md) and [implementation checklist](superpowers/plans/2026-12-21-frames-hosts.md). The first four steps use disposable local state and the existing proof profile. The packaged CLI and terminal still restrict Frames submission to local tests.

- [x] 11.1 · Share trusted deployment and account checks, rehearsal, gas and fee estimates, exact approval and read-only receipt recovery. Keep external signing capabilities out of workers, EVML, logs and persisted reviews.
- [x] 11.2 · Connect the CLI. Keep approval of a Frames review separate from ERC-4337. Check cancellation, changed reviews, status and per-frame outcomes.
- [x] 11.3 · Connect the experimental browser terminal and the existing ERC-4337 bundler settings. Show the selected validator, payer, calls, atomic groups, limits and fee cap. Require approval of the unchanged rehearsal.
- [x] 11.4 · Exercise both interfaces locally with a funded disposable account, the pinned leanSPHINCS signer, successful execution and atomic rollback. Verify cancellation, identical-byte retry only after confirmed drop and read-only recovery. Label simulated outcomes.
- [x] 11.5 · Exercise the Devnet 0 format locally in the packaged CLI and experimental terminal. Distinguish acceptance, simulated inclusion and per-frame outcomes. Follow the [approved local scope](superpowers/specs/2026-12-21-devnet0-local-hosts-design.md) and [implementation checklist](superpowers/plans/2026-12-21-devnet0-local-hosts.md).
  - [x] Support [Devnet 0 format](../packages/viem-frames/README.md#hegotá-devnet-0) on `phase11-devnet0` from `e655bc0c`. Match all five upstream vectors, verify the recorded leanSPHINCS transfer and its 385,184 gas receipt, and sign [offline EVML batches](../apps/evmcrispr-website/src/content/docs/guides/frame-transactions.md#verify-a-hegotá-devnet-0-transaction) on both ERC-8286 routes. Commits `bec18fab`, `9533440c`, `730b2212`.
  - [x] Send one [route 0 ERC-8286 batch](https://dora.hegota-devnet-0.ethpandaops.io/tx/0x6c2b725b41f2b12ee3a56fa054c31527b1ae43eed1f8d134d4e058c8bc2a6cb2) with fresh disposable keys and faucet funds using the [one-shot example](../apps/evmcrispr-website/src/content/docs/guides/frame-transactions.md#check-the-live-erc-8286-batch). Commits `18845e21` and `c7deec10` on `phase11-devnet0`. Verified the signature, proof-dependent transaction ID, canonical block 50,341 and all four committed frames. The recipient gained 7 + 12 wei and the account nonce advanced from 2 to 3. Gas used was 397,344. Fees for setup and execution totaled 0.033516825234617775 test ETH. A separate read-only process recovered the receipt without signing or resubmitting.
  - [x] Run [both interfaces locally](../apps/evmcrispr-website/src/content/docs/guides/frame-transactions.md#try-the-devnet-0-format-locally) on disposable Anvil with a pinned local genesis. The Devnet 0 fixture uses route 0. Both profiles passed success, atomic rollback, cancellation, confirmed-drop retry and lost acknowledgement with read-only recovery, for 20 scenarios across both interfaces. Success credited 19 wei and rollback credited zero. Signed execution checked gas fees and nonce changes. The previous network transaction also replayed offline.
  - [x] Store only public identifiers for fixture recovery, reject unexpected account modules, and keep the signer outside the browser worker. Refuse redirects, stale approvals and invalid proofs. An ambiguous timeout never permits resubmission.

**Deferred public milestone** · The original network acceptance criterion remains open. With separate authorization, connect both interfaces to a verified network and confirm successful execution, rollback, cancellation, recovery and retry behavior with a disposable account. Keep controlled transport drops clearly distinguished from observed network drops. The only public send so far was the earlier standalone example.

## 12. Establish a Frames migration path for ERC-7579 accounts

See the [wallet replay tests](../modules/frames/test/eels/README.md#native-wallet-replay) and [migration guide](../apps/evmcrispr-website/src/content/docs/guides/smart-accounts.md#assess-a-frames-migration). All new work uses disposable local accounts. Public sends stay disabled.

- [x] **12.0 · Separate executor experiment.** [TreasuryExecutor](frames-treasury-executor.md) exercises local payments on all three wallets and guard decisions on Safe. The executor is the Frames sender. This evidence covers delegated spending only.
- [x] **12.1 · Kernel local experiment.** [Tests and limits](frames-kernel-native.md) on `phase12-frames-policies`. On pinned Kernel 0.3.1, install a dedicated selector through a signed ERC-4337 operation. Test one atomic ETH batch authorized by the current ECDSA root owner via Kernel’s delegatecall fallback without an implementation upgrade or type 11 validator. Require the original wallet as sender, approver, payer and application caller. Prove removal and continued ERC-4337 operation.
- [x] **12.1 follow-up · Kernel local client replay.** The [configured Nethermind replay](../modules/frames/test/eels/README.md#native-wallet-replay) used a one-line CLI fix for chain 31337. The ECDSA root authorized one atomic batch. Nonce consumption, rollback, fee settlement, receipts and repeat rejection passed.
- [x] **12.2 · Nexus local experiment.** [Tests and limits](frames-nexus-native.md). One signed ERC-4337 operation installs a static fallback and executor on the same module. The current K1 owner approves atomic ETH transfers from Nexus. No upgrade was needed. Removing either role disables approval. Hooks and registries are excluded.
- [x] **12.2 follow-up · Nexus local client replay.** The [configured Nethermind replay](../modules/frames/test/eels/README.md#native-wallet-replay) used a one-line CLI fix for chain 31337. Nested approval and native group rollback passed, including fees, receipt and nonce checks.
- [x] **12.3 · Safe7579 local experiment.** [Tests and limits](frames-safe7579-native.md). The existing module paths failed to commit approval in Safe context. Two owners changed and restored the singleton on Safe 1.5.0. Two current owners or the separately selected installed K1 validator authorized atomic ETH transfers. Native Safe transactions, ERC-1271 and ERC-4337 remained functional. Active guards and hooks block direct payments.
- [x] **12.3 follow-up · Safe local client replay.** The [configured Nethermind replay](../modules/frames/test/eels/README.md#native-wallet-replay) used a one-line CLI fix for chain 31337. Plain Safe and Safe7579 passed with 2-of-3 owners. Both Safe7579 signing paths passed with and without the pinned protections. Other versions and 1-of-1 client replay remain open.
- [x] **12.3a · Generic SafeFrames singleton.** [Tests and limits](frames-safe7579-native.md). Four Safe 1.5.0 proxies shared two implementations on loopback. Owner thresholds of one and two worked on both profiles. Explicit K1 remained exclusive to Safe7579. Signed recovery and authority changes were isolated per proxy. All six modeled verification prefixes stayed below 100,000 gas. See the [acceptance tests](./frames-safe7579-native.md#reproduce-the-checks).
- [x] **12.3b · Policy compatibility.** [Local results](./frames-safe7579-native.md#safepolicies-and-a-safe7579-execution-hook). The 2-of-3 Safe7579 retained both Safe{Policies} guards and the execution hook throughout signed migration and recovery. Owner and K1 batches enforced recipient permissions and rollback. A caller-sensitive hook accepted ERC-4337 and rejected modeled Frames. Keep direct payments disabled on protected wallets and restrict compatibility claims to the tested configuration.
- [x] **12.4 · Inspection, refusal tests and guides.** [Migration evidence](../apps/evmcrispr-website/src/content/docs/guides/smart-accounts.md#assess-a-frames-migration) identifies verified builds, records local rehearsal coverage separately and reports verification failures. Unqualified Frames requests stop before signing.
- [x] **12.4 follow-up · Independent fixture replay.** [Results](../modules/frames/test/eels/README.md#native-wallet-replay). The stock CLI reported EVM chain ID 1 and refused all seven paths. The configured local run passed 22 scenarios with native nonce consumption and unchanged EntryPoint state.
- [x] **12.4 follow-up · Shared EVMcrispr route.** [Local session results](../modules/frames/test/eels/README.md#shared-local-session). The CLI and terminal share one persistent local allocation. Inspection reports eligibility separately from ERC-4337. Only the five qualified installations can use `accounts:tx --via frames`. Neither route falls back to the other. [Fixture reruns](../modules/frames/test/eels/README.md#rerun-from-fixtures) need no Nethermind. Public relay remains unverified.

- [x] **12.5 · Local closeout.** [Tests and results](../modules/frames/test/eels/README.md#rerun-from-fixtures). Kernel retained the separate selector and validator permissions. An occupied Frames selector stops the rehearsal. The packaged CLI and browser covered all seven signer paths, including both protected policy denials, using recorded fixtures.
- [x] **Branch integration.** Local `frames` and `phase12-frames-policies` share `d9a12ba4`. The 12 existing commits through `ec3a9667` preserve the tree of `94a12550` and descend from `origin/frames` at `5657cd29`. Ten thematic commits replace the subsequent 77 and reproduce `813fa857` exactly. One final commit covers the remaining tests, documentation and fixture formatting. The integrated tree matches `backup/phase12-verified-source`. Earlier histories remain at `backup/frames-before-phase12-closeout` and `backup/phase12-before-closeout`. This integration was published on `frames` at `d9a12ba4`.

**The initial Phase 12.0–12.5 milestones are complete for the pinned local profiles.** A new address requires a separate inventory of assets, approvals and roles. Existing ERC-8286 reference accounts keep their own route.

### 12.6 · Reusable Frames7579

**Published** in `e4d1674d` (original local commit `b2669fd1`). See [results and scope](../modules/frames/test/eels/README.md#one-frames7579-deployment).

- [x] Replace both wallet-bound modules with one [Frames7579 deployment](../modules/frames/contracts/Frames7579.sol) pinned to Kernel 0.3.1, Nexus 1.2.0 and their respective validators. Preserve the verification selectors, ETH-only limits, current signing authority, Kernel selector preflight and Nexus hook and registry restrictions.
- [x] Install the same address on two Kernel and two Nexus proxies. Check all 16 owner combinations, isolation under rotation and removal, reinstallation, atomic payments, rollback and continued ERC-4337 operation.
- [x] Qualify one wallet per family in a single starting allocation with the configured local client. Record fresh fixtures and rerun without Nethermind. Verify CLI and browser payments, review independently and update the guides. No public sends or new ERC-8286 claims.

### 12.7 · Common ERC-8286 wallet interface

**Published** in `15078fec` (original local implementation `38020457`). [Checklist and results](superpowers/plans/2026-12-21-erc8286-wallet-interface.md) · [Phase 12.7 design](superpowers/specs/2026-12-21-erc8286-wallet-interface-design.md). Keep `Frames7579` and `SafeFrames` separate. The local universal prototype demonstrated feasibility but introduced another Safe storage slot. Keep approval at the wallet address. Treat the [draft ERC](https://eips.ethereum.org/EIPS/eip-8286) and [proposed compatibility changes](./superpowers/specs/2026-12-21-erc8286-wallet-interface-design.md) separately.

- [x] Expose `verify(bytes)`, `supportsApprovalMode(uint8)` and `executionRoute()` at each wallet. Preserve the current authorities. Support combined payment and execution only. Check both the wallet approval and its ABI return word.
- [x] Pin contract dispatch for Kernel and protected Safe7579. Pin direct dispatch for Nexus, plain Safe and unguarded Safe7579. Refuse configuration drift, occupied selectors and unsupported modes. Preserve Safe's slot-zero-only transition and signed recovery.
- [x] Verify on disposable wallets, check gas, rotation, removal, rollback and ERC-4337, and independently review. Keep existing session eligibility tied to exact qualified bytecode and signed bytes. Routine reruns use fixtures.

### 12.8 · Frame validator lifecycle for existing accounts

**Published** in `c3fe8cff`. [Wallet grants and gas measurements](frames-native-grants.md) · implementation `09276497` · guide `e6dbd701`. [Native wallet storage design](superpowers/specs/2026-12-21-native-frame-validator-design.md) · `7c8baa37` on `phase12-8-native-validator-storage` · [Local feasibility results](./frames-native-grants.md#reproduce-locally). A shared library stores validator grants in each wallet’s own ERC-7201 namespace. This supersedes the external registry proposed in `eba91777`. Safe administration requires the current owner threshold. Payment integration remains in 12.9.

- [x] Prove signed writes, reads, isolation and reset after removal or restoration on disposable wallets. Check protected Safe with its original policy and with a narrow owner-only permission.
- [x] Independently review wallet-specific administrative proofs, versioned discovery, callbacks and recovery.
- [x] Verify explicit reset and revocation after full teardown. Test that K1 alone cannot administer Safe grants, with and without guards. Check each layer of authorization separately.
- [x] Specify and implement versioned discovery, separate outer Frame modes, and authorized installation, inspection and removal of Frame validators where existing ERC-7579 methods cannot express them. Preserve the existing ERC-7579 methods and the reference account's native type-11 path.
- [x] Bind authority to the wallet, validator, context and revision. Test failed initialization, unauthorized changes, revocation, stale selections and isolation. Unknown versions or conflicting capabilities stop the operation. Document which behavior requires an ERC amendment.

The five opt-in profiles passed 47 new tests and independent review. The highest modeled eight-payment prefix was 95,138 gas on protected Safe7579 K1. Allow for the remaining 4,862 gas in Phase 12.9. Only earlier deployments have client recordings and local host qualification.

### 12.9 · Reusable validators for current owners

**Parked.** Local draft `488ee23e` on `phase12-9-frame-owner-adapters` considers four role-specific contracts, two shared contracts for single keys and Safe thresholds, or one contract with combined permissions or a revised grant model. Mandatory grants and the 100,000 gas target remain agreed. The adapter count is open. No implementation or payment permissions changed.

- [ ] Extract the Kernel root, Nexus K1, Safe owner threshold and installed Safe7579 K1 paths into adapters implementing `validateFrame(bytes)`. Derive authority from live wallet configuration. Keep scope, route, body checks and `APPROVE` under the account's control.
- [ ] Exercise each signer path before and after rotation or removal. Test duplicate signers, wrong wallets, changed policies, unsupported results and protected execution. No fallback to a different authority after denial.

### 12.10 · Same-address leanSPHINCS migration

- [ ] Add a leanSPHINCS Frame validator on the pinned local proof profile. Rehearse classical, either-key, both-key and post-quantum-only Frames authorization on each eligible wallet. Bind transitions to the existing administrative authority and test recovery and rollback.
- [ ] Test stale and revoked keys at a valid nonce. Report surviving classical ERC-4337, upgrade, recovery and administrative powers separately. Carry those findings into Phase 13 before considering any irreversible retirement.

### 12.11 · EVMcrispr integration and independent replay

- [ ] Extend inspection, explicit migration, validator selection, proof preparation and review across EVML, the packaged CLI and terminal. Show the selected account, route, validator, revision, fee and residual authority. Keep eligibility distinct from interface discovery.
- [ ] Independently qualify each supported deployment and signer path with the configured local client. Record success, refusal, rollback, nonce, fee, replay and receipt evidence. Compare both hosts, cancellation, retry and reload. Rerun offline from exact fixtures and finish independent review. Public relay and submission remain outside scope.

## 13. Rehearse post-quantum migration and recovery

**In design.** Start on `phase13-migration-recovery` from the published Phase 12.8 implementation at `c3fe8cff`. Start with existing inspection and disposable reference account fixtures. The future Phase 12.9–12.11 wallet payment paths need separate evidence once available. Keep any modeled draft rules separate from observed chain behavior.

- [ ] Test delegation and protocol authority under the applicable [EIP-7851](https://eips.ethereum.org/EIPS/eip-7851) and [EIP-8151](https://eips.ethereum.org/EIPS/eip-8151) revisions. Report account and protocol authority separately.
- [ ] Inventory classical authorization through owners, validators, executors, modules, upgrades, recovery, fallback signatures, ERC-1271 and application permits. Exercise failed initialization and old-key rejection at a valid nonce.
- [ ] Test lost-key recovery with an independent authorized recovery path, including failure and rollback. Require a separate review before any irreversible action.

**Done when** the migration report identifies every residual or unknown authority and the post-migration tests demonstrate the intended permissions and recovery behavior.

## 14. Expand sponsorship and account policies

- [ ] Reproduce the pool refusal from phase 7 on the chosen client. Measure the validation budget and check relay, default-account and vouching rules. Record execution, admission, propagation and inclusion separately.
- [ ] Extend sponsored EVML review to supported routes, including contract dispatch. Bind payer, sender, proof choices, targets, limits and fee ceilings to one review.
- [ ] Add ERC-20 limits, contract-call permissions and scoped session keys incrementally. Test duplicate claims, aggregate spending across calls, expiry, revocation and denial without side effects.

**Done when** a sponsored transaction is admitted and confirmed on a supported test network and adversarial policy cases fail with the expected reason.

## 15. Close simulator and client differences

- [ ] Compare EthereumJS and revm against unmodified EELS and a second execution client. Account for cross-frame state gas refills, fee settlement, tips, logs, receipts and rollback.
- [ ] Implement or explicitly reject body `APPROVE`, nested verifier calls and `SELFDESTRUCT` according to the selected revision. Remove fixture adjustments only after upstream behavior matches.
- [ ] Make replay reproducible with pinned inputs and report any remaining deviations, including unsupported behavior and untested relay eligibility.

**Done when** supported fixtures match both clients for balances, nonce, fees and available frame outcomes, with no silent fallback to ordinary EVM rules.

## 16. Simplify the developer workflow

- [ ] Share trusted account configuration across modules, select validators automatically only when unambiguous and revisit a generic address predictor once other factories are supported. Keep `@frames:reference-account` specific to reference accounts.
- [ ] Present structured reviews, simulation results, receipts and migration reports in the terminal. Keep machine-readable output in the CLI.
- [ ] Provide one-command local setup with disposable accounts, pinned dependencies, teardown and tested examples. Refresh both guides and verify them from a clean checkout.

**Done when** a new developer can inspect, simulate, review, execute and rehearse recovery from the documented setup without constructing a custom host.

### Delivery order

Keep public Frames submission disabled. Use the reviewed local sessions for native payments. Policy compatibility can continue independently. Run Phase 15 client comparisons alongside each experiment. Resume Phase 10 once a compatible target is available. Use the migration evidence for Phase 13, then broaden sponsorship in Phase 14 and finish the walkthrough in Phase 16. Mainnet support remains a separate release decision.

## EVML walkthrough and local Frames migration

The experimental branch supports [`accounts:tx` via ERC-4337](../modules/accounts/src/commands/tx.md). Configure the host's network, wallet and bundler first. Set the account, token and vault addresses before running the example. For a Safe using an installed validator, inspect it with `print @accounts:inspect($account $validator)` and pass `--validator $validator` alongside `--via 4337`. Omitting the validator selects Safe owners.

Only qualified [local Frames sessions](../apps/evmcrispr-website/src/content/docs/guides/smart-accounts.md#pay-from-a-local-frames-session) support `accounts:tx --via frames` for ETH payments. The token and vault example below uses ERC-4337. For supported ERC-8286 reference accounts, use `frames:tx` with a configured host. Each route requires its own nonce, fee estimate, review and signature.

```evml
load accounts
print @accounts:inspect($account)
accounts:tx $account --via 4337 (
  batch (
    exec $usdc "approve(address,uint256)" $vault 100e6
    exec $vault "deposit(uint256,address)" 100e6 $account
  )
)
```

The following blocks illustrate separate steps on a disposable deployment. Wait for deployment and funding before inspection. The host must pin both validator addresses, helpers and signer configurations. Review the standalone installation before signing and wait for confirmation before preparing the second transaction. The gas budgets below apply to the local installation fixture. Supply application-specific gas estimates, fees, balances and token addresses for the other calls. Use the Phase 6 example above to rehearse without sending.

```evml
load frames
frames:new-account $account --validator $secpValidator --init-data $secpConfig
print @frames:inspect($account)

frames:tx --account $account --validator $secpValidator --gas 78000 --state-gas 650000 --max-fee $installFeeWei --max-priority-fee-per-gas $tipWeiPerGas (
  frames:install-validator $pqValidator $pqConfig --gas 200000
)

frames:tx --account $account --validator $pqValidator --gas $callGas --state-gas $callStateGas --max-fee $callFeeWei --max-priority-fee-per-gas $tipWeiPerGas (
  batch (
    exec $usdc "approve(address,uint256)" $vault 100e6
    exec $vault "deposit(uint256,address)" 100e6 $account
  )
)

print @frames:inspect($account)
```

## Decision dates

| Checkpoint | Decision |
|---|---|
| December 2026 baseline | Phase 11 uses local fixtures. Phase 10 is parked. Use the dedicated [Devnet 0 format](https://github.com/ethereum/execution-specs/releases/tag/tests-hegota-devnet%40v0.1.0) for chain 705632405. The one-shot example submitted a live batch. CLI and browser passed local Devnet 0 execution. Public interface tests are deferred. Public sponsorship remains unverified. |
| 21–23 December, target window | Check the [Devnet 1 release tracker](https://github.com/ethereum/execution-specs/issues/4191), client builds and genesis. Reconcile all differences with the draft before enabling public sends. A delay leaves offline work available. |
| 29 December, proposed freeze | Recheck [core dev decisions](https://pq.ethereum.org/briefs/acde251/), refresh fixtures and document remaining differences. Keep mainnet support a separate release decision. |
