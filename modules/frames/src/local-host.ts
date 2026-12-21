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
import { type Hex, keccak256, stringToHex } from "viem";
import { actions, stageProofSimulation } from "./actions";
import { describeProofAction } from "./describe";
import type { ProofActionData } from "./frame-action";
import Frames from "./index";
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

function digest(value: unknown) {
  return keccak256(
    stringToHex(
      JSON.stringify(value, (_, v) =>
        typeof v === "bigint" ? { bigint: String(v) } : v,
      ),
    ),
  );
}

function bodyOutcomes(frames: { status: string; rolledBack: boolean }[]) {
  return digest(
    frames.slice(2).map(({ status, rolledBack }) => [status, rolledBack]),
  );
}

async function preview(
  adapter: LocalFrameAdapter,
  action: Action,
  review: ProofFrameReview,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const sim = await adapter.openFork(signal, structuredClone(action));
  const { gasUsed, fee, gasPrice, maxCost, execution, frameReceipts } =
    await simulateProofFrameTransaction(review, sim, { signal });
  signal?.throwIfAborted();
  return {
    baseFee: sim.baseFee,
    gasUsed,
    fee,
    gasPrice,
    maxCost,
    execution,
    frames: frameReceipts.map(
      ({ status, rolledBack, gasUsed, stateGasUsed }) => ({
        status,
        rolledBack,
        gasUsed,
        stateGasUsed,
      }),
    ),
  };
}

export interface LocalFramePreparation {
  description: ModuleAction["description"];
  review: ProofFrameReview;
  estimate: Awaited<ReturnType<typeof preview>>;
  digest: Hex;
}
type Prepared = {
  input: ModuleAction;
  fingerprint: Hex;
  digest: Hex;
  signal?: AbortSignal;
  approved: boolean;
  baseFee: bigint;
  outcomes: Hex;
};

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
  let prepared: Prepared | undefined;
  let generation = 0;

  async function prepare(
    input: ModuleAction,
    signal?: AbortSignal,
  ): Promise<LocalFramePreparation> {
    const current = ++generation;
    prepared = undefined;
    try {
      signal?.throwIfAborted();
      const action = structuredClone(input) as Action;
      if (
        action.type !== "module" ||
        action.module !== "frames" ||
        action.kind !== "erc8286" ||
        action.chainId !== 31337
      )
        throw Error();
      const fingerprint = digest(action);
      const data = await checkProofAccount(reads, action, signal);
      const description = describeProofAction({ ...action, data });
      if (digest({ ...action, data, description }) !== fingerprint)
        throw Error();
      const review = proofReview(data);
      const estimate = await preview(adapter, action, review, signal);
      if (current !== generation || digest(input) !== fingerprint)
        throw Error();
      const hash = digest({ config, fingerprint, review, estimate });
      prepared = {
        input,
        fingerprint,
        digest: hash,
        signal,
        approved: false,
        baseFee: estimate.baseFee,
        outcomes: bodyOutcomes(estimate.frames),
      };
      return { description, review, estimate, digest: hash };
    } catch {
      throw Error("Local Frames validation or rehearsal failed");
    }
  }
  function approve(action: ModuleAction, hash: Hex) {
    if (
      !prepared ||
      prepared.approved ||
      prepared.input !== action ||
      prepared.signal?.aborted ||
      prepared.digest !== hash ||
      prepared.fingerprint !== digest(action)
    ) {
      prepared = undefined;
      throw Error("Missing or stale local Frames approval");
    }
    prepared.approved = true;
  }

  async function send(input: Action, ctx: ModuleActionSendCtx) {
    const pending = prepared;
    prepared = undefined;
    if (
      !pending?.approved ||
      ctx.reviewedAction !== input ||
      digest(input) !== pending.fingerprint
    )
      throw Error("Local Frames approval required");
    const signal =
      pending.signal && ctx.signal
        ? AbortSignal.any([pending.signal, ctx.signal])
        : (pending.signal ?? ctx.signal);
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
