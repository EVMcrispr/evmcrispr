import type {
  ModuleActionSimCtx,
  SimCallResult,
  SimOpcode,
} from "@evmcrispr/sdk";
import {
  type Devnet0Review,
  jointDevnet0,
  type ProofFrameReview,
} from "@evmcrispr/viem-frames";
import {
  type Address,
  encodeAbiParameters,
  encodeFunctionData,
  getContractAddress,
  type Hex,
  isAddressEqual,
  keccak256,
  padHex,
  size,
  sliceHex,
  toFunctionSelector,
} from "viem";
import { referenceAccountHash, runtimeHash } from "../addresses";
import {
  devnet0LeanSphincsFrameValidatorDeployedBytecode,
  devnet0LeanSphincsFrameValidatorHelperRuntime,
  devnet0LeanSphincsFrameValidatorImmutableReferences,
  frameAccount8286Abi,
  frameAccount8286HelperRuntime,
  leanSphincsFrameValidatorDeployedBytecode,
  leanSphincsFrameValidatorHelperRuntime,
  leanSphincsFrameValidatorImmutableReferences,
  secp256k1FrameValidatorDeployedBytecode,
  secp256k1FrameValidatorHelperRuntime,
  secp256k1FrameValidatorImmutableReferences,
} from "../contracts/artifacts";

/** Exact revert of a pinned account for a missing canonical validator. */
export class InvalidSelection extends Error {}

const TXPARAM = 0xb0;
const HASCLAIM = 0xb4;
export const APPROVE = 0xaa;

/** Only the direct reference contracts have the control flow needed to
 * bind a successful verify return to the validator and its opcode helper. */
export async function referenceValidation(
  review: ProofFrameReview | Devnet0Review,
  sim: ModuleActionSimCtx,
  pq: boolean,
) {
  const { sender, frames } = review.request;
  const verify = frames[1];
  if (verify.mode !== 1 || size(verify.data) !== 164)
    throw Error("Unsupported reference validator data");
  // verify(bytes) -> ABI offset, length, then the right-aligned validator.
  // Rebuild the entire call, including the empty validator data.
  const validator = sliceHex(verify.data, 80, 100);
  const expected = encodeFunctionData({
    abi: frameAccount8286Abi,
    functionName: "verify",
    args: [
      encodeAbiParameters(
        [{ type: "address" }, { type: "bytes" }],
        [validator, "0x"],
      ),
    ],
  });
  if (verify.data.toLowerCase() !== expected.toLowerCase())
    throw Error("Unsupported reference validator data");
  async function pin(address: Address, hash: Hex, helperCode: Hex) {
    const helper = getContractAddress({ from: address, nonce: 1n });
    if (
      keccak256(await sim.getCode(address)) !== hash ||
      keccak256(await sim.getCode(helper)) !== keccak256(helperCode)
    )
      throw Error("Unexpected reference or helper code on fork");
    return helper;
  }
  await pin(
    sender,
    referenceAccountHash(sender),
    frameAccount8286HelperRuntime,
  );
  if (review.profileId === jointDevnet0.id) {
    const validatorHelper = await pin(
      validator,
      runtimeHash(
        validator,
        devnet0LeanSphincsFrameValidatorDeployedBytecode,
        devnet0LeanSphincsFrameValidatorImmutableReferences,
      ),
      devnet0LeanSphincsFrameValidatorHelperRuntime,
    );
    return { validator, validatorHelper };
  }
  const validatorHelper = await pin(
    validator,
    runtimeHash(
      validator,
      pq
        ? leanSphincsFrameValidatorDeployedBytecode
        : secp256k1FrameValidatorDeployedBytecode,
      pq
        ? leanSphincsFrameValidatorImmutableReferences
        : secp256k1FrameValidatorImmutableReferences,
    ),
    pq
      ? leanSphincsFrameValidatorHelperRuntime
      : secp256k1FrameValidatorHelperRuntime,
  );
  return { validator, validatorHelper };
}

/** Devnet 0 passes the key and literal digest on the stack. The draft
 * reads memory and accepts either a zero message or its resolution. */
export function proofOpcodes(
  review: ProofFrameReview | Devnet0Review,
  validatorHelper: Address,
  signed: boolean,
) {
  const { sender, frames } = review.request;
  const proof = review.proofs[0];
  const devnet = review.profileId === jointDevnet0.id;
  const claimOperand = devnet ? BigInt(proof.key) : 0n;
  let index = 1;
  let matched = false;
  let approved = false;
  let unsupported: string | undefined;
  function unavailable(name: string) {
    unsupported = name;
    return { fail: `Unsupported ${name}` };
  }
  const opcodes: SimOpcode[] = [
    {
      opcode: TXPARAM,
      name: "TXPARAM",
      pops: 1,
      baseGas: 2,
      run({ operands: [id] }) {
        switch (id) {
          case 2n:
            return { push: BigInt(sender) };
          case 8n:
            return devnet
              ? { push: BigInt(review.sigHash) }
              : unavailable("TXPARAM");
          case 9n:
            return { push: BigInt(frames.length) };
          case 10n:
            return { push: BigInt(index) };
          default:
            return unavailable("TXPARAM");
        }
      },
    },
    // Unsupported draft instructions can also run inside a nested call.
    // Refuse the simulation even when an outer contract catches that halt.
    {
      opcode: 0xb1,
      name: "FRAMEDATALOAD",
      pops: 2,
      run: () => unavailable("FRAMEDATALOAD"),
    },
    {
      opcode: 0xb2,
      name: "FRAMEDATACOPY",
      pops: 4,
      run: () => unavailable("FRAMEDATACOPY"),
    },
    {
      opcode: 0xb3,
      name: "FRAMEPARAM",
      pops: 2,
      baseGas: 2,
      run({ operands: [i, id] }) {
        const f = frames[Number(i)];
        if (!f) return { fail: "No such frame" };
        switch (id) {
          case 0n:
            return { push: BigInt(f.target ?? sender) };
          case 2n:
            return { push: BigInt(f.mode) };
          case 6n:
            return { push: BigInt(f.flags & 3) };
          case 7n:
            return { push: BigInt((f.flags >> 2) & 1) };
          default:
            return unavailable("FRAMEPARAM");
        }
      },
    },
    {
      opcode: HASCLAIM,
      name: "HASCLAIM",
      pops: 3,
      memory: devnet
        ? undefined
        : {
            offsetOperand: 1,
            lengthOperand: 2,
            minLength: 66,
            maxLength: 130,
          },
      run({ memory, address, operands: [verifier, second, third] }) {
        const query = memory?.toLowerCase();
        const valid =
          signed &&
          verifier === BigInt(proof.verifier) &&
          (devnet
            ? second === claimOperand && third === BigInt(review.sigHash)
            : third === BigInt(size(proof.claim)) &&
              (query === proof.claim.toLowerCase() ||
                query === proof.resolvedClaim.toLowerCase()));
        if (index === 1) {
          // A cold read may replay the whole call. Only the last attempt and
          // the backend's final observed steps may contribute evidence.
          matched =
            valid &&
            isAddressEqual(address, validatorHelper) &&
            second === claimOperand;
          approved = false;
        }
        return { push: valid ? 1n : 0n };
      },
    },
    {
      opcode: APPROVE,
      name: "APPROVE",
      pops: 3,
      baseGas: 0,
      run({ address, operands: [offset, size, scope] }) {
        if (index !== 1) return unavailable("body APPROVE");
        approved =
          matched &&
          isAddressEqual(address, sender) &&
          scope === 3n &&
          offset === 0n &&
          size === 32n;
        return approved
          ? { return: { offset, size } }
          : { fail: "Invalid APPROVE" };
      },
    },
  ];
  return {
    opcodes,
    validationOpcodes: devnet
      ? [TXPARAM, HASCLAIM, APPROVE]
      : [HASCLAIM, APPROVE],
    enter(i: number) {
      index = i;
    },
    requireSupported() {
      if (unsupported)
        throw Error(`Unsupported proof frame instruction ${unsupported}`);
    },
    check(result: SimCallResult) {
      if (
        !result.success &&
        result.returnData === toFunctionSelector("InvalidSelection()")
      )
        throw new InvalidSelection(
          "Reference validation failed to confirm HASCLAIM and APPROVE (InvalidSelection)",
        );
      // Both helpers read context fields. Only the Devnet 0 validator
      // must request the signing hash (TXPARAM 8) before its claim.
      const steps = (result.steps ?? []).filter(
        (step) => !devnet || step.opcode !== TXPARAM || step.stack[0] === 8n,
      );
      const digest = devnet ? steps.shift() : undefined;
      const [claim, approval, ...extra] = steps;
      if (
        !result.success ||
        result.returnData !== padHex("0x03") ||
        !matched ||
        !approved ||
        claim?.opcode !== HASCLAIM ||
        !isAddressEqual(claim.address, validatorHelper) ||
        claim.stack[0] !== BigInt(proof.verifier) ||
        claim.stack[1] !== claimOperand ||
        (devnet &&
          (digest?.opcode !== TXPARAM ||
            !isAddressEqual(digest.address, validatorHelper) ||
            digest.index >= claim.index)) ||
        approval?.opcode !== APPROVE ||
        !isAddressEqual(approval.address, sender) ||
        approval.stack[0] !== 0n ||
        approval.stack[1] !== 32n ||
        approval.index <= claim.index ||
        extra.length
      )
        throw Error(
          "Reference validation failed to confirm HASCLAIM and APPROVE",
        );
      return {
        hasClaim: true,
        approve: 3,
        claimStep: claim.index,
        approvalStep: approval.index,
      } as const;
    },
  };
}
