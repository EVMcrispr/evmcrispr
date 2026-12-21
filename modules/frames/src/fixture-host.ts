import {
  type ModuleAction,
  type ModuleActionSendCtx,
  words,
} from "@evmcrispr/sdk";
import {
  type Devnet0Review,
  finalizeDevnet0Transaction,
  type LeanSphincsSigner,
} from "@evmcrispr/viem-frames";
import { concatHex, zeroHash } from "viem";
import { actions } from "./actions";
import {
  checkDevnet0Action,
  type Devnet0FixtureConfig,
  fixtureReview,
  snapshotDevnet0Fixture,
  verifyFixtureNetwork,
} from "./devnet0-fixture";
import { devnet0FrameAccount } from "./devnet0-validator";
import {
  type Devnet0FixtureContext,
  deliverFixture,
  type FixtureStatus,
  type FixtureTransport,
  lookupFixture,
} from "./fixture-delivery";
import type { ProofActionData } from "./frame-action";
import Frames from "./index";
import {
  approvalGate,
  bodyOutcomes,
  digest,
  estimateFor,
} from "./local-approval";
import type { LocalFrameConfig } from "./local-config";
import {
  createLocalFrameHost,
  type LocalFrameAdapter,
  type LocalFrameHost,
  type LocalFramePreparation,
  localFrameReader,
} from "./local-host";
import {
  type LocalFrameContext,
  type LocalFrameStatus,
  recoverLocalFrame,
} from "./local-status";
import { simulateDevnet0Transaction } from "./simulate/proof";

type Action = ModuleAction<ProofActionData>;
export interface Devnet0FixtureAdapter extends FixtureTransport {
  config: Devnet0FixtureConfig;
  signer: LeanSphincsSigner;
  openFork: LocalFrameAdapter["openFork"];
}

export type FrameConfig = LocalFrameConfig | Devnet0FixtureConfig;
export type FrameAdapter = LocalFrameAdapter | Devnet0FixtureAdapter;
export type FrameStatus = LocalFrameStatus | FixtureStatus;
export type FrameContext = LocalFrameContext | Devnet0FixtureContext;
export type FramePreparation =
  | LocalFramePreparation
  | (Omit<LocalFramePreparation, "review"> & { review: Devnet0Review });
export type FrameHost = Omit<LocalFrameHost, "config" | "prepare"> & {
  config: FrameConfig;
  prepare(
    action: ModuleAction,
    signal?: AbortSignal,
  ): Promise<FramePreparation>;
};

function isFixture(config: FrameConfig): config is Devnet0FixtureConfig {
  if (!("format" in config)) return false;
  if (config.format !== "devnet0-local") throw Error("Unknown Frames fixture");
  return true;
}

export function devnet0FixtureReader(
  input: Devnet0FixtureConfig,
): typeof Frames {
  const config = snapshotDevnet0Fixture(input);
  return class extends Frames {
    override readonly devnet0Fixture = config;
  };
}

export function frameReader(config: FrameConfig): typeof Frames {
  return isFixture(config)
    ? devnet0FixtureReader(config)
    : localFrameReader(config);
}

type StatusAdapter =
  | Pick<Devnet0FixtureAdapter, "config" | "wait">
  | Pick<LocalFrameAdapter, "config" | "wait">;
function fixtureAdapter<T extends StatusAdapter>(
  adapter: T,
): adapter is Extract<T, { config: Devnet0FixtureConfig }> {
  return isFixture(adapter.config);
}

/** Restore only public identifiers. The trusted local transport holds the
 * operation layout that determines whether a call was rolled back. */
export async function recoverFrame(
  adapter: StatusAdapter,
  input: FrameContext,
  signal?: AbortSignal,
): Promise<FrameStatus> {
  try {
    if (!fixtureAdapter(adapter)) {
      if ("format" in input) throw Error();
      return await recoverLocalFrame(adapter, input, signal);
    }
    const config = snapshotDevnet0Fixture(adapter.config);
    const context = structuredClone(input);
    if (
      !("format" in context) ||
      context.format !== "devnet0-local" ||
      Object.keys(context).length !== 5 ||
      context.chainId !== 705632405 ||
      context.genesisHash !== config.deployment.genesisHash ||
      context.payer !==
        devnet0FrameAccount({ publicKey: config.publicKey }).account ||
      typeof context.txHash !== "string" ||
      !/^0x[0-9a-f]{64}$/.test(context.txHash) ||
      context.txHash === zeroHash
    )
      throw Error();
    await verifyFixtureNetwork(config, signal);
    const result = await lookupFixture(adapter, context, signal);
    return typeof result === "string"
      ? { context, state: result }
      : { context, state: "included", frames: result.frames };
  } catch {
    throw Error("Local Frames status unavailable");
  }
}

export function createFrameHost(
  adapter: FrameAdapter,
  notify?: (status: FrameStatus) => void,
): FrameHost {
  if (!fixtureAdapter(adapter)) return createLocalFrameHost(adapter, notify);
  const transport = adapter;
  const config = snapshotDevnet0Fixture(adapter.config);
  const { signer } = adapter;
  if (
    signer?.publicKey !== config.publicKey ||
    ![
      signer.sign,
      signer.verify,
      adapter.openFork,
      adapter.send,
      adapter.wait,
    ].every((fn) => typeof fn === "function") ||
    ![undefined, 0, 1].includes(adapter.maxRetries)
  )
    throw Error("Invalid Devnet 0 fixture adapter");
  const check = (action: Action, signal?: AbortSignal) =>
    checkDevnet0Action(config, action, signal);
  async function preview(
    action: Action,
    review: Devnet0Review,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const fork = await adapter.openFork(signal, structuredClone(action));
    return estimateFor(
      fork.baseFee,
      await simulateDevnet0Transaction(review, fork, { signal }),
    );
  }
  const { prepare, approve, consume } = approvalGate(
    config,
    check,
    fixtureReview,
    preview,
  );
  async function send(input: Action, ctx: ModuleActionSendCtx) {
    try {
      const pending = consume(input, ctx);
      const { signal, fingerprint } = pending;
      const action = structuredClone(input);
      const review = fixtureReview(action.data);
      async function unchanged() {
        signal?.throwIfAborted();
        if ((await ctx.walletClient.getChainId()) !== action.chainId)
          throw Error();
        const data = await check(action, signal);
        if (digest({ ...action, data }) !== fingerprint) throw Error();
        const estimate = await preview(action, review, signal);
        if (
          digest({ config, fingerprint, review, estimate }) !==
            pending.digest ||
          signer.publicKey !== config.publicKey
        )
          throw Error();
        signal?.throwIfAborted();
      }
      await unchanged();
      signal?.throwIfAborted();
      const signature = await signer.sign(
        concatHex([review.sigHash, "0x00000000"]),
        signal,
      );
      signal?.throwIfAborted();
      const { serialized, txHash } = finalizeDevnet0Transaction(review, [
        concatHex([config.publicKey, signature]),
      ]);
      const context: Devnet0FixtureContext = {
        format: "devnet0-local",
        chainId: 705632405,
        genesisHash: config.deployment.genesisHash,
        txHash,
        payer: review.request.sender,
      };
      const result = await deliverFixture(
        transport,
        context,
        review,
        serialized,
        {
          signal,
          notify,
          onSent: ctx.onSent,
          async beforeSend() {
            await unchanged();
            const fork = await adapter.openFork(
              signal,
              structuredClone(action),
            );
            if (fork.baseFee !== pending.baseFee) throw Error();
            const signed = await simulateDevnet0Transaction(review, fork, {
              signal,
              rawTransaction: serialized,
              verifyLeanSphincs: signer.verify.bind(signer),
            });
            if (
              signed.txHash !== txHash ||
              signed.authorization !== "verified" ||
              bodyOutcomes(signed.frameReceipts) !== pending.outcomes
            )
              throw Error();
          },
        },
      );
      for (const f of result.frames)
        ctx.report.note(words`Simulated frame ${f.index + 1} · ${f.outcome}`);
      if (result.frames.some((f) => f.outcome !== "committed")) throw Error();
      return {
        ...result,
        status: "success",
        transactionHash: txHash,
        logs: result.frames.flatMap((f) => f.logs),
      };
    } catch {
      throw Error("Local Devnet 0 Frames execution failed");
    }
  }
  const Reader = devnet0FixtureReader(config);
  const module: typeof Frames = class extends Reader {
    static override readonly actions: typeof actions = {
      erc8286: { ...actions.erc8286, send },
    };
  };
  return { config: structuredClone(config), module, prepare, approve };
}
