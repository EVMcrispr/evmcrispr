import { expect, test } from "bun:test";
import {
  concatHex,
  type Hex,
  keccak256,
  numberToHex,
  toRlp,
  zeroHash,
} from "viem";
import { devnet1Draft, hashDevnet1Transaction } from "../../src/devnet1";
import mixed from "../fixtures/devnet1/mixed-signatures.json";
import vectors from "../fixtures/devnet1/transaction-hash-vectors.json";

for (const vector of [...vectors, mixed]) {
  test(`Devnet 1 draft · ${vector.name}`, () => {
    const actual = hashDevnet1Transaction(vector.rawTransaction as Hex);
    expect(actual).toMatchObject({
      txHash: vector.txHash,
      sigHash: vector.sigHash,
      wideSigHash: vector.wideSigHash,
      proofDigests: vector.proofDigests,
      witnessHash: vector.witnessHash,
    });
    if (vector.resolvedClaims)
      expect(actual.resolvedClaims).toEqual(vector.resolvedClaims as Hex[]);
    if ("signingPreimage" in vector)
      expect(actual.signingPreimage).toBe(vector.signingPreimage as Hex);
    if ("partial" in vector && vector.partial)
      expect(actual.signingPreimage).toBe(
        vector.partial.signingPreimage as Hex,
      );
  });
}

test("the result identifies the frozen draft revision", () => {
  const { profileId } = hashDevnet1Transaction(mixed.rawTransaction as Hex);
  expect(Object.isFrozen(devnet1Draft)).toBe(true);
  expect(devnet1Draft.specCommit).toBe(
    "4cebdca7c381465dfe83f761be46786e8c63489c",
  );
  expect(profileId).toBe(devnet1Draft.id);
});

test("equal-length proof replacements preserve signing hashes but change the transaction ID", () => {
  const original = hashDevnet1Transaction(
    vectors.find((v) => v.name === "mixed")!.rawTransaction as Hex,
  );
  for (const name of ["replace-sighash-proof", "replace-explicit-proof"]) {
    const changed = hashDevnet1Transaction(
      vectors.find((v) => v.name === name)!.rawTransaction as Hex,
    );
    expect(changed.signingPreimage).toBe(original.signingPreimage);
    expect(changed.sigHash).toBe(original.sigHash);
    expect(changed.wideSigHash).toBe(original.wideSigHash);
    expect(changed.proofDigests).not.toEqual(original.proofDigests);
    expect(changed.witnessHash).not.toBe(original.witnessHash);
    expect(changed.txHash).not.toBe(original.txHash);
  }
});

const key = numberToHex(1, { size: 32 });
const claim = concatHex(["0x2020", key, zeroHash]);

function frame(data: Hex, mode: Hex = "0x03", flags: Hex = "0x") {
  return [mode, flags, "0x", ["0x", "0x"], "0x", data] as const;
}

function raw(...frames: ReturnType<typeof frame>[]) {
  const sender = "0x1111111111111111111111111111111111111111";
  return concatHex([
    "0x06",
    toRlp(["0x01", [], "0x", sender, frames, ["0x", "0x"], []]),
  ]);
}

test("the witness retains duplicate proofs and their order", () => {
  const a = frame(concatHex([claim, "0x01"]));
  const b = frame(concatHex([claim, "0x02"]));
  const first = hashDevnet1Transaction(raw(a, b, a));
  const second = hashDevnet1Transaction(raw(b, a, a));
  expect(first.proofDigests).toEqual([
    keccak256("0x01"),
    keccak256("0x02"),
    keccak256("0x01"),
  ]);
  expect(second.sigHash).toBe(first.sigHash);
  expect(second.witnessHash).not.toBe(first.witnessHash);
  expect(second.txHash).not.toBe(first.txHash);
});

test("rejects malformed or noncanonical typed RLP", () => {
  const full = vectors.find((v) => v.name === "no-proofs")!.rawTransaction;
  for (const invalid of [
    "0x06c0",
    full.replace("0x06", "0x05"),
    full.slice(0, -2),
    `${full}00`,
    full.replace("f85b01", "f85c8101"),
    full.replace("01c007", "01c000"),
    full.replace("01c007", "018007"),
  ])
    expect(() => hashDevnet1Transaction(invalid as Hex)).toThrow();
});

test("accepts a 64-byte claim message and rejects a 65-byte message", () => {
  const atLimit = concatHex(["0x2040", key, zeroHash, zeroHash]);
  const overLimit = concatHex(["0x2041", key, zeroHash, zeroHash, "0x00"]);
  expect(hashDevnet1Transaction(raw(frame(atLimit))).resolvedClaims).toEqual([
    atLimit,
  ]);
  expect(() => hashDevnet1Transaction(raw(frame(overLimit)))).toThrow(
    "claim lengths",
  );
});

test("rejects bad proof flags, misplaced proofs and malformed claims", () => {
  for (const invalid of [
    raw(frame(claim, "0x03", "0x01")),
    raw(frame("0x", "0x"), frame(claim)),
    raw(frame("0x20")),
    raw(frame(concatHex(["0x1f20", key, zeroHash]))),
    raw(frame(concatHex(["0x2020", key]))),
    raw(frame(concatHex(["0x2020", zeroHash, zeroHash]))),
  ])
    expect(() => hashDevnet1Transaction(invalid)).toThrow();
});

test("rejects both a draft signing projection and a legacy elision", () => {
  expect(() => hashDevnet1Transaction(mixed.signingPreimage as Hex)).toThrow();
  const elided = frame(concatHex([claim, "0x00000001"]), "0x03", "0x40");
  expect(() => hashDevnet1Transaction(raw(elided))).toThrow();
});
