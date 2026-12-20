import { defineAction } from "@evmcrispr/sdk";
import { describeFrameAction, describeProofAction } from "./describe";
import type { FrameActionData, ProofActionData } from "./frame-action";
import { sendFrameAction } from "./send";
import { simulateFrameAction } from "./simulate/simulate";

/** `frames:tx`'s action: one EIP-8141 frame transaction. */
export const frameAction = defineAction<FrameActionData>("frames", "frame", {
  describe: describeFrameAction,
  send: sendFrameAction,
  simulate: simulateFrameAction,
});

// A distinct action kind keeps proof transactions out of the legacy simulator.
// The global definition has no access to a host or a signing callback.
export const proofAction = defineAction<ProofActionData>("frames", "erc8286", {
  describe: describeProofAction,
  async send() {
    throw Error("ERC-8286 requires a configured frame host");
  },
});
export const actions = { frame: frameAction, erc8286: proofAction };
