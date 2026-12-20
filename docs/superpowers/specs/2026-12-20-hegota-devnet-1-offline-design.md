# Phase 10 · Offline Hegotá Devnet 1 draft

## Decision

Expose an explicit offline entry point at `@evmcrispr/viem-frames/devnet1`. Its only operations describe a pinned draft and derive hashes and claims from a complete, canonical type-0x06 transaction. Calling the entry point selects the revision. The bytes alone cannot identify it.

The existing package root, local signer, review and submission APIs keep their current behavior. No code in this step chooses a network, asks for a signature, submits a transaction or alters deployment pins. A successful hash calculation establishes neither signature validity nor network acceptance.

## Evidence and scope

The [Devnet 1 tracker](https://github.com/ethereum/execution-specs/issues/4191) is a moving reference. Pin [EIP-8141 at 4cebdca7](https://github.com/soispoke/EIPs/blob/4cebdca7c381465dfe83f761be46786e8c63489c/EIPS/eip-8141.md) from [proposal 12932](https://github.com/ethereum/EIPs/pull/12932). Record the full revision, source URLs and content digests for the [11 hash vectors](https://github.com/soispoke/EIPs/blob/4cebdca7c381465dfe83f761be46786e8c63489c/assets/eip-8141/transaction-hash-vectors.json) and [mixed-signature transaction](https://github.com/soispoke/EIPs/blob/4cebdca7c381465dfe83f761be46786e8c63489c/assets/eip-8141/mixed-signatures.json). Vendor the original bytes so tests run without network access.

The proposed leanSPHINCS parameters use a 40-byte key, a 40-byte message and a 6,772-byte signature. The existing [local EELS revision](https://github.com/ethereum/execution-specs/tree/23830a1999da3dcdb1b4b64254d53e42c0aa3df4) still uses the smaller signature. Leave the local profile intact until client replay validates a replacement. Preserve the metadata distinction between an upstream draft and a released network profile.

## Package and data flow

- Build the separate entry point and declarations alongside the main entry. Export immutable draft metadata and a pure `hashDevnet1Transaction(raw)` function. Accept full hex bytes only. Return the draft ID, signing preimage, 32-byte `sigHash`, 40-byte `wideSigHash`, ordered `resolvedClaims`, ordered `proofDigests`, `witnessHash` and `txHash`. Do not export review, wallet, signing or RPC methods from this entry.
- Reuse the existing checked full-transaction parser where compatible. Keep signing projections separate. Do not reuse the older flag or fixed-width length convention. Reject noncanonical or malformed RLP, invalid field shapes or claim lengths, truncated claims, zero keys, invalid proof order and flags, and already stripped inputs. Keep structural checks distinct from verifier-specific signature lengths. Upstream hash fixtures intentionally include arbitrary proof payloads.
- For each leading proof, retain the original length-prefixed claim. In a separate signing copy, encode its data as an RLP list containing the original claim and the proof byte length as a canonical unsigned integer. Preserve every other field. Hash the typed signing bytes with SHAKE256 for 40 bytes. Use the first 32 bytes for the narrow digest. Substitute only all-zero messages of exactly 32 or 40 bytes in the returned claims, after hashing. Preserve literal messages.
- Hash each proof's bytes with Keccak-256. Hash their ordered concatenation to produce the witness hash. Keccak-256 of the type byte followed by RLP of the narrow digest and the witness hash produces the transaction ID. Preserve empty and repeated proofs. A transaction without proofs commits to an empty concatenation.

## Acceptance

1. Reproduce every supplied field applicable to full transactions in all twelve fixtures, including both preimages where supplied, with no network calls. Ignore the optional partial input as an input format. The full transaction is authoritative.
2. Prove that replacing a proof with equal-length bytes keeps the signing digest and changes the witness and transaction ID. Cover empty proofs, ordering, literal messages, message substitution, malformed data and forbidden stripped inputs.
3. Build and import the subpath as a consumer. Check declaration resolution, absence of signing and transport APIs, and unchanged root exports. Rerun the existing viem-frames and Frames tests, including deployment denials and the original vectors.
4. Document how to run the offline example, its exact source revision and the limits of the result. A future release must reconcile its own encoding, gas schedule, verifier parameters and RPC identifiers before promotion.

## Deferred work

The remaining phase 10 steps cover signer and contract updates, deployment predictions, gas behavior, client replay and release qualification. Partial proof reconstruction, automatic profile selection, public deployment and terminal submission are outside this first implementation.
