import type { ModuleAction, ModuleActionSendCtx } from "@evmcrispr/sdk";
import { type Hex, keccak256, stringToHex } from "viem";
import { describeProofAction } from "./describe";
import type { ProofActionData } from "./frame-action";
import type { simulateProofFrameTransaction } from "./simulate/proof";

type Action = ModuleAction<ProofActionData>;
export function digest(value: unknown) {
  return keccak256(
    stringToHex(
      JSON.stringify(value, (_, v) =>
        typeof v === "bigint" ? { bigint: String(v) } : v,
      ),
    ),
  );
}

export function bodyOutcomes(
  frames: { status: string; rolledBack: boolean }[],
) {
  return digest(
    frames.slice(2).map(({ status, rolledBack }) => [status, rolledBack]),
  );
}

export function estimateFor(
  baseFee: bigint,
  {
    gasUsed,
    fee,
    gasPrice,
    maxCost,
    execution,
    frameReceipts,
  }: Pick<
    Awaited<ReturnType<typeof simulateProofFrameTransaction>>,
    "gasUsed" | "fee" | "gasPrice" | "maxCost" | "execution" | "frameReceipts"
  >,
) {
  return {
    baseFee,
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

type Prepared = {
  input: ModuleAction;
  fingerprint: Hex;
  digest: Hex;
  signal?: AbortSignal;
  approved: boolean;
  baseFee: bigint;
  outcomes: Hex;
};

/** A per-run gate. A cloned worker action may consume the approval only
 * after core has explicitly bound it and its complete fingerprint matches. */
export function approvalGate<R>(
  config: { deployment: { chainId: bigint } },
  check: (action: Action, signal?: AbortSignal) => Promise<ProofActionData>,
  build: (data: ProofActionData) => R,
  rehearse: (
    action: Action,
    review: R,
    signal?: AbortSignal,
  ) => Promise<ReturnType<typeof estimateFor>>,
) {
  let prepared: Prepared | undefined;
  let generation = 0;

  async function prepare(input: ModuleAction, signal?: AbortSignal) {
    const current = ++generation;
    prepared = undefined;
    try {
      signal?.throwIfAborted();
      const action = structuredClone(input) as Action;
      if (
        action.type !== "module" ||
        action.module !== "frames" ||
        action.kind !== "erc8286" ||
        action.chainId !== Number(config.deployment.chainId)
      )
        throw Error();
      const fingerprint = digest(action);
      const data = await check(action, signal);
      const description = describeProofAction({ ...action, data });
      if (digest({ ...action, data, description }) !== fingerprint)
        throw Error();
      const review = build(data);
      const estimate = await rehearse(action, review, signal);
      signal?.throwIfAborted();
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

  function consume(input: Action, ctx: ModuleActionSendCtx) {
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

    if (signal?.aborted) throw Error("Local Frames execution cancelled");
    return { ...pending, signal };
  }
  return { prepare, approve, consume };
}
