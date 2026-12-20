import { expect, test } from "bun:test";
import {
  proofFrameCandidate,
  reviewProofFrameTransaction,
} from "@evmcrispr/viem-frames";
import { type Hex, padHex, zeroHash } from "viem";
import { proofOpcodes } from "../../src/simulate/proof-opcodes";

const sender = "0x1111111111111111111111111111111111111111";
const helper = "0x2222222222222222222222222222222222222222";
const target = proofFrameCandidate.provisionalVerifiers.leanSPHINCS;
const key = padHex("0x0123", { size: 36 });
const review = reviewProofFrameTransaction({
  chainId: 31337n,
  sender,
  nonce: 0n,
  nonceKeys: [],
  blobVersionedHashes: [],
  fees: { maxFeeWei: 1000000n, maxPriorityFeePerGasWei: 1n },
  frames: [
    {
      mode: 3,
      flags: 0,
      target,
      limits: { execution: 21300n, state: 0n },
      valueWei: 0n,
      key,
      message: zeroHash,
      proofLength: 5646,
    },
    {
      mode: 1,
      flags: 3,
      target: null,
      data: "0x",
      limits: { execution: 78700n, state: 0n },
      valueWei: 0n,
    },
    {
      mode: 2,
      flags: 0,
      target: null,
      data: "0x",
      limits: { execution: 10000n, state: 0n },
      valueWei: 0n,
    },
  ],
});
const zero: Hex = `0x2420${key.slice(2)}${zeroHash.slice(2)}`;
const resolved: Hex = `0x2420${key.slice(2)}${review.sigHash.slice(2)}`;

function bridge(signed = true) {
  const context = proofOpcodes(review, helper, signed);
  const op = (opcode: number) =>
    context.opcodes.find((o) => o.opcode === opcode)!;
  const claim = (memory?: Hex, verifier = 0x81a3n, length = 70n) =>
    op(0xb4).run({
      address: helper,
      isStatic: true,
      operands: [verifier, 0n, length],
      memory,
    });
  const approve = (scope = 3n, address: Hex = sender) =>
    op(0xaa).run({ address, isStatic: true, operands: [0n, 32n, scope] });
  return { context, claim, approve };
}

test("HASCLAIM requires verified bytes, exact key and digest, length and all 256 verifier bits", () => {
  const { claim } = bridge();
  expect(claim(zero)).toEqual({ push: 1n });
  expect(claim(resolved)).toEqual({ push: 1n });
  expect(claim()).toEqual({ push: 0n });
  expect(claim(zero, 0x81a3n + 2n ** 160n)).toEqual({ push: 0n });
  expect(claim(zero, 0x81a3n, 69n)).toEqual({ push: 0n });
  expect(claim(`0x2020${zero.slice(6)}`)).toEqual({ push: 0n });
  expect(claim(`0x${zero.slice(2, -2)}01`)).toEqual({ push: 0n });
  expect(bridge(false).claim(zero)).toEqual({ push: 0n });
});

test("APPROVE requires the sender, both scopes, a matching claim and the VERIFY frame", () => {
  const { context, claim, approve } = bridge();
  expect(approve()).toHaveProperty("fail");
  claim(zero);
  expect(approve(1n)).toHaveProperty("fail");
  expect(approve(7n)).toHaveProperty("fail");
  expect(approve(3n, helper)).toHaveProperty("fail");
  expect(approve()).toHaveProperty("return");
  context.enter(2);
  expect(approve()).toHaveProperty("fail");
});

test("neither synthetic steps nor a reverted or superseded approval authorize the transaction", () => {
  const { context, claim, approve } = bridge();
  const result = {
    success: true,
    returnData: padHex("0x03"),
    gasUsed: 34000n,
    logs: [],
    steps: [
      { opcode: 0xb4, index: 1, address: helper as Hex, stack: [0x81a3n, 0n] },
      { opcode: 0xaa, index: 2, address: sender as Hex, stack: [0n, 32n] },
    ],
  };
  expect(() => context.check(result)).toThrow();
  claim(zero);
  approve();
  expect(context.check(result)).toMatchObject({ approve: 3, hasClaim: true });
  expect(() => context.check({ ...result, success: false })).toThrow();
  expect(() => context.check({ ...result, returnData: zeroHash })).toThrow();
  expect(() =>
    context.check({ ...result, steps: result.steps.slice(1) }),
  ).toThrow();
  claim(zero, 0x81a1n);
  expect(() => context.check(result)).toThrow();
});
