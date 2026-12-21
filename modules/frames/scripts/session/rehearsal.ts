import type { SimOpcode } from "@evmcrispr/sdk";
import { silentReport } from "@evmcrispr/sdk/host";
import {
  type ProofFrameRequest,
  proofFrameSigningInput,
  type reviewProofFrameTransaction,
} from "@evmcrispr/viem-frames";
import {
  type Address,
  concatHex,
  numberToHex,
  padHex,
  parseSignature,
  size,
} from "viem";
import { createRevmBackend } from "../../../sim/src/lib/revm-backend";
import type { ProofSigner } from "./wallet";

const chainId = 31337;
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

import assert from "node:assert/strict";
// Assume only the unsigned request's claims. Verify the resulting proofs
// independently at submission and use t8n for the actual state changes.
export async function rehearse(
  url: string,
  request: ProofFrameRequest,
): Promise<"success" | "reverted"> {
  const sim = await context(request.sender, url);
  const { proofs } = proofFrameSigningInput(request);
  const verifier = request.frames[proofs.length];
  assert(
    verifier.mode === 1 &&
      (await sim.getNonce(request.sender)) === request.nonce,
  );
  const approvals: bigint[] = [];
  const ops = draftOps(request, proofs, (account, scope) => {
    assert(BigInt(account) === BigInt(request.sender));
    approvals.push(scope);
  });
  const verified = await sim.withOpcodes(ops, () =>
    sim.call({
      caller: padHex("0xaa", { size: 20 }),
      to: request.sender,
      data: verifier.data,
      gas: verifier.limits.execution - 100n,
      value: 0n,
      isStatic: true,
      schedule: "proof",
    }),
  );
  assert(verified.success, "Unsigned verification failed");
  assert.deepEqual(approvals, [3n]);
  assert.equal(
    verified.returnData,
    padHex("0x03"),
    "Unexpected wallet approval result",
  );
  for (const frame of request.frames.slice(proofs.length + 1)) {
    assert(frame.mode === 2 && frame.target);
    const outcome = await sim.call({
      caller: request.sender,
      to: frame.target,
      data: frame.data,
      gas: frame.limits.execution,
      stateGas: frame.limits.state,
      value: frame.valueWei,
      isStatic: false,
      schedule: "proof",
    });
    if (!outcome.success) return "reverted";
  }
  return "success";
}
