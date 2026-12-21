import type {
  ModuleAction,
  ModuleActionSendCtx,
  ModuleActionSimCtx,
} from "@evmcrispr/sdk";
import {
  decodeProofFrameReceipt,
  type ProofFrameHost,
  type ProofFrameReceipt,
  type ProofFrameReview,
} from "@evmcrispr/viem-frames";
import type { Hex } from "viem";
import { actions, stageProofSimulation } from "./actions";
import type { ProofActionData } from "./frame-action";
import Frames from "./index";
import {
  approvalGate,
  bodyOutcomes,
  digest,
  estimateFor,
} from "./local-approval";
import {
  type LocalFrameConfig,
  localReads,
  snapshotLocalConfig,
} from "./local-config";
import { type LocalFrameStatus, receiptContext } from "./local-status";
import { checkProofAccount, proofReview } from "./proof-account";
import { sendProofAction } from "./send";
import { simulateProofFrameTransaction } from "./simulate/proof";

type Action = ModuleAction<ProofActionData>;
export interface LocalFrameAdapter
  extends Pick<
    ProofFrameHost,
    "provider" | "verifyLeanSphincs" | "maxRetries"
  > {
  config: LocalFrameConfig;
  /** Return a fresh disposable local fork on each invocation. */
  openFork(
    signal: AbortSignal | undefined,
    action: Action,
  ): Promise<ModuleActionSimCtx>;
  send(raw: Hex, review: ProofFrameReview, signal?: AbortSignal): Promise<Hex>;
  wait(
    hash: Hex,
    signal?: AbortSignal,
  ): Promise<ProofFrameReceipt | "pending" | "dropped">;
}

/** Worker registration has no signer, send callbacks or signed simulations. */
export function localFrameReader(config: LocalFrameConfig): typeof Frames {
  const reads = localReads(snapshotLocalConfig(config));
  return class extends Frames {
    override readonly frameAccounts = reads;
    override stageSimulation(action: Action) {
      stageProofSimulation(action, { signal: this.context.signal });
    }
  };
}

async function preview(
  adapter: LocalFrameAdapter,
  action: Action,
  review: ProofFrameReview,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const sim = await adapter.openFork(signal, structuredClone(action));
  const result = await simulateProofFrameTransaction(review, sim, { signal });
  signal?.throwIfAborted();
  return estimateFor(sim.baseFee, result);
}

export interface LocalFramePreparation {
  description: ModuleAction["description"];
  review: ProofFrameReview;
  estimate: Awaited<ReturnType<typeof preview>>;
  digest: Hex;
}
/** One registry per run. After prepare, call approve with the original action
 * and displayed digest, then pass that action to core's approveReviewed. */
export function createLocalFrameHost(
  adapter: LocalFrameAdapter,
  onStatus?: (status: LocalFrameStatus) => void,
) {
  const config = snapshotLocalConfig(adapter?.config);
  const { provider, verifyLeanSphincs, maxRetries } = adapter;
  if (
    ![provider, adapter.openFork, adapter.send, adapter.wait].every(
      (fn) => typeof fn === "function",
    ) ||
    (config.publicKey.length === 74 && typeof verifyLeanSphincs !== "function")
  )
    throw Error("Invalid local Frames adapter");
  const reads = localReads(config);
  const { prepare, approve, consume } = approvalGate(
    config,
    (action, signal) => checkProofAccount(reads, action, signal),
    proofReview,
    (action, review, signal) => preview(adapter, action, review, signal),
  );
  async function send(input: Action, ctx: ModuleActionSendCtx) {
    const pending = consume(input, ctx);
    const { signal } = pending;
    const { fingerprint, digest: approvedDigest, baseFee, outcomes } = pending;
    const action = structuredClone(input);
    const review = proofReview(action.data);
    const context = receiptContext(config, review);
    function notify(
      state: LocalFrameStatus["state"],
      frames?: LocalFrameStatus["frames"],
    ) {
      onStatus?.({ context: structuredClone(context), state, frames });
    }
    async function unchanged() {
      const estimate = await preview(adapter, action, review, signal);
      if (
        digest({
          config,
          fingerprint,
          review,
          estimate,
        }) !== approvedDigest
      )
        throw Error();
    }
    try {
      return await sendProofAction(input, ctx, {
        ...reads,
        signal,
        provider: (r) => provider(r, signal),
        verifyLeanSphincs,
        maxRetries,
        rehearse: async () => {
          await unchanged();
          return true;
        },
        revalidate: async (_, stage) => {
          if (stage === "send") await unchanged();
        },
        async preflight(rawTransaction, r) {
          const sim = await adapter.openFork(signal, structuredClone(action));
          if (sim.baseFee !== baseFee) return false;
          const signed = await simulateProofFrameTransaction(r, sim, {
            rawTransaction,
            verifyLeanSphincs,
            signal,
          });
          return bodyOutcomes(signed.frameReceipts) === outcomes;
        },
        async send(raw, r) {
          // Save public lookup context even if the acknowledgement never arrives.
          signal?.throwIfAborted();
          notify("submitting");
          signal?.throwIfAborted();
          const hash = await adapter.send(raw, r, signal);
          // Preserve acceptance even if cancellation raced the transport response.
          if (
            typeof hash === "string" &&
            hash.toLowerCase() === context.txHash.toLowerCase()
          )
            notify("accepted");
          return hash;
        },
        async wait(hash) {
          const receipt = await adapter
            .wait(hash, signal)
            .catch(() => "pending" as const);
          if (receipt === "pending") {
            notify("pending");
            throw Error();
          }
          if (receipt === "dropped") notify("dropped");
          else
            notify("included", decodeProofFrameReceipt(review, receipt).frames);
          return receipt;
        },
      });
    } catch {
      throw Error("Local Frames execution failed");
    }
  }

  const Reader = localFrameReader(config);
  const module: typeof Frames = class extends Reader {
    static override readonly actions: typeof actions = {
      erc8286: { ...actions.erc8286, send },
    };
  };
  return { config: structuredClone(config), module, prepare, approve };
}
export type LocalFrameHost = ReturnType<typeof createLocalFrameHost>;
