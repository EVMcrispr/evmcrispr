import type { Reading } from "@evmcrispr/sdk";
import { defineCommand, ErrorException, isNear, words } from "@evmcrispr/sdk";
import type Bridges from "..";
import { ADAPTERS, resolveAdapter } from "../adapters/registry";
import type { BridgeAdapter, ClaimPlan } from "../adapters/types";
import { resolveChainId } from "../argTypes";
import { transferReading, transferTitle } from "../utils/follow";
import {
  assertTxHash,
  findSourceReceipt,
  type SourceTx,
} from "../utils/receipts";
import { activeSimMode } from "../utils/sim";
import { NotClaimableYet } from "../utils/wait";

/** Match the source receipt's logs against each adapter's watched topics. */
function detectAdapter(src: SourceTx): BridgeAdapter | undefined {
  const topics = new Set(
    src.logs.flatMap((l) => (l.topics?.[0] ? [l.topics[0].toLowerCase()] : [])),
  );
  const addresses = new Set(src.logs.map((l) => l.address.toLowerCase()));

  return Object.values(ADAPTERS).find((adapter) => {
    const events = adapter.relayHandler?.sourceEvents(src.chainId) ?? [];
    return events.some(
      (event) =>
        topics.has(event.topic.toLowerCase()) &&
        (!event.address || addresses.has(event.address.toLowerCase())),
    );
  });
}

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
          return { detail: words`${(err as Error).message}`, end: "failed" };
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

export default defineCommand<Bridges>({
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
      type: "string",
      description: "Transaction hash of the bridge on the source chain",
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
  async run(module, { transferId }, { opts, interpreters, report }) {
    if (activeSimMode(module)) {
      throw new ErrorException(
        "the simulation auto-relays bridge transfers when you switch to the destination chain, so claim is unnecessary inside sim:fork",
      );
    }

    const hash = assertTxHash(String(transferId));
    const fromChain = opts["from-chain"]
      ? resolveChainId(opts["from-chain"])
      : undefined;
    const src = await findSourceReceipt(module, hash, fromChain);
    const dstChainId = await module.getChainId();

    const using = opts.using as string | undefined;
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
    if (!adapter.buildClaim) {
      throw new ErrorException(
        `${adapter.name} transfers don't need a claim step`,
      );
    }

    const build = () => adapter.buildClaim!(module, src, dstChainId);
    let plan: ClaimPlan | undefined;
    let early: NotClaimableYet | undefined;
    try {
      plan = await build();
    } catch (err) {
      // One that is due within the hour is waited for, by a run that sends:
      // not by one that collects actions (a batch).
      if (
        !isSoon(err) ||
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
    return task
      .send(step.does, actions, step)
      .wait(
        Math.max(0, total - before - actions.length),
        transferReading(
          module,
          adapter,
          src.chainId,
          { dstChainId, amount },
          { hash, over: before - 1 + actions.length },
        ),
      );
  },
});
