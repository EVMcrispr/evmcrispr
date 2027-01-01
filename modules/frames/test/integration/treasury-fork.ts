import { expect } from "bun:test";
import {
  context,
  draftOps,
  proofSignatures,
} from "../../scripts/session/rehearsal";

export { context, draftOps, proofSignatures };

import {
  type ProofFrameRequest,
  proofFrameSigningInput,
  reviewProofFrameTransaction,
  verifyProofFrameSignatures,
} from "@evmcrispr/viem-frames";
import { type Hex, padHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const _chainId = 31337;
export const signers = ["0x01", "0x02", "0x03"].map((k) =>
  privateKeyToAccount(padHex(k as Hex)),
);
export type ProofSigner = Pick<(typeof signers)[number], "address" | "sign">;
export async function signed(
  request: ProofFrameRequest,
  keys: readonly ProofSigner[] = signers,
) {
  const review = reviewProofFrameTransaction(request);
  await verifyProofFrameSignatures(review, await proofSignatures(review, keys));
  return review;
}

// Revm supplies EVM execution. Model only the draft opcodes used by this contract.
export async function verify(
  sim: Awaited<ReturnType<typeof context>>,
  request: ProofFrameRequest,
) {
  return simulateVerify(sim, request, (await signed(request)).proofs);
}

// Gas measurement only. Assume the review-only draft PQ claims are present,
// without treating them as signatures or making them available to verify().
export function estimateHybridVerify(
  sim: Awaited<ReturnType<typeof context>>,
  request: ProofFrameRequest,
) {
  return simulateVerify(sim, request, proofFrameSigningInput(request).proofs);
}

async function simulateVerify(
  sim: Awaited<ReturnType<typeof context>>,
  request: ProofFrameRequest,
  proofs: Readonly<ReturnType<typeof proofFrameSigningInput>["proofs"]>,
) {
  const { sender, frames } = request;
  const index = proofs.length;
  const frame = frames[index];
  if (frame.mode !== 1) throw Error();
  const ops = draftOps(request, proofs);
  const forbidden = [
    0x31, 0x3a, 0x3b, 0x3c, 0x3f, 0x40, 0x41, 0x42, 0x43, 0x44, 0x45, 0x47,
    0x48, 0x4a, 0x4b, 0x5a, 0xf1, 0xf2, 0xf4, 0xfa,
  ];
  const result = await sim.withOpcodes(ops, () =>
    sim.call({
      caller: padHex("0xaa", { size: 20 }),
      to: sender,
      data: frame.data,
      gas: frame.limits.execution - 100n,
      value: 0n,
      isStatic: true,
      schedule: "proof",
      observe: [...forbidden, 0xaa],
    }),
  );
  expect(result.steps?.map((s) => s.opcode)).toEqual(
    result.success ? [0xaa] : [],
  );
  if (result.success) expect(result.returnData).toBe(padHex("0x03"));
  return result;
}
