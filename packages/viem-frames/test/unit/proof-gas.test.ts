import { describe, expect, test } from "bun:test";
import { numberToHex, zeroHash } from "viem";
import * as frames from "../../src";

const sender = "0x8aaa5609480bc3c46d57253a6a2c8e968be9a431";
const recipient = "0x9999999999999999999999999999999999999999";
const verify = {
  mode: 1,
  flags: 3,
  target: null,
  valueWei: 0n,
  data: "0x",
  limits: { execution: 20_000n, state: 525n },
} as const;
const request = {
  chainId: 31337n,
  nonceKeys: [],
  nonce: 3n,
  sender,
  fees: { maxFeeWei: 10_000_000_000_000n, maxPriorityFeePerGasWei: 1n },
  blobVersionedHashes: [],
  frames: [verify],
} as const;

// Phase 4 signed route 0, cases 2 and 8. Keep just the committed lengths.
// Usage is from the EELS frame receipts, totals from Nethermind.
const proof = {
  mode: 3,
  flags: 0,
  target: "0x00000000000000000000000000000000000081a3",
  limits: { execution: 21_300n, state: 0n },
  valueWei: 0n,
  key: "0x81bb540acd7d0f1cbe22541a629baac7dfab8050723f30790d0a7f2f3896bea66adaf442",
  message: zeroHash,
  proofLength: 5646,
} as const;
const account = {
  ...verify,
  limits: { execution: 78_700n, state: 0n },
  data: "0x8e760afe000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000600000000000000000000000005cf7f96627f3c9903763d128a1cc5d97556a6b9900000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000000000",
} as const;
const transfer = {
  mode: 2,
  flags: 4,
  target: recipient,
  valueWei: 7n,
  data: "0x",
  limits: { execution: 95_000n, state: 200_000n },
} as const;
const validation = [
  { execution: 21300n, state: 0n },
  { execution: 34984n, state: 0n },
];

describe("proof frame gas at c1f411a6", () => {
  test("atomic rollback retains execution and fees, but no state gas", () => {
    const rollback = {
      ...request,
      frames: [
        proof,
        account,
        transfer,
        {
          ...transfer,
          flags: 0,
          target: null,
          valueWei: 0n,
          data: "0xdeadbeef",
        },
      ],
    } as const;
    expect(frames.proofFrameSigningInput(rollback).txHash).toBe(
      "0x764168a48ebeea55e193ce17f859f49c9549c8137d67b19d856d9f01430ec513",
    );
    const budget = frames.proofFrameBudget(rollback, 1n);
    // RLP lengths 5751, 178, 35, 19. Only the proof gets 48 gas/byte.
    expect(budget).toMatchObject({
      proofBytes: 5646n,
      proofCost: 90336n,
      proofFloor: 271008n,
      dataCost: 92116n,
      valueCost: 6000n,
      intrinsic: 109016n,
      floor: 301576n,
      maxGas: 799016n,
      validationExecution: 100000n,
      validationState: 0n,
      executionLimit: 290000n,
      stateLimit: 400000n,
      maxCost: 1598032n,
      gasPrice: 2n,
    });
    expect(
      budget.settle([
        ...validation,
        { execution: 3000n, state: 0n },
        { execution: 286n, state: 0n },
      ]),
    ).toMatchObject({
      unusedGas: 630430n,
      gasUsedBeforeRefund: 168586n,
      appliedRefund: 0n,
      executionGas: 301576n,
      stateGas: 0n,
      gasUsed: 301576n,
      fee: 603152n,
      payerRefund: 994880n,
    });
  });
  test("a fresh recipient's state charge survives on top of the floor", () => {
    const success = {
      ...request,
      nonce: 2n,
      frames: [
        proof,
        account,
        transfer,
        { ...transfer, flags: 0, valueWei: 12n },
      ],
    } as const;
    expect(frames.proofFrameSigningInput(success).txHash).toBe(
      "0x4cd9a36ae1ae69b7a6a96f5684841a4ba8bab4cee94dc4a682190a89898f7e04",
    );
    const budget = frames.proofFrameBudget(success, 1n);
    expect(budget).toMatchObject({
      intrinsic: 114952n,
      floor: 302600n,
      maxGas: 804952n,
      maxCost: 1609904n,
    });
    expect(
      budget.settle([
        ...validation,
        { execution: 3000n, state: 183600n },
        { execution: 100n, state: 0n },
      ]),
    ).toMatchObject({
      executionGas: 302600n,
      stateGas: 183600n,
      gasUsed: 486200n,
      fee: 972400n,
      payerRefund: 637504n,
    });
  });
  test("prices committed proof length at 16 gas per byte and claim and calldata zeros at 4", () => {
    const secp = {
      ...proof,
      target: "0x00000000000000000000000000000000000081a1",
      key: numberToHex(1, { size: 32 }),
      proofLength: 65,
      limits: { execution: 3100n, state: 0n },
    } as const;
    const custom = { ...secp, target: recipient } as const;
    const budget = frames.proofFrameBudget(
      { ...request, frames: [secp, custom, { ...verify, data: "0x00ff" }] },
      1n,
    );
    // 2 claims of 63 zeros + 3 nonzeros. Contract proof pays full floor price.
    expect(budget).toMatchObject({
      proofBytes: 130n,
      proofCost: 2080n,
      proofFloor: 7280n,
      dataCost: 2700n,
      intrinsic: 13125n,
    });
    expect(
      frames.proofFrameBudget({ ...request, frames: [custom] }, 1n).floor,
    ).toBe(19496n);
    expect(
      frames.proofFrameBudget({ ...request, frames: [secp] }, 1n).floor,
    ).toBe(18456n);
    expect(() =>
      frames.proofFrameBudget(
        { ...request, frames: [{ ...proof, proofLength: 0xffffffff }] },
        1n,
      ),
    ).toThrow(/floor/);
  });
  test("only external transfers pay value cost, validation includes deployment through payment", () => {
    const budget = frames.proofFrameBudget(
      {
        ...request,
        frames: [
          { ...verify, mode: 0, flags: 0 },
          { ...verify, flags: 2 },
          { ...verify, flags: 1, target: recipient },
          { ...transfer, flags: 0, target: null },
          { ...transfer, flags: 0, target: sender },
          { ...transfer, flags: 0 },
        ],
      },
      1n,
    );
    expect(budget).toMatchObject({
      validationExecution: 60000n,
      validationState: 1575n,
      valueCost: 6000n,
    });
  });
  test("reserve the floor plus all state limits and apply the floor after refunds", () => {
    const budget = frames.proofFrameBudget(
      { ...request, frames: [{ ...verify, data: `0x${"00".repeat(512)}` }] },
      1n,
    );
    expect(budget).toMatchObject({
      intrinsic: 11523n,
      standardGasLimit: 32048n,
      floor: 42856n,
      maxGas: 43381n,
    });
    expect(
      budget.settle([{ execution: 20000n, state: 525n }], 1000n),
    ).toMatchObject({ appliedRefund: 1000n, gasUsed: 43381n, payerRefund: 0n });
  });
  test("the refund cap includes surviving state gas and rounds down", () => {
    const budget = frames.proofFrameBudget(request, 3n);
    expect(
      budget.settle([{ execution: 19001n, state: 525n }], 9000n),
    ).toMatchObject({
      gasUsedBeforeRefund: 29001n,
      appliedRefund: 5800n,
      executionGas: 22676n,
      stateGas: 525n,
      gasUsed: 23201n,
      fee: 92804n,
      payerRefund: 27196n,
    });
  });
  test("blob fees consume budget, unused gas can restore a tip capped at reservation", () => {
    const blob = {
      ...request,
      blobVersionedHashes: [`0x01${"00".repeat(31)}`],
      fees: { maxFeeWei: 382145n, maxPriorityFeePerGasWei: 2n },
    } as const;
    expect(() => frames.proofFrameBudget(blob, 3n)).toThrow(/blob/i);
    expect(() =>
      frames.proofFrameBudget(
        { ...blob, fees: { ...blob.fees, maxFeeWei: 352143n } },
        3n,
        2n,
      ),
    ).toThrow(/fee/i);
    const budget = frames.proofFrameBudget(blob, 3n, 2n);
    expect(budget).toMatchObject({
      blobGas: 131072n,
      blobFee: 262144n,
      maxGas: 30000n,
      requiredMaxFee: 352144n,
      maxPriorityFee: 30001n,
      maxCost: 382145n,
      gasPrice: 4n,
    });
    expect(budget.settle([{ execution: 19000n, state: 525n }])).toMatchObject({
      baseFeePaid: 349144n,
      priorityFeePaid: 33001n,
      fee: 382145n,
      payerRefund: 0n,
    });
    expect(budget.settle([{ execution: 10000n, state: 525n }])).toMatchObject({
      baseFeePaid: 322144n,
      priorityFeePaid: 40000n,
      fee: 362144n,
      payerRefund: 20001n,
    });
  });
  test("settlement checks each gas dimension in order against a snapshot and charges the entire proof limit", () => {
    const tx = structuredClone({
      ...request,
      frames: [proof, verify],
    } satisfies frames.ProofFrameRequest);
    const budget = frames.proofFrameBudget(tx, 1n);
    const usage = [proof.limits, verify.limits];
    Object.assign(tx.frames[1].limits, { execution: 30000n });
    Object.assign(tx.fees, { maxPriorityFeePerGasWei: 99n });
    expect(budget.settle(usage).priorityFeePaid).toBe(budget.maxGas);
    expect(() => budget.settle(usage.slice(1))).toThrow();
    expect(() => budget.settle([usage[1], usage[0]])).toThrow();
    expect(() =>
      budget.settle([{ execution: 21299n, state: 0n }, verify.limits]),
    ).toThrow();
    expect(() =>
      budget.settle([proof.limits, { execution: 20001n, state: 0n }]),
    ).toThrow();
    expect(() =>
      budget.settle([proof.limits, { execution: 0n, state: 526n }]),
    ).toThrow();
    expect(() =>
      budget.settle([proof.limits, { execution: -1n, state: 0n }]),
    ).toThrow();
    expect(() => budget.settle(usage, -1n)).toThrow();
    expect(() => frames.proofFrameBudget(request, -1n)).toThrow();
    expect(() => frames.proofFrameBudget(request, 1n, -1n)).toThrow();
  });
});
