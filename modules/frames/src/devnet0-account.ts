import type { Action } from "@evmcrispr/sdk";
import {
  jointDevnet0,
  leanSphincs,
  type ProofFrameRequest,
  reviewDevnet0Transaction,
} from "@evmcrispr/viem-frames";
import { isAddress, keccak256, padHex, zeroAddress, zeroHash } from "viem";
import { devnet0FrameAccount } from "./devnet0-validator";
import type { FrameSpec } from "./frame-action";
import { layoutFrames } from "./layout";
import { accountCalls } from "./proof-account";
import { verifierFor } from "./reference-checks";

/** Build a self-paid batch for the predicted reference deployment. This
 * performs no RPC reads and cannot establish that the account is installed. */
export function devnet0AccountReview(
  options: Parameters<typeof devnet0FrameAccount>[0],
  batch: {
    nonce: bigint;
    fees: ProofFrameRequest["fees"];
    verifyGas: bigint;
  } & (
    | { body: readonly FrameSpec[] }
    | { actions: Action[]; gas: bigint; stateGas?: bigint }
  ),
) {
  const { account, validator, profile } = devnet0FrameAccount(options);
  if (Object.hasOwn(batch, "actions") === Object.hasOwn(batch, "body"))
    throw Error("Expected either Devnet 0 actions or a frame body");
  // Preserve the interpreter's DEFAULT markers until layout has read them.
  const calls =
    "actions" in batch
      ? layoutFrames({
          actions: batch.actions,
          sender: account,
          chainId: profile.chainId,
          lines: undefined,
          gas: batch.gas,
          stateGas: batch.stateGas,
        })
      : batch.body;
  const { body, fees, verifyGas, nonce } = structuredClone({
    body: calls,
    fees: batch.fees,
    verifyGas: batch.verifyGas,
    nonce: batch.nonce,
  });
  const { signer, scheme } = profile.validators[0];
  const pq = scheme === "leanSPHINCS";
  const execution = pq ? leanSphincs.executionGas : 3100n;
  if (verifyGas <= 0n || verifyGas + execution > 100000n)
    throw Error("Invalid Devnet 0 public validation budget");
  if (!Array.isArray(body) || !body.length)
    throw Error("Expected Devnet 0 calls");
  // ERC-7579 wrapping can otherwise supply defaults or pad odd-length calldata.
  for (const f of body) {
    if (
      typeof f.gas !== "bigint" ||
      typeof f.stateGas !== "bigint" ||
      typeof f.value !== "bigint" ||
      f.value < 0n ||
      f.value >= 1n << 256n ||
      typeof f.data !== "string" ||
      !/^0x(?:[a-fA-F0-9]{2})*$/.test(f.data) ||
      (f.atomic !== undefined && typeof f.atomic !== "boolean") ||
      (f.target !== null && !isAddress(f.target))
    )
      throw Error("Invalid Devnet 0 call or missing gas limits");
    if (profile.route === 1 && f.mode === "sender" && f.target === zeroAddress)
      throw Error("Use the account address explicitly for self-calls");
  }
  return reviewDevnet0Transaction({
    chainId: jointDevnet0.chainId,
    sender: account,
    nonce,
    nonceKeys: [],
    blobVersionedHashes: [],
    fees,
    frames: [
      {
        mode: 3,
        flags: 0,
        target: verifierFor(scheme),
        valueWei: 0n,
        limits: { execution, state: 0n },
        key: pq ? keccak256(signer) : padHex(signer),
        message: zeroHash,
        proofLength: pq
          ? leanSphincs.publicKeyBytes + leanSphincs.signatureBytes
          : 65,
      },
      ...accountCalls(
        {
          account,
          validator,
          validatorData: "0x",
          encoding: profile.encoding,
          route: profile.route,
        },
        verifyGas,
        body,
      ),
    ],
  });
}
