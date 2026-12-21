import { expect, test } from "bun:test";
import { type Hex, keccak256, zeroHash } from "viem";
import * as api from "../../src";
import {
  decodeDevnet0Transaction,
  devnet0Budget,
  devnet0SigningInput,
  encodeDevnet0Transaction,
  finalizeDevnet0Transaction,
  hashDevnet0Transaction,
  devnet0Request as request,
  reviewDevnet0Transaction,
} from "../../src/devnet0";
import { decodeProofFrameTransaction } from "../../src/proof-frames";
import { jointDevnet0 } from "../../src/proof-profile";
import vectors from "../fixtures/devnet0/vectors.json";

test("pinned upstream transaction vectors are unchanged", async () => {
  const bytes = await Bun.file(
    new URL("../fixtures/devnet0/vectors.json", import.meta.url),
  ).arrayBuffer();
  expect(new Bun.CryptoHasher("sha256").update(bytes).digest("hex")).toBe(
    jointDevnet0.vectorsSha256,
  );
});
for (const v of vectors)
  test(`Devnet 0 EIP-8141 vector ${v.name}`, () => {
    const tx = decodeDevnet0Transaction(v.rawTransaction as Hex);
    const result = hashDevnet0Transaction(tx);
    expect(encodeDevnet0Transaction(tx)).toBe(v.rawTransaction as Hex);
    expect(result.serialized).toBe(v.rawTransaction as Hex);
    expect(result.sigHash).toBe(v.sigHash as Hex);
    expect(result.proofDigests).toEqual(v.proofDigests as Hex[]);
    expect(result.witnessHash).toBe(v.witnessHash as Hex);
    expect(result.txHash).toBe(v.txHash as Hex);
    expect(devnet0SigningInput(request(tx)).signingPreimage).toBe(
      result.signingPreimage,
    );
    if (v.partial)
      expect(result.signingPreimage).toBe(v.partial.signingPreimage as Hex);
  });
const mixed = () => decodeDevnet0Transaction(vectors[2].rawTransaction as Hex);
test("proof replacement changes transaction identity but preserves claim commitment", () => {
  const a = hashDevnet0Transaction(mixed());
  const b = hashDevnet0Transaction(
    decodeDevnet0Transaction(vectors[3].rawTransaction as Hex),
  );
  expect(a.sigHash).toBe(b.sigHash);
  expect(a.txHash).not.toBe(b.txHash);
  expect(a.proofs[0].resolvedClaim).toBe(
    (a.proofs[0].key + a.sigHash.slice(2)) as Hex,
  );
  expect(a.proofs[1].resolvedClaim).toBe(a.proofs[1].claim);
  expect(a.txHash).not.toBe(keccak256(a.serialized));
  expect(() => decodeProofFrameTransaction(a.serialized)).toThrow();
  expect(() => decodeDevnet0Transaction(a.signingPreimage)).toThrow();
});
test("reject malformed claims, flags, and proof length", () => {
  const tx = mixed();
  const first = tx.frames[0];
  if (first.mode !== 3) throw Error();
  for (const bad of [
    { flags: 64 },
    { message: "0x12" },
    { key: zeroHash },
    { key: `${first.key}00` },
    { proof: "0x1" },
  ]) {
    expect(() =>
      hashDevnet0Transaction({
        ...tx,
        frames: [{ ...first, ...bad } as typeof first],
      }),
    ).toThrow();
  }
  const req = request(tx);
  const proof = req.frames[0];
  if (proof.mode !== 3) throw Error();
  for (const proofLength of [-1, 0.5, 2 ** 32, 1_000_000])
    expect(() =>
      devnet0SigningInput({ ...req, frames: [{ ...proof, proofLength }] }),
    ).toThrow();
});
test("review binds the network, full signing input and exact proof lengths", () => {
  const tx = mixed();
  expect(() => reviewDevnet0Transaction(request(tx))).toThrow();
  tx.chainId = jointDevnet0.chainId;
  const req = request(tx);
  const review = reviewDevnet0Transaction(req);
  api.requireDevnet0Review(review);
  expect(() => api.requireDevnet0Review(structuredClone(review))).toThrow();
  req.nonce++;
  expect(review.request.nonce).toBe(tx.nonce);
  expect(Object.isFrozen(review.request.frames[0])).toBe(true);
  const proofs = tx.frames.flatMap((f) => (f.mode === 3 ? [f.proof] : []));
  const { serialized } = hashDevnet0Transaction(tx);
  expect(finalizeDevnet0Transaction(review, proofs).serialized).toBe(
    serialized,
  );
  expect(() => finalizeDevnet0Transaction({ ...review }, serialized)).toThrow();
  expect(() =>
    finalizeDevnet0Transaction(review, ["0xff", proofs[1]]),
  ).toThrow();
  expect(() => finalizeDevnet0Transaction(review, proofs.slice(1))).toThrow();
  expect(() =>
    finalizeDevnet0Transaction(
      review,
      hashDevnet0Transaction({ ...tx, nonce: 1n }).serialized,
    ),
  ).toThrow();
  const b = devnet0Budget(req, 1n, 1n);
  expect(b.proofBytes).toBe(4n);
  expect(b.proofFloor).toBe(256n);
});
