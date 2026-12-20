import { describe, expect, test } from "bun:test";
import { type Hex, numberToHex } from "viem";
import * as frames from "../../src";
import vectors from "../fixtures/transaction-hash-vectors.json";

const vector = (name: string) =>
  vectors.find((v) => v.name === name)! as {
    rawTransaction: Hex;
    signingPreimage?: Hex;
    sigHash?: Hex;
    txHash?: Hex;
    payloadHash?: Hex;
  };
const raw = (name: string) => vector(name).rawTransaction;
const mixed = vector("mixed");
const verifier = "0x2222222222222222222222222222222222222222";
const proof = {
  mode: 3,
  flags: 0,
  target: verifier,
  limits: { execution: 8000n, state: 0n },
  valueWei: 0n,
  key: numberToHex(1, { size: 32 }),
  message: numberToHex(0, { size: 32 }),
  proofLength: 2,
} as const;
const request = {
  chainId: 1n,
  nonceKeys: [],
  nonce: 7n,
  sender: "0x1111111111111111111111111111111111111111",
  frames: [
    proof,
    {
      ...proof,
      key: numberToHex(2, { size: 32 }),
      message: numberToHex(3, { size: 32 }),
    },
    {
      mode: 1,
      flags: 3,
      target: null,
      limits: { execution: 80_000n, state: 0n },
      valueWei: 0n,
      data: "0x12345678",
    },
    {
      mode: 2,
      flags: 0,
      target: "0x3333333333333333333333333333333333333333",
      limits: { execution: 30_000n, state: 0n },
      valueWei: 0n,
      data: "0x0080ff",
    },
  ],
  fees: { maxFeeWei: 10n ** 18n, maxPriorityFeePerGasWei: 10n ** 9n },
  blobVersionedHashes: [
    "0x010657f37554c781402a22917dee2f75def7ab966d7b770905398eba3c444014",
  ],
} as const;

describe("offline proof frame review", () => {
  test("shows the committed operations, units and resolved claims before proofs exist", () => {
    const input = structuredClone(request);
    const review = frames.reviewProofFrameTransaction(input);
    Object.assign(input.fees, { maxFeeWei: 0n });
    Object.assign(input.frames[0].limits, { execution: 1n });
    expect(review.signingPreimage).toBe(mixed.signingPreimage!);
    expect(review.request.fees).toEqual(request.fees);
    expect(review.operations.map((x) => x.operation)).toEqual([
      "PROOF",
      "PROOF",
      "VERIFY",
      "SENDER",
    ]);
    expect(review.operations[0]).toMatchObject({
      target: verifier,
      executionGas: 8000n,
      stateGas: 0n,
      valueWei: 0n,
      proofBytes: 2,
      resolvedClaim: `0x2020${proof.key.slice(2)}${mixed.sigHash!.slice(2)}`,
    });
    for (const operation of review.operations) {
      if (operation.operation === "PROOF") expect(operation.proofBytes).toBe(2);
      else expect(operation.data).toMatch(/^0x/);
    }
    expect(review.operations[2].target).toBe(request.sender);
    for (const item of [
      review,
      review.request.fees,
      review.request.frames[0].limits,
      review.operations[0],
      review.proofs[1],
    ])
      expect(Object.isFrozen(item)).toBe(true);
  });
});

describe("final proof bytes", () => {
  const review = frames.reviewProofFrameTransaction(request);
  const finish = (answer: Hex | readonly Hex[]) =>
    frames.finalizeProofFrameTransaction(review, answer);
  test("proofs in frame order reproduce the complete vector", () => {
    const result = finish(["0x0001", "0x0002"]);
    expect(result.rawTransaction).toBe(raw("mixed"));
    expect(result.payloadHash).toBe(mixed.payloadHash!);
    expect(result.txHash).toBe(mixed.txHash!);
  });
  test("same-length replacement preserves identity but changes the payload hash", () => {
    const result = finish(raw("replace-explicit-proof"));
    expect(result.txHash).toBe(mixed.txHash!);
    expect(result.payloadHash).toBe(
      vector("replace-explicit-proof").payloadHash!,
    );
    expect(result.payloadHash).not.toBe(mixed.payloadHash!);
  });
  test("requires one exact byte string per proof", () => {
    for (const supplied of [
      [],
      ["0x0001"],
      ["0x0001", "0x0002", "0x"],
      ["0x00", "0x0002"],
      ["0x0001", "0x000203"],
      ["0x0001", "0xGGGG"],
      ["0x000", "0x0002"],
    ] as const)
      expect(() => finish(supplied)).toThrow(/proof (count|bytes|length)/i);
    expect(() => finish({} as Hex)).toThrow();
  });
  test("requires complete canonical RLP and rejects hash-only elisions", () => {
    for (const input of [
      raw("mixed-stripped"),
      raw("elided-flag-set"),
      mixed.signingPreimage as Hex,
      `${raw("mixed")}00` as Hex,
      "0x06",
    ] as const)
      expect(() => finish(input)).toThrow(
        /RLP|proof is invalid|elided|bytes|out-of-bounds/i,
      );
  });
  const tx = frames.decodeProofFrameTransaction(raw("mixed"));
  const [first, second, verify, call] = tx.frames;
  const changeProof = (patch: object) => ({
    frames: [{ ...first, ...patch }, second, verify, call],
  });
  const changeCall = (patch: object) => ({
    frames: [first, second, verify, { ...call, ...patch }],
  });
  for (const [field, changes] of Object.entries({
    chain: { chainId: 2n },
    nonce: { nonce: 8n },
    sender: { sender: verifier },
    budget: { fees: { ...tx.fees, maxFeeWei: 1n } },
    tip: { fees: { ...tx.fees, maxPriorityFeePerGasWei: 1n } },
    blobs: { blobVersionedHashes: [] },
    count: { frames: [first, verify, call] },
    verifier: changeProof({ target: null }),
    key: changeProof({ key: numberToHex(5, { size: 32 }) }),
    message: changeProof({ message: numberToHex(2, { size: 32 }) }),
    length: changeProof({ proof: "0x00" }),
    target: changeCall({ target: null }),
    call: changeCall({ data: "0x12" }),
    value: changeCall({ valueWei: 1n }),
    limits: changeCall({ limits: { execution: 800n, state: 5n } }),
    flags: changeCall({ flags: 1 }),
  })) {
    test(`rejects a canonical transaction with changed ${field}`, () => {
      const changed = frames.encodeProofFrameTransaction({
        ...tx,
        ...changes,
      } as frames.ProofFrameTransaction);
      expect(() =>
        frames.finalizeProofFrameTransaction(review, changed),
      ).toThrow(/the review/);
    });
  }
  test("a fabricated review cannot substitute its signing input", () => {
    const fake = { ...review, request: { ...review.request, nonce: 6n } };
    expect(() =>
      frames.finalizeProofFrameTransaction(fake, raw("mixed")),
    ).toThrow(/the review/);
  });
});
