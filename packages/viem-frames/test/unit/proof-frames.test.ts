import { describe, expect, test } from "bun:test";
import { type Hex, keccak256, numberToHex, toRlp } from "viem";
import * as frames from "../../src";
import fixtures from "../fixtures/transaction-hash-vectors.json";

const vectors = fixtures as {
  name: string;
  rawTransaction: Hex;
  signingPreimage?: Hex;
  sigHash?: Hex;
  wideSigHash?: Hex;
  txHash?: Hex;
  payloadHash?: Hex;
  proofs?: { elidedData: Hex }[];
  resolvedClaims?: Hex[];
  validTransaction?: boolean;
}[];
const sender = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const key = numberToHex(1, { size: 32 });
const message = numberToHex(0, { size: 32 });
const verify = {
  mode: 1,
  flags: 3,
  target: null,
  limits: { execution: 80_000n, state: 0n },
  valueWei: 0n,
  data: "0x12345678",
} as const;
const call = {
  mode: 2,
  flags: 0,
  target: "0x3333333333333333333333333333333333333333",
  limits: { execution: 30_000n, state: 0n },
  valueWei: 0n,
  data: "0x0080ff",
} as const;
const proof = {
  mode: 3,
  flags: 0,
  target: other,
  limits: { execution: 8_000n, state: 0n },
  valueWei: 0n,
  key,
  message,
  proof: "0x0001",
} as const;
const tx = {
  chainId: 1n,
  nonceKeys: [],
  nonce: 7n,
  sender,
  frames: [verify, call],
  fees: { maxFeeWei: 10n ** 18n, maxPriorityFeePerGasWei: 10n ** 9n },
  blobVersionedHashes: [],
} as const;
const mixed = vectors.find((v) => v.name === "mixed")!;

describe("EIP-8141 c1f411a6", () => {
  test("the seven fields survive decoding with their units and empty nonce keys", () => {
    expect(
      frames.decodeProofFrameTransaction(vectors[0].rawTransaction as Hex),
    ).toEqual(tx);
    expect(frames.encodeProofFrameTransaction(tx)).toBe(
      vectors[0].rawTransaction,
    );
  });
  test("one snapshot fixes the fees, limits and frames for both signing and wire bytes", () => {
    function changingTransaction() {
      let fee = tx.fees.maxFeeWei;
      let gas = verify.limits.execution;
      let first = true;
      return {
        ...tx,
        fees: {
          ...tx.fees,
          get maxFeeWei() {
            return fee++;
          },
        },
        frames: [
          {
            ...verify,
            limits: {
              state: 0n,
              get execution() {
                return gas++;
              },
            },
          },
          {
            ...call,
            get data(): Hex {
              const data = first ? call.data : "0x";
              first = false;
              return data;
            },
          },
        ],
      };
    }
    const result = frames.hashProofFrameTransaction(changingTransaction());
    expect(result.signingPreimage).toBe(result.rawTransaction);
    expect(result.txHash).toBe(
      frames.hashProofFrameInput(result.rawTransaction).txHash,
    );
    expect(result.rawTransaction).toBe(vectors[0].rawTransaction);
    expect(frames.encodeProofFrameTransaction(changingTransaction())).toBe(
      vectors[0].rawTransaction,
    );
    expect(
      frames.proofFrameSigningInput(changingTransaction()).signingPreimage,
    ).toBe(vectors[0].rawTransaction);
  });
  test("legacy profiles cannot consume the seven-field envelope", () => {
    for (const profile of [
      frames.eip8141TracerProfile,
      frames.ethrexHegotaDevnetProfile,
    ]) {
      expect(() =>
        frames.parseFrameTransaction(mixed.rawTransaction as Hex, profile),
      ).toThrow(/payload items, got 7/);
    }
  });
  for (const vector of vectors) {
    test(vector.name, () => {
      const raw = vector.rawTransaction as Hex;

      if (vector.validTransaction === false) {
        expect(() => frames.decodeProofFrameTransaction(raw)).toThrow(
          /elided/i,
        );
        if (!vector.signingPreimage) {
          expect(keccak256(raw)).toBe(vector.payloadHash!);
          expect(() => frames.hashProofFrameInput(raw)).toThrow(/elided/i);
          return;
        }
      } else {
        const decoded = frames.decodeProofFrameTransaction(raw);
        expect(frames.encodeProofFrameTransaction(decoded)).toBe(raw);
        const result = frames.hashProofFrameTransaction(decoded);
        expect(result.rawTransaction).toBe(raw);
        expect(result.payloadHash).toBe(vector.payloadHash!);
        expect(
          result.proofs.map((p) => ({ elidedData: p.elidedData })),
        ).toEqual(vector.proofs!);
        if (vector.resolvedClaims)
          expect(result.proofs.map((p) => p.resolvedClaim)).toEqual(
            vector.resolvedClaims,
          );
        if (vector.name.startsWith("replace-")) {
          expect(result.txHash).toBe(mixed.txHash!);
          expect(result.payloadHash).not.toBe(mixed.payloadHash!);
        }
        expect(frames.hashProofFrameInput(raw).signingPreimage).toBe(
          result.signingPreimage,
        );
      }
      for (const input of [raw, vector.signingPreimage as Hex]) {
        const result = frames.hashProofFrameInput(input);
        expect(result.signingPreimage).toBe(vector.signingPreimage!);
        expect(result.sigHash).toBe(vector.sigHash!);
        expect(result.wideSigHash).toBe(vector.wideSigHash!);
        expect(result.txHash).toBe(vector.txHash!);
        if (vector.signingPreimage !== vector.rawTransaction)
          expect(() =>
            frames.decodeProofFrameTransaction(vector.signingPreimage as Hex),
          ).toThrow(/elided/i);
      }
    });
  }
  test("a 32-byte zero message resolves to the prefix, and a null verifier to the sender", () => {
    const result = frames.hashProofFrameTransaction({
      ...tx,
      frames: [{ ...proof, target: null }],
    });
    expect(result.proofs[0].verifier).toBe(sender);
    expect(result.proofs[0].resolvedClaim).toBe(
      `0x2020${key.slice(2)}${result.sigHash.slice(2)}`,
    );
  });
  test("proof lengths alone reproduce mixed before proving", () => {
    const { proof: _, ...claim } = proof;
    const result = frames.proofFrameSigningInput({
      ...tx,
      frames: [
        { ...claim, proofLength: 2 },
        {
          ...claim,
          key: numberToHex(2, { size: 32 }),
          message: numberToHex(3, { size: 32 }),
          proofLength: 2,
        },
        verify,
        call,
      ],
      blobVersionedHashes: [
        "0x010657f37554c781402a22917dee2f75def7ab966d7b770905398eba3c444014",
      ],
    });
    expect(result.signingPreimage).toBe(mixed.signingPreimage!);
    expect(result.sigHash).toBe(mixed.sigHash!);
    expect(result.proofs.map((p) => p.proofLength)).toEqual([2, 2]);
  });
});

describe("proof frame structural checks", () => {
  function reject(changes: unknown) {
    expect(() =>
      frames.encodeProofFrameTransaction({ ...tx, ...(changes as object) }),
    ).toThrow();
  }
  test("integer bounds preserve uint256 and exclude the terminal nonce", () => {
    const max = (1n << 256n) - 1n;
    const largest = {
      ...tx,
      chainId: max,
      nonce: (1n << 64n) - 2n,
      fees: { maxFeeWei: max, maxPriorityFeePerGasWei: max },
      frames: [{ ...call, valueWei: max }],
    };
    expect(
      frames.decodeProofFrameTransaction(
        frames.encodeProofFrameTransaction(largest),
      ),
    ).toEqual(largest);
    reject({ chainId: max + 1n });
    reject({ chainId: 1 });
    reject({ nonce: (1n << 64n) - 1n });
    reject({ nonce: -1n });
    reject({ fees: { ...tx.fees, maxFeeWei: max + 1n } });
    reject({ fees: { ...tx.fees, maxPriorityFeePerGasWei: max + 1n } });
    reject({ frames: [{ ...call, valueWei: max + 1n }] });
    reject({
      frames: [
        { ...call, limits: { execution: 0n, state: 1n << 63n } },
        { ...call, limits: { execution: 0n, state: 1n << 63n } },
      ],
    });
  });
  test("legacy fields cannot be silently ignored", () => {
    for (const extra of [
      { maxFeePerGas: 1n },
      { maxFeePerBlobGas: 1n },
      { gasPrice: 1n },
      { maxPriorityFeePerGas: 1n },
      { max_fee_per_gas: 1n },
    ]) {
      reject(extra);
      reject({ fees: { ...tx.fees, ...extra } });
    }
    reject({ signatures: [] });
    reject({ nonceKeys: [0n] });
    reject({ nonceKeys: "" });
  });
  test("frame count, strict byte strings, addresses and blob versions", () => {
    reject({ frames: [] });
    reject({ frames: Array(65).fill(call) });
    expect(() =>
      frames.encodeProofFrameTransaction({
        ...tx,
        frames: Array(64).fill(call),
      }),
    ).not.toThrow();
    reject({ sender: "0x11" });
    reject({ frames: [{ ...call, target: "0x" }] });
    reject({ blobVersionedHashes: [key] });
    reject({ blobVersionedHashes: ["0x01"] });
    for (const data of ["0xa", "0xzz", "0a", "0x01\n", []]) {
      reject({ frames: [{ ...call, data }] });
      reject({ frames: [{ ...proof, proof: data }] });
    }
  });
  test("typed transactions accept six blobs and reject seven", () => {
    const hash = numberToHex(1n << 248n, { size: 32 });
    const six = { ...tx, blobVersionedHashes: Array(6).fill(hash) };
    expect(
      frames.decodeProofFrameTransaction(
        frames.encodeProofFrameTransaction(six),
      ),
    ).toEqual(six);
    const seven = { ...tx, blobVersionedHashes: Array(7).fill(hash) };
    expect(() => frames.encodeProofFrameTransaction(seven)).toThrow(/blob/i);
    expect(() => frames.proofFrameSigningInput(seven)).toThrow(/blob/i);
  });
  test("raw transactions reject seven blobs even for hashing", () => {
    const hash = numberToHex(1n << 248n, { size: 32 });
    const frame = ["0x01", "0x", "0x", ["0x", "0x"], "0x", "0x"] as const;
    const raw = (n: number): Hex =>
      `0x06${toRlp(["0x01", [], "0x", sender, [frame], ["0x", "0x"], Array(n).fill(hash)]).slice(2)}`;
    expect(
      frames.decodeProofFrameTransaction(raw(6)).blobVersionedHashes,
    ).toHaveLength(6);
    expect(() => frames.decodeProofFrameTransaction(raw(7))).toThrow(/blob/i);
    expect(() => frames.hashProofFrameInput(raw(7))).toThrow(/blob/i);
  });
  test("modes, flags, approvals, proof ordering and atomic boundaries", () => {
    for (const invalid of [
      [{ ...call, mode: 4 }],
      [{ ...call, flags: 8 }],
      [{ ...call, flags: 2 }],
      [{ ...call, flags: 2 ** 32 }],
      [{ ...verify, valueWei: 1n }],
      [{ ...call, mode: 0, valueWei: 1n }],
      [call, proof],
      [{ ...proof, flags: 1 }],
      [{ ...proof, flags: 64 }],
      [{ ...proof, valueWei: 1n }],
      [{ ...proof, limits: { execution: 0n, state: 1n } }],
      [{ ...call, flags: 4 }],
      [{ ...verify, flags: 4 }, call],
      [{ ...call, flags: 4 }, verify],
      [{ ...call, flags: 5 }, call],
      [
        { ...call, flags: 4 },
        { ...call, flags: 1 },
      ],
    ])
      reject({ frames: invalid });
    const valid = {
      ...tx,
      frames: [
        { ...verify, target: sender },
        { ...call, mode: 0, flags: 4 },
        call,
      ],
    } as const;
    expect(
      frames.decodeProofFrameTransaction(
        frames.encodeProofFrameTransaction(valid),
      ),
    ).toEqual(valid);
  });
  test("expiry verifier accepts exactly eight bytes and no state gas or approval", () => {
    const expiry = {
      ...verify,
      flags: 0,
      target: "0x81413f0cF12e9b6a49B1D0439E081c577D57FfFf",
      data: "0x0000000000000000",
    } as const;
    expect(() =>
      frames.encodeProofFrameTransaction({ ...tx, frames: [expiry] }),
    ).not.toThrow();
    reject({ frames: [expiry, expiry] });
    reject({ frames: [{ ...expiry, data: "0x00" }] });
    reject({ frames: [{ ...expiry, flags: 1 }] });
    reject({ frames: [{ ...expiry, limits: { execution: 1n, state: 1n } }] });
  });
  test("key and message lengths are independent, zero keys are invalid", () => {
    for (const length of [31, 65]) {
      reject({ frames: [{ ...proof, key: numberToHex(1, { size: length }) }] });
      reject({
        frames: [{ ...proof, message: numberToHex(1, { size: length }) }],
      });
    }
    reject({ frames: [{ ...proof, key: message }] });
    reject({ frames: [{ ...proof, key: `${key}0` }] });
    const full = {
      ...proof,
      key: numberToHex(1, { size: 64 }),
      message: numberToHex(0, { size: 64 }),
    };
    expect(() =>
      frames.encodeProofFrameTransaction({ ...tx, frames: [full] }),
    ).not.toThrow();
  });
  test("request flags and lengths cannot bypass proof validation", () => {
    const { proof: _, ...claim } = proof;
    for (const invalid of [
      { proofLength: -1 },
      { proofLength: 1.5 },
      { proofLength: 2 ** 32 },
      { proofLength: 2, flags: 64 },
      { proofLength: 2, proof: "0xab" },
    ]) {
      expect(() =>
        frames.proofFrameSigningInput({
          ...tx,
          frames: [{ ...claim, ...invalid }],
        }),
      ).toThrow();
    }
  });
  test("intrinsic cost charges nonzero proof bytes even for zeros and excludes state from the execution cap", () => {
    // 9000 base + 475 frame + 3 nonzero claim bytes + 63 zero bytes + 2 proof bytes
    const limit = 16_777_216n - 9475n - 3n * 16n - 63n * 4n - 32n;
    const atLimit = {
      ...proof,
      proof: "0x0000",
      limits: { execution: limit, state: 0n },
    } as const;
    expect(() =>
      frames.encodeProofFrameTransaction({ ...tx, frames: [atLimit] }),
    ).not.toThrow();
    reject({
      frames: [{ ...atLimit, limits: { execution: limit + 1n, state: 0n } }],
    });
    const transfer = {
      ...call,
      data: "0x",
      limits: { execution: 16_777_216n - 9475n, state: 99999999n },
    } as const;
    expect(() =>
      frames.encodeProofFrameTransaction({ ...tx, frames: [transfer] }),
    ).not.toThrow();
    reject({ frames: [{ ...transfer, valueWei: 1n }] });
  });
  test("calldata floor prices protocol proof bytes at 48 gas and includes RLP overhead", () => {
    const { proof: _, ...claim } = proof;
    const request = (target: Hex, proofLength: number) =>
      frames.proofFrameSigningInput({
        ...tx,
        frames: [{ ...claim, target, proofLength }],
      });
    // 103 bytes beyond the proof itself: list prefix (4), mode/flags (2), target (21),
    // limits (5), value (1), data prefix (4), claim (66)
    const max = Math.floor((16_777_216 - 9000) / 64) - 103;
    expect(() => request(other, max)).not.toThrow();
    expect(() => request(other, max + 1)).toThrow();
    for (const address of [0x81a1, 0x81a3]) {
      const verifier = numberToHex(address, { size: 20 });
      expect(() => request(verifier, 300000)).not.toThrow();
      expect(() => request(verifier, 350000)).toThrow();
    }
    expect(() => request(other, 2 ** 32 - 1)).toThrow();
  });
  test("typed RLP rejects noncanonical strings and integers, wrong arity, malformed claims and list data", () => {
    const raw = vectors[0].rawTransaction;
    const invalid = [
      raw.replace("0x06", "0x05"),
      `${raw}00`,
      raw.slice(0, -1),
      raw.replace("f85b01", "f85c8101"),
      raw.replace("f85b01", "f85d820001"),
      raw.replace("01c007", "01c000"),
      raw.replace("01c007", "018007"),
      raw.replace("010380", "010880"),
      mixed.rawTransaction.replace("b8442020", "b8442040"),
      mixed.rawTransaction.replace("b8442020", "b8441f20"),
      toRlp([]),
    ];
    for (const frame of [
      ["0x01", "0x", "0x", ["0x", "0x"], "0x", []],
      ["0x01", "0x", "0x", ["0x"], "0x", "0x"],
      ["0x01", "0x", "0x", ["0x", "0x"], "0x", "0x", "0x"],
      ["0x03", "0x", "0x", ["0x", "0x"], "0x", "0x"],
    ] as const)
      invalid.push(
        "0x06" +
          toRlp(["0x01", [], "0x", sender, [frame], ["0x", "0x"], []]).slice(2),
      );
    for (const item of invalid) {
      expect(() => frames.decodeProofFrameTransaction(item as Hex)).toThrow();
      expect(() => frames.hashProofFrameInput(item as Hex)).toThrow();
    }
  });
});
