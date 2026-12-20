import {
  type ModuleActionSimCtx,
  type SimCallResult,
  type SimulatedReceipt,
  words,
} from "@evmcrispr/sdk";
import {
  type ProofFrameHost,
  type ProofFrameReview,
  proofFrameBudget,
  proofFrameCandidate,
  requireSelfPaidReview,
  verifyProofFrameSignature,
} from "@evmcrispr/viem-frames";
import { type Hex, numberToHex, padHex, zeroAddress } from "viem";
import {
  APPROVE,
  proofOpcodes,
  referenceValidation,
  validationOpcodes,
} from "./proof-opcodes";

const ENTRY_POINT = padHex("0xaa", { size: 20 });
const SELFDESTRUCT = 0xff;
const BODY_OPCODES = [0xf1, 0xf2, 0xf4, 0xfa, SELFDESTRUCT, APPROVE];
const VERIFIERS = new Set(
  Object.values(proofFrameCandidate.provisionalVerifiers).map(BigInt),
);
const PRECOMPILES = [...Array.from({ length: 17 }, (_, i) => i + 1), 0x100].map(
  (n) => numberToHex(n, { size: 20 }),
);

export interface ProofSimulationOptions
  extends Pick<ProofFrameHost, "verifyLeanSphincs" | "signal"> {
  /** Supplying this property selects signed simulation, even if malformed. */
  rawTransaction?: Hex;
}

interface FrameReceipt {
  status: "success" | "reverted" | "skipped" | "impersonated";
  rolledBack: boolean;
  gasUsed: bigint;
  stateGasUsed: bigint;
  gasRefund: bigint;
  logs: SimCallResult["logs"];
}

function frame(
  status: FrameReceipt["status"],
  gasUsed: bigint,
  result?: SimCallResult,
): FrameReceipt {
  return {
    status,
    gasUsed,
    rolledBack: false,
    stateGasUsed: result?.stateGasUsed ?? 0n,
    gasRefund: result?.gasRefund ?? 0n,
    logs: result?.logs ?? [],
  };
}

/** Run a self-paid reference transaction on a fresh action context. Without
 * bytes, budget the full validation limits and impersonate the sender. */
export async function simulateProofFrameTransaction(
  review: ProofFrameReview,
  sim: ModuleActionSimCtx,
  options: ProofSimulationOptions = {},
) {
  const { scheme } = requireSelfPaidReview(review);
  const { sender, frames, chainId, nonce, blobVersionedHashes } =
    review.request;
  const { signal, rawTransaction, verifyLeanSphincs } = options;
  signal?.throwIfAborted();
  if (chainId !== BigInt(sim.chainId))
    throw Error("Proof review chain differs from fork");
  if (blobVersionedHashes.length)
    throw Error("Unsupported blobs in proof simulation");
  const budget = proofFrameBudget(review.request, sim.baseFee);
  const signed = "rawTransaction" in options;
  if (signed) {
    if (typeof rawTransaction !== "string")
      throw Error("Expected raw transaction for signed simulation");
    await verifyProofFrameSignature(review, rawTransaction, {
      verifyLeanSphincs,
      signal,
    });
  }
  if ((await sim.getNonce(sender)) !== nonce)
    throw Error("Stale proof review nonce on fork");
  const { validator, validatorHelper } = await referenceValidation(
    review,
    sim,
    scheme === "leanSPHINCS",
  );
  const context = proofOpcodes(review, validatorHelper, signed);
  const frameReceipts: FrameReceipt[] = [];
  let refundCounter = 0n;
  const call = async (i: number): Promise<SimCallResult> => {
    signal?.throwIfAborted();
    context.enter(i);
    const f = frames[i];
    if (f.mode === 3) throw Error("Unexpected proof in execution");
    const to = f.target ?? sender;
    const access = sim.isWarm(to) ? 100n : 3000n;
    const gas = f.limits.execution;
    const halt: SimCallResult = {
      success: false,
      gasUsed: gas,
      logs: [],
      returnData: "0x",
    };
    if (gas < access) return halt;
    sim.warm(to);
    // A protocol verifier is claim-only. A non-proof call to it halts
    // after the ordinary balance check.
    if (VERIFIERS.has(BigInt(to))) {
      return {
        ...halt,
        gasUsed: f.valueWei > (await sim.getBalance(sender)) ? access : gas,
      };
    }
    const result = await sim.call({
      caller: f.mode === 2 ? sender : ENTRY_POINT,
      to,
      value: f.valueWei,
      data: f.data,
      gas: gas - access,
      stateGas: f.limits.state,
      gasPrice: budget.gasPrice,
      schedule: "proof",
      priorGasRefund: refundCounter,
      transferLogs: true,
      isStatic: f.mode === 1,
      observe: i === 1 ? validationOpcodes : BODY_OPCODES,
    });
    if (i > 1)
      for (const { opcode, stack } of result.steps ?? []) {
        // Both instructions must revert the current call. A native
        // SELFDESTRUCT or a custom opcode halt would give the wrong
        // effects or gas, even when the caller ignores the failure.
        if (opcode === SELFDESTRUCT)
          throw Error("Unsupported SELFDESTRUCT in proof simulation");
        if (opcode === APPROVE)
          throw Error("Unsupported body APPROVE in proof simulation");
        // Ordinary EVMs execute a nested call to a verifier as an empty
        // account. We cannot reproduce the draft's exceptional halt there.
        if (stack.length >= 2 && VERIFIERS.has(BigInt.asUintN(160, stack[1])))
          throw Error("Unsupported nested call to a protocol verifier");
      }
    context.requireSupported();
    signal?.throwIfAborted();
    return { ...result, gasUsed: access + result.gasUsed };
  };
  return sim.withOpcodes(context.opcodes, async () => {
    signal?.throwIfAborted();
    await sim.checkpoint();
    let openGroup = false;
    try {
      sim.warm(sender);
      // Both in-process backends synthesize blocks with COINBASE = 0.
      sim.warm(zeroAddress);
      for (const a of PRECOMPILES) sim.warm(a);
      frameReceipts.push(
        frame(signed ? "success" : "impersonated", frames[0].limits.execution),
      );
      const verify = signed ? await call(1) : undefined;
      const evidence = verify
        ? context.check(verify)
        : ({ hasClaim: "unknown", approve: "unknown" } as const);
      frameReceipts.push(
        frame(
          verify ? "success" : "impersonated",
          verify?.gasUsed ?? frames[1].limits.execution,
          verify,
        ),
      );
      const balance = await sim.getBalance(sender);
      if (balance < budget.maxCost)
        throw Error("Insufficient balance to reserve proof frame fees");
      await sim.setBalance(sender, balance - budget.maxCost);
      await sim.setNonce(sender, nonce + 1n);
      for (let start = 2; start < frames.length; ) {
        let end = start;
        while (frames[end].flags & 4) end++;
        await sim.checkpoint();
        openGroup = true;
        const priorRefund = refundCounter;
        let failed = false;
        for (let j = start; j <= end; j++) {
          if (failed) {
            frameReceipts.push(frame("skipped", 0n));
            continue;
          }
          const result = await call(j);
          if (result.success) {
            refundCounter += result.gasRefund ?? 0n;
            frameReceipts.push(frame("success", result.gasUsed, result));
          } else {
            refundCounter = priorRefund;
            failed = true;
            // Keep the execution charge and original status of prior calls.
            for (let k = start; k < j; k++)
              frameReceipts[k] = {
                ...frame("success", frameReceipts[k].gasUsed),
                rolledBack: true,
              };
            frameReceipts.push(frame("reverted", result.gasUsed));
          }
        }
        if (failed) await sim.revert();
        else await sim.commit();
        openGroup = false;
        start = end + 1;
      }
      const settlement = budget.settle(
        frameReceipts.map((f) => ({
          execution: f.gasUsed,
          state: f.stateGasUsed,
        })),
        refundCounter,
      );
      await sim.setBalance(
        sender,
        (await sim.getBalance(sender)) + settlement.payerRefund,
      );
      if (settlement.priorityFeePaid > 0n)
        await sim.setBalance(
          zeroAddress,
          (await sim.getBalance(zeroAddress)) + settlement.priorityFeePaid,
        );
      signal?.throwIfAborted();
      const body = frameReceipts.slice(2);
      const execution = body.every((f) => f.status === "success")
        ? "success"
        : body.some((f) => f.status === "success" && !f.rolledBack)
          ? "partial"
          : "reverted";
      const receipt = {
        status: "success",
        transactionHash: sim.transactionHash,
        txHash: review.txHash,
        execution,
        authorization: signed ? "verified" : "unknown",
        relayEligibility: "unknown",
        validation: {
          scheme,
          validator,
          proof: signed ? "verified" : "unknown",
          ...evidence,
        },
        payer: sender,
        gasEstimated: !signed,
        maxCost: budget.maxCost,
        gasPrice: budget.gasPrice,
        ...settlement,
        frameReceipts,
        logs: frameReceipts
          .flatMap((f) => f.logs)
          .map((log, logIndex) => ({ ...log, logIndex })),
      } as const satisfies SimulatedReceipt;
      if (!signed)
        sim.report.warn(
          "Unsigned preview with impersonated validation. Authorization and relay eligibility unknown. Gas and fees are estimated.",
        );
      sim.report.note(
        words`Execution ${execution} · authorization ${receipt.authorization} · relay eligibility unknown`,
      );
      sim.report.note(
        words`Payer ${sender} · gas ${receipt.gasUsed} · fee ${receipt.fee} wei`,
      );
      for (const [i, f] of frameReceipts.entries()) {
        if (f.rolledBack)
          sim.report.warn(
            words`Frame ${i + 1} rolled back with its atomic group`,
          );
        else if (f.status === "reverted" || f.status === "skipped")
          sim.report.warn(words`Frame ${i + 1} ${f.status}`);
      }
      await sim.commit();
      return receipt;
    } catch (error) {
      if (openGroup) await sim.revert();
      await sim.revert();
      throw error;
    }
  });
}
