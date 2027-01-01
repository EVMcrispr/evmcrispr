import type { CommandReport, Reading } from "@evmcrispr/sdk";
import {
  activeSimMode,
  chainLabel,
  defineCommand,
  ErrorException,
  isNear,
  phrase,
  type SimulatedTransfer,
} from "@evmcrispr/sdk";
import type Bridges from "..";
import { resolveAdapter } from "../adapters/registry";
import type { BridgeAdapter, ClaimPlan } from "../adapters/types";
import {
  ambiguousTransfer,
  detectAdapter,
  onlyTransfer,
  simulatedAdapter,
} from "../utils/detect";
import { transferReading, transferTitle } from "../utils/follow";
import { findSourceReceipt } from "../utils/receipts";
import { givenTransfer } from "../utils/transfer";
import { NotClaimableYet } from "../utils/wait";

/** Mutable so tests can shorten it: how often a claim that is due soon is
 *  tried, and how often once its date has passed. */
export const claimTiming = { every: 15_000 };

/** Waits for a claim that is due soon: its plan, once it can be built. */
function claimReading(
  early: NotClaimableYet,
  build: () => Promise<ClaimPlan>,
): Reading<ClaimPlan> {
  let due = early;
  return {
    every: claimTiming.every,
    read: () => async () => {
      const { wait } = due;
      const stage = { ...wait!, over: 0 };
      if (Date.now() / 1000 < wait!.eta!.until) return stage;
      try {
        return { ...stage, end: "done", value: await build() };
      } catch (err) {
        if (!isSoon(err))
          return {
            detail: phrase("$message", { message: (err as Error).message }),
            end: "failed",
          };
        due = err;
        return { ...err.wait!, over: 0 };
      }
    },
  };
}

const isSoon = (err: unknown): err is NotClaimableYet =>
  err instanceof NotClaimableYet &&
  err.wait?.eta !== undefined &&
  isNear(err.wait.eta.until);

/** Claims a transfer the running simulation made, which has no attestation
 *  or proof outside it: the simulation stands in for those. */
async function claimSimulated(
  transfer: SimulatedTransfer,
  adapter: BridgeAdapter,
  {
    dstChainId,
    collected,
    report,
  }: {
    dstChainId: number;
    /** The claim is not sent by itself: a batch or a proposal takes it. */
    collected: boolean;
    report: CommandReport;
  },
) {
  const { srcChainId } = transfer;
  if (!adapter.buildClaim)
    throw new ErrorException(
      `${adapter.name} transfers don't need a claim step`,
    );
  if (transfer.dstChainId !== dstChainId)
    throw new ErrorException(
      `this transfer goes to ${chainLabel(transfer.dstChainId)}; switch to it before claiming`,
    );
  // One that is on its way is attested for the claim, which waits for it.
  if (transfer.state === "done")
    throw new ErrorException("this transfer has already arrived");

  const task = report.task(
    transferTitle("Claim", adapter, srcChainId, dstChainId),
    { before: 1 },
  );
  const actions = await transfer.claim(report, { collected, task });
  if (!actions.length) {
    await task.work("finalize it", async () => {});
    return;
  }
  return "from" in actions[0] && actions[0].from
    ? task.send("finalize it", actions, { noun: "finalization" })
    : task.send("receive it", actions, { noun: "claim" });
}

export default defineCommand({
  smartSupport: {
    kind: "static",
    reason:
      "Source receipts and external attestations/proofs must exist before the destination call is compiled.",
  },
  name: "claim",
  description:
    "Finalize a two-step bridge on the destination chain: mint a CCTP transfer once Circle has attested it, or prove and finalize a canonical L2 withdrawal. Run it after switching to the destination chain.",
  args: [
    {
      name: "transferId",
      type: ["string", "task"],
      description:
        "The transfer, as bridges:bridge gave it with => [$transfer], or the transaction hash of the bridge on the source chain",
    },
    {
      name: "index",
      type: "number",
      optional: true,
      description:
        "Which transfer of the transaction, counted from 0, when it holds several with the same adapter",
    },
  ],
  opts: [
    {
      name: "using",
      type: "bridge-adapter",
      description:
        "Adapter that initiated the transfer (default: detected from the source transaction)",
    },
    {
      name: "from-chain",
      type: "chain",
      description:
        "Source chain of the transfer (default: probed across supported chains)",
    },
  ],
  batchable: true,
  async run(
    module: Bridges,
    { transferId, index: given },
    { opts, interpreters, report },
  ) {
    const simulated = activeSimMode(module) !== null;
    const { hash, fromChain, using, index, named } = givenTransfer(
      module,
      transferId,
      {
        index: given,
        fromChain: opts["from-chain"],
        using: opts.using?.toString(),
      },
    );
    const dstChainId = await module.getChainId();

    const own = simulatedAdapter(
      module,
      hash,
      fromChain,
      using,
      index ?? named?.(),
    );
    const several = (adapter: BridgeAdapter) =>
      new ErrorException(
        `The transaction contains several ${adapter.name} transfers. Its hash alone cannot identify which one to claim: add its index, counted from 0.`,
      );
    if (own) {
      if (own.ambiguous) throw several(own.adapter);
      return claimSimulated(own.transfers[0], own.adapter, {
        dstChainId,
        collected:
          !interpreters.actionCallback ||
          interpreters.batchContext !== undefined,
        report,
      });
    }
    const src = await findSourceReceipt(module, hash, fromChain);
    const adapter = using
      ? await resolveAdapter(module, using, {
          srcChainId: src.chainId,
          dstChainId,
        })
      : detectAdapter(src);

    if (!adapter) {
      throw new ErrorException(
        `couldn't tell which bridge produced ${hash}; pass --using <adapter>`,
      );
    }
    const chosen = index ?? named?.(src);
    if (chosen === undefined && ambiguousTransfer(adapter, src))
      throw several(adapter);
    const only = onlyTransfer(adapter, src, chosen);
    if (!adapter.buildClaim) {
      throw new ErrorException(
        `${adapter.name} transfers don't need a claim step`,
      );
    }

    const build = () =>
      adapter.buildClaim!(module, only, dstChainId, {
        allowReattestation:
          !simulated &&
          !!interpreters.actionCallback &&
          !interpreters.batchContext,
      });
    let plan: ClaimPlan | undefined;
    let early: NotClaimableYet | undefined;
    try {
      plan = await build();
    } catch (err) {
      // One that is due within the hour is waited for, by a run that sends:
      // not by one that collects actions (a batch), nor by a simulation,
      // whose fork does not see what the chain does meanwhile.
      if (
        !isSoon(err) ||
        simulated ||
        !interpreters.actionCallback ||
        interpreters.batchContext
      )
        throw err;
      early = err;
    }
    const { amount } = plan ?? early!;
    const total = 1 + adapter.stepsAfterSend(src.chainId, dstChainId);
    const over = plan ? plan.before : 1 + early!.wait!.over;
    const task = report.task(
      transferTitle("Claim", adapter, src.chainId, dstChainId, amount),
      { before: over },
    );
    if (!plan) {
      // Every step it has while it counts down: the countdown's own, then
      // what is left of the transfer.
      task.plan(
        Array.from({ length: 1 + total - over }, () => ({
          title: "" as const,
        })),
      );
      plan = await task.until(1, claimReading(early!, build));
    }

    const { actions, step, before } = plan;
    return task.send(step.does, actions, step).wait(
      Math.max(0, total - before - actions.length),
      transferReading(
        module,
        adapter,
        src.chainId,
        { dstChainId, amount },
        // Redeeming several tickets takes one action each but still
        // completes only one stage of the transfer.
        {
          hash,
          over: Math.min(total - 1, before - 1 + actions.length),
          ...(chosen === undefined ? {} : { index: () => chosen }),
        },
      ),
    );
  },
});
