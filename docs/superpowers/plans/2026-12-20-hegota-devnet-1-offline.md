# Offline Hegotá Devnet 1 implementation plan

> Use Superpowers subagent-driven development or executing-plans. Track each step in the checklist.

**Goal** — Reproduce the pinned draft's complete transaction vectors without enabling a new signing or submission path.

**Architecture** — The new viem-frames subpath checks full transaction bytes and uses a separate draft signing projection and witness calculation. The root entry and local execution profiles stay unchanged.

**Tech stack** — TypeScript, Bun, viem, @noble/hashes and the workspace package builder.

**Spec** — [Offline Devnet 1 design](../specs/2026-12-20-hegota-devnet-1-offline-design.md)

## Global Constraints

Keep root exports, dependency versions, local profiles, contracts, gas pricing, simulation and signer behavior unchanged. No network access for tests. Never infer the profile from bytes. Hashing does not establish signature validity. No partial reconstruction, wallet, signing or submission. Work in the existing phase10-devnet1 worktree. Follow AGENTS.md.

## Task 1. Publish the offline draft hash function with its compatibility fixtures

Work in `packages/viem-frames`. Create `src/devnet1.ts`, `test/unit/devnet1.test.ts` and `test/fixtures/devnet1/{transaction-hash-vectors,mixed-signatures}.json`. Modify `package.json` and `README.md`. Reuse the canonical decoder in `src/proof-frames.ts`. If needed, extract only internal typed frame-field encoding helpers, keeping `src/index.ts` unchanged.

- [x] Pin both assets byte-for-byte from [4cebdca7](https://github.com/soispoke/EIPs/tree/4cebdca7c381465dfe83f761be46786e8c63489c/assets/eip-8141). The verified local copies are under this plan's ignored `upstream/` folder. Check SHA-256 using `sha256sum test/fixtures/devnet1/*.json`. The eleven-vector file must match `2bd2aa6e3eb9b80fc72bee3c1abace789221ba64cc7f680c9d0453fdc2bf6f80` and the mixed signatures file `1b1211edb7a56706ffd215833f88830d28b9847d7f381cade7a4a096d22cc4d1`. Record provenance in the package.
- [x] Write a failing comparison for full raw transactions. First demonstrate that the existing profile produces a different ID. Run `bun test test/unit/devnet1.test.ts` and record the failing assertions. The target checks use the draft function below.

```ts
for (const v of [...vectors, mixed]) {
  const actual = hashDevnet1Transaction(v.rawTransaction as Hex)
  expect(actual).toMatchObject({
    sigHash: v.sigHash, wideSigHash: v.wideSigHash, txHash: v.txHash,
    proofDigests: v.proofDigests, witnessHash: v.witnessHash
  })
  if ("resolvedClaims" in v) expect(actual.resolvedClaims).toEqual(v.resolvedClaims)
  if ("signingPreimage" in v) expect(actual.signingPreimage).toBe(v.signingPreimage)
  if ("partial" in v && v.partial) expect(actual.signingPreimage).toBe(v.partial.signingPreimage)
}
```

- [x] Export frozen `devnet1Draft` metadata and `hashDevnet1Transaction(raw: Hex)` from the subpath. Return `profileId` and all fields above. Start with `decodeProofFrameTransaction(raw)`. Preserve the seven envelope fields, canonical integer encoding and six fields per frame. Change only proof data for the signing projection. In the following calculation `claim` includes the two length bytes followed by key and original message. Resolve only 32- and 40-byte zero markers after hashing. Use ordered proof digests, including empty proofs, and `"0x"` for an empty concatenation.

```ts
const data = [claim, integer(BigInt(size(proof)))]
const wideSigHash = bytesToHex(shake256(hexToBytes(signingPreimage), {dkLen: 40}))
const sigHash = sliceHex(wideSigHash, 0, 32)
const proofDigests = proofs.map(proof => keccak256(proof))
const witnessHash = keccak256(proofDigests.length ? concatHex(proofDigests) : "0x")
const txHash = keccak256(concatHex(["0x06", toRlp([sigHash, witnessHash])]))
```

- [x] Test malformed RLP, wrong type, truncation, invalid flags or claim lengths, all-zero keys, proof order, repeated proofs, literal and sentinel messages and stripped input. Test proof replacement, e.g. `expect(changed.sigHash).toBe(original.sigHash)` and `expect(changed.txHash).not.toBe(original.txHash)`. Verify the original profile against its original vectors. Run `bun test test/unit`.
- [x] Add `"./devnet1": {"bun":"./src/devnet1.ts","types":"./dist/devnet1.d.ts","import":"./dist/devnet1.js"}` and build both entries with `evmcrispr-build --bundle ./src/index.ts ./src/devnet1.ts`. Document an offline example and exact limitations. Run `bun run types && bun run build && bun run type-check` and verify the built exports and consumer declarations. Run Biome for changed source and test files.
- [x] Commit this deliverable, including vectors and README. Controller verifies both package entries, tests in modules/frames, documentation and the packaged consumer.
