import { defineAction, type ModuleAction } from "@evmcrispr/sdk";
import { describeFrameAction, describeProofAction } from "./describe";
import type { FrameActionData, ProofActionData } from "./frame-action";
import { proofReview } from "./proof-account";
import { sendFrameAction } from "./send";
import {
  type ProofSimulationOptions,
  simulateProofFrameTransaction,
} from "./simulate/proof";
import { simulateFrameAction } from "./simulate/simulate";

/** `frames:tx`'s action: one EIP-8141 frame transaction. */
export const frameAction = defineAction<FrameActionData>("frames", "frame", {
  describe: describeFrameAction,
  send: sendFrameAction,
  simulate: simulateFrameAction,
});

// sim:fork dispatches through the global action definition. Only an action
// just prepared by its own host may use its simulation options. Cloning the
// action drops the binding, never converting a signed run into a preview.
const staged = new WeakMap<
  ModuleAction<ProofActionData>,
  { review: ReturnType<typeof proofReview>; options: ProofSimulationOptions }
>();

export function stageProofSimulation(
  action: ModuleAction<ProofActionData>,
  options: ProofSimulationOptions,
) {
  staged.set(action, { review: proofReview(action.data), options });
}

export const proofAction = defineAction<ProofActionData>("frames", "erc8286", {
  describe: describeProofAction,
  async simulate(action, sim) {
    const pending = staged.get(action);
    staged.delete(action);
    if (
      !pending ||
      pending.review.request.chainId !== BigInt(action.chainId) ||
      pending.review.request.sender.toLowerCase() !==
        action.from.toLowerCase() ||
      pending.review.signingPreimage !==
        proofReview(action.data).signingPreimage
    )
      throw Error("Missing or stale proof simulation review");
    return simulateProofFrameTransaction(pending.review, sim, pending.options);
  },
  async send() {
    throw Error("ERC-8286 requires a configured frame host");
  },
});
export const actions = { frame: frameAction, erc8286: proofAction };
