import { expect } from "bun:test";
import type { SimOpcode } from "@evmcrispr/sdk";
import { silentReport } from "@evmcrispr/sdk/host";
import {
  type ProofFrameRequest,
  proofFrameSigningInput,
  reviewProofFrameTransaction,
  verifyProofFrameSignatures,
} from "@evmcrispr/viem-frames";
import {
  type Address,
  concatHex,
  type Hex,
  numberToHex,
  padHex,
  parseSignature,
  size,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createRevmBackend } from "../../../sim/src/lib/revm-backend";

const chainId = 31337;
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

export async function proofSignatures(
  review: ReturnType<typeof reviewProofFrameTransaction>,
  keys: readonly ProofSigner[],
) {
  return Promise.all(
    review.proofs.map(async (p) => {
      const signer = keys.find((s) => BigInt(s.address) === BigInt(p.key))!;
      const { yParity, r, s } = parseSignature(
        await signer.sign({ hash: review.sigHash }),
      );
      return concatHex([numberToHex(yParity!, { size: 1 }), r, s]);
    }),
  );
}

export async function context(from: Address, url: string) {
  const backend = await createRevmBackend({
    chainId,
    upstreamRpcUrl: url,
  });
  return backend.simContext!(
    {
      type: "module",
      module: "frames",
      kind: "frame",
      chainId,
      from,
      data: {},
      description: { title: "", detail: "", meta: "", steps: [], notes: [] },
    },
    { report: silentReport },
  );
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

export function draftOps(
  request: ProofFrameRequest,
  proofs: Readonly<ReturnType<typeof proofFrameSigningInput>["proofs"]>,
  observeApproval?: (address: Address, scope: bigint) => void,
) {
  const { sender, frames, fees } = request;
  const index = proofs.length;
  const ops: SimOpcode[] = [
    {
      opcode: 0xb0,
      name: "TXPARAM",
      pops: 1,
      baseGas: 2,
      run: ({ operands: [id] }) => {
        const values: Record<number, bigint> = {
          2: BigInt(sender),
          4: fees.maxFeeWei,
          7: BigInt(request.blobVersionedHashes.length),
          9: BigInt(frames.length),
          10: BigInt(index),
        };
        return { push: values[Number(id)] };
      },
    },
    {
      opcode: 0xb3,
      name: "FRAMEPARAM",
      pops: 2,
      baseGas: 2,
      run: ({ operands: [i, id] }) => {
        const f = frames[Number(i)];
        const values: Record<number, bigint> = {
          0: BigInt(f.target ?? sender),
          2: BigInt(f.mode),
          3: BigInt(f.flags),
          4: BigInt(f.mode === 3 ? 0 : size(f.data)),
          8: f.valueWei,
        };
        return { push: values[Number(id)] };
      },
    },
    {
      opcode: 0xb2,
      name: "FRAMEDATACOPY",
      pops: 4,
      run: ({ operands: [offset, src, len, i] }) => {
        const f = frames[Number(i)];
        if (f.mode !== 2 || src !== 0n || len !== BigInt(size(f.data)))
          return { fail: "Unexpected frame copy" };
        return { write: { offset, data: f.data } };
      },
    },
    {
      opcode: 0xb4,
      name: "HASCLAIM",
      pops: 3,
      memory: {
        offsetOperand: 1,
        lengthOperand: 2,
        minLength: 66,
        maxLength: 130,
      },
      run: ({ operands: [verifier], memory }) => ({
        push: proofs.some(
          (p) =>
            BigInt(p.verifier) === verifier &&
            p.claim.toLowerCase() === memory?.toLowerCase(),
        )
          ? 1n
          : 0n,
      }),
    },
    {
      opcode: 0xaa,
      name: "APPROVE",
      pops: 3,
      baseGas: 0,
      run: ({ address, operands: [offset, size, scope] }) => {
        observeApproval?.(address, scope);
        return scope === 3n && BigInt(address) === BigInt(sender)
          ? { return: { offset, size } }
          : { fail: "Unexpected approval" };
      },
    },
  ];
  return ops;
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
