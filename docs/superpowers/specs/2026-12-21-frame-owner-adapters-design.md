# Phase 12.9 · Frame payments through current wallet owners

> **Parked draft.** Every payment requires an active grant. The 100,000 gas target stays fixed. The deployment count remains open. The proposal below uses four contracts. Two shared contracts could cover single-key checks and Safe thresholds while keeping their grants independent. One contract would require combined permissions or a change to the one-grant-per-validator storage model. No implementation has started.

## Proposal

Require an active [wallet grant](../../frames-native-grants.md) for every Frames payment on the new local deployments. Revoking the final grant stops Frames payments. Existing wallet administration, recovery and ERC-4337 remain available. No direct owner shortcut, implicit selection or retry through another authority.

Use four stateless contracts with the `validateFrame(bytes)` entry point. Separate deployments keep each authority rule small and reusable across wallets. One contract serving all four would save deployments but would need to distinguish unrelated kinds of authority at runtime. Each wallet build pins the permitted adapter addresses and runtimes for its profile. A grant to another contract gives no payment rights.

| Adapter | Required live authority | Eligible wallets |
| --- | --- | --- |
| Kernel root | Pinned ECDSA root validator and its current owner, with the original no-hook restrictions | Kernel 0.3.1 |
| Nexus K1 | Initialized default K1 validator and its current owner, with the original no-hook and no-registry restrictions | Nexus 1.2.0 |
| Safe owners | Exactly the live threshold of distinct current owners, one or two EOA signatures | Plain Safe 1.5.0 and both Safe7579 profiles |
| Safe7579 K1 | Installed, initialized and pinned K1 module and its current owner | Unguarded and protected Safe7579 |

The grant authorizes a role. Owner addresses are read at verification time. Rotating a key changes who may sign under that grant immediately. A Safe K1 payment grant never conveys administrative power. Require the current Safe owner threshold for grant changes.

Keep the [Safe installation checks](../../../modules/frames/contracts/GrantSafeFrames.sol). The adapted profiles require a live installed K1 module even for owner payments. Removing the underlying K1 module disables both paths. Revoking only its Frame permission leaves the owner path available under the current revision if authorized. A threshold of three disables payments and new installations. Require all three owners for revoke or reset, even after singleton restoration.

## Signed selection and approval

1. Install through the [Phase 12.8 manager](../../../modules/frames/contracts/FrameGrantManager.sol) using the existing administrator approval and V1 callbacks. These adapters accept empty context and configuration. Their immutable identity determines the role. No signer list or mutable authority lives in an adapter.
2. Use one canonical `verify(bytes)` payload encoding `(address validator, bytes32 grantId, uint256 revision, address[] signers, bytes body)`. The Kernel body is its existing ordered payment array encoded as bytes. Other profiles require an empty body and inspect the actual SENDER frames. Reject trailing bytes, noncanonical data and unsupported lengths. The transaction proof covers the entire request, including the wallet, chain, native nonce, fees, selection and payments. No second EIP-712 selection signature is needed.
3. In wallet context, require the pinned profile, complete installation, expected VERIFY caller and target, correct proof count, combined scope 3, fee bound, no blobs and the existing payment rules. Match the exact adapter, runtime, grant ID and current wallet revision against [wallet storage](../../../modules/frames/contracts/FrameGrants.sol). Check the schema, mutation lock, generation, profile, context and configuration. Missing, revoked, stale or mismatched records fail before dispatch.
4. The wallet makes a STATICCALL to that adapter with `validateFrame(abi.encode(signers))`. The adapter checks the current VERIFY context against its wallet caller, reads live authority and requires a canonical secp256k1 HASCLAIM for each distinct signer over this transaction. Signer hints alone confer no authority. The adapter returns mode 3 only on success. A revert, an unsupported mode, a malformed response or any response other than the exact ABI word for 3 denies approval. Bound copied return data. Never delegatecall an adapter.
5. The wallet alone issues one `APPROVE(3)` after all checks pass. No adapter can choose the target, fee, route, scope or payment batch. No partial approval.

## Wallet integration

Keep separate opt-in builds for the shared Kernel/Nexus module and the three fixed Safe singleton profiles. The prior [module](../../../modules/frames/contracts/Frames7579.sol) and [singleton](../../../modules/frames/contracts/SafeFrames.sol) have non-virtual verification functions. The new deployments must expose no earlier grant-free verification entry point. Preserve earlier source inputs, deployment pins, recordings and the reference account’s native type-11 lifecycle. Give each new artifact explicit opcode requirements and independent runtime pins, including the management and migration helpers. Keep the existing seven discovery and payment selectors.

- **Kernel** checks one reverting self-batch and compares its exact bytes to the signed payment array. **Nexus** checks the canonical verification payload and exact 20-byte protocol caller suffix at the static fallback. It forwards the same payload without that suffix as the sole bytes argument to a fixed callback on its own module through the installed executor. The callback checks the module caller, wallet and original VERIFY length, reads the grant and calls the adapter in wallet context. Require the exact nested result.
- **Plain Safe and unguarded Safe7579** use direct atomic SENDER payments. **Protected Safe7579** uses one Safe7579 self-batch under the module guard and execution hook. Keep both guards and the pinned hook. Control or route drift must fail. A policy denial at execution can follow valid verification and must roll back transfers.
- Keep one to eight nonzero ETH transfers to nonzero recipients other than the wallet. Preserve the existing fee ceiling, route checks and withdrawal of grants before teardown. A raw teardown can leave storage intact. Supported removal and reactivation each require a verified reset.

## Local verification and gas

Use disposable wallets on chain 31337 and the existing draft-opcode simulator. Start with a protected Safe7579 feasibility test. Its previous eight-payment K1 prefix used 95,138 gas. A full grant read alone can touch ten cold storage slots. Measure before optimizing. Prefer removing redundant work and using a compact signed payload over weakening any authorization check.

The target stays **100,000 gas** for the complete verification prefix. Use a fresh simulation context for each measurement. Count 3,100 per PROOF, 100 for entry and measured VERIFY execution. Run the signed target-limit case first. If it exhausts gas, measure a separately signed higher-limit diagnostic and label the path over budget. Report results for one, two and eight payments on each signer path. A diagnostic success cannot qualify a route. Retain all checks and report unresolved overruns.

- Verify signed bytes with [the existing proof verifier](../../../packages/viem-frames/src/proof-send.ts) before exposing any simulated claims. For each of the seven paths prove success before a change, then replay identical bytes at unchanged native nonce after rotation, another grant change, revocation, reset and reinstallation. If over budget, establish that successful control first using a separately signed diagnostic and replay those exact diagnostic bytes. Rule out nested gas exhaustion as the cause of denial. Check the adapter claim trace and exactly one wallet approval on success.
- Reject invalidated authority and stale revisions, then test fresh signatures. An unrelated key rotation preserves a still-valid selection when the profile and grant revision remain valid. Exercise Safe thresholds one and two.
- Cover all five profiles and seven signer paths, including shared adapters on distinct wallets, wrong wallet or profile, stale and missing grants, changed code, invalid proofs, duplicate or insufficient signers, removed validators, changed thresholds, selectors, controls, malformed adapter returns and attempted grant-free payment. Test each adapter’s authority rotation or removal. A valid alternative grant cannot rescue a rejected selection.
- Check 7 + 12 wei success, second-payment rollback and skipped trailing work, plus protected policy and hook refusal. Confirm unchanged ERC-4337, recovery and earlier fixture replay. Use local tests and independent design and implementation review. No public submissions or new Nethermind runs.

Phase 12.10 covers post-quantum migration. Phase 12.11 covers EVML, host integration and independent execution-client qualification. This phase makes no public relay or full ERC-8286 compliance claim.
