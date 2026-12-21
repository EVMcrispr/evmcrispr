import {
  type ModuleAction,
  type ModuleActionSendCtx,
  RevertError,
} from "@evmcrispr/sdk";
import type { Hex } from "viem";
import { nativeFrames } from "./actions";
import type Accounts from "./index";
import { nativeReader } from "./index";
import { address, checkIntent, hash, quantity, snapshot } from "./native";
import { Refused, rehearse, request, same } from "./native-client";
import type {
  NativeAdapter,
  NativeConfig,
  NativeContext,
  NativeIntent,
  NativeReceipt,
  NativeReview,
  NativeStatus,
} from "./native-types";

function checkedAction(config: NativeConfig, input: ModuleAction) {
  const action = structuredClone(input) as ModuleAction<NativeIntent>;
  checkIntent(action.data);
  const { sessionId, account, calls, maxFeeWei, signers, validator } =
    action.data;
  const intent: NativeIntent = {
    sessionId,
    account,
    calls: Array.from(calls, ({ to, value }) => ({ to, value })),
    maxFeeWei,
    ...(signers !== undefined ? { signers } : {}),
    ...(validator !== undefined ? { validator } : {}),
  };
  const expected = nativeFrames.create({
    chainId: 31337,
    from: account,
    data: intent,
  });
  if (sessionId !== config.sessionId || !same(action, expected))
    throw Error("Invalid local Frames action");
  return expected;
}

function included(
  context: NativeContext,
  receipt: NativeReceipt,
): NativeStatus {
  if (
    !same(receipt?.context, context) ||
    !Number.isSafeInteger(receipt.revision) ||
    receipt.revision !== context.revision + 1 ||
    !["success", "reverted"].includes(receipt.status) ||
    !quantity(receipt.gasUsed) ||
    receipt.gasUsed === "0" ||
    !quantity(receipt.fee) ||
    BigInt(receipt.fee) !== 2n * BigInt(receipt.gasUsed)
  )
    throw Error("Invalid local Frames receipt");
  return { state: "included", context, receipt };
}

/** Public read-only recovery. Do not retry an uncertain submission. */
export async function recoverNative(
  adapter: NativeAdapter,
  input: NativeContext,
): Promise<NativeStatus> {
  const config = snapshot(adapter.config);
  const { payer, revision, txHash } = input;
  const context: NativeContext = {
    format: "native-local",
    chainId: 31337,
    sessionId: config.sessionId,
    genesisHash: config.deployment.genesisHash,
    payer,
    revision,
    txHash,
  };
  if (
    !same(context, input) ||
    !address(payer) ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    !hash(txHash)
  )
    throw Error("Invalid local Frames receipt context");
  const receipt = await request(config, "native_receipt", [context]);
  return receipt === null
    ? { state: "pending", context }
    : included(context, receipt);
}

interface Prepared {
  input: ModuleAction;
  action: ModuleAction<NativeIntent>;
  review: NativeReview;
  signal?: AbortSignal;
  approved: boolean;
}

/** One gate per run. Core can clone the approved action across a worker boundary. */
export function createNativeHost(
  adapter: NativeAdapter,
  notify?: (status: NativeStatus) => void,
) {
  const config = snapshot(adapter.config);
  const { token } = adapter;
  if (typeof token !== "string" || !/^[-a-zA-Z0-9._~+/]+=*$/.test(token))
    throw Error("Invalid local Frames token");
  let pending: Prepared | undefined;
  let generation = 0;
  async function prepare(input: ModuleAction, signal?: AbortSignal) {
    const current = ++generation;
    pending = undefined;
    signal?.throwIfAborted();
    const action = checkedAction(config, input);
    const review = await rehearse(config, action.data, signal);
    signal?.throwIfAborted();
    if (generation !== current || !same(action, input))
      throw Error("Local Frames action changed");
    pending = { input, action, review, approved: false, signal };
    return structuredClone(review);
  }
  function approve(action: ModuleAction, digest: Hex) {
    if (
      !pending ||
      pending.approved ||
      pending.input !== action ||
      pending.signal?.aborted ||
      pending.review.digest !== digest ||
      !same(pending.action, action)
    ) {
      pending = undefined;
      throw Error("Missing or stale local Frames approval");
    }
    pending.approved = true;
  }
  async function send(
    input: ModuleAction<NativeIntent>,
    ctx: ModuleActionSendCtx,
  ) {
    const approved = pending;
    pending = undefined;
    if (
      !approved?.approved ||
      ctx.reviewedAction !== input ||
      !same(input, approved.action)
    )
      throw Error("Local Frames approval required");
    const { review, action } = approved;
    const signal =
      approved.signal && ctx.signal
        ? AbortSignal.any([approved.signal, ctx.signal])
        : (approved.signal ?? ctx.signal);
    signal?.throwIfAborted();
    if (
      !same(review, await rehearse(config, action.data, signal)) ||
      !same(input, action)
    )
      throw Error("Local Frames review changed");
    const context: NativeContext = {
      format: "native-local",
      chainId: 31337,
      genesisHash: config.deployment.genesisHash,
      sessionId: config.sessionId,
      payer: review.info.account,
      revision: review.info.revision,
      txHash: review.txHash,
    };
    signal?.throwIfAborted();
    notify?.({ state: "submitting", context: structuredClone(context) });
    signal?.throwIfAborted();
    const status = await request(
      config,
      "native_commit",
      [action.data, review.digest],
      signal,
      token,
    ).then(
      (receipt) => included(context, receipt),
      async (error): Promise<NativeStatus> => {
        if (error instanceof Refused) {
          notify?.({ state: "refused", context });
          throw error;
        }
        // A transport failure or cancellation after dispatch can race inclusion.
        return recoverNative({ config, token }, context).catch(() => ({
          state: "pending" as const,
          context,
        }));
      },
    );
    const { receipt } = status;
    if (
      receipt &&
      (BigInt(receipt.fee) > BigInt(action.data.maxFeeWei) ||
        receipt.status !== review.execution)
    )
      throw Error("Local Frames receipt differs from review");
    notify?.(structuredClone(status));
    if (!receipt)
      throw Error(
        "Local Frames acknowledgement pending. Check status before continuing.",
      );
    ctx.onSent?.(context.txHash);
    if (receipt.status === "reverted")
      throw new RevertError(
        `Local Frames payment reverted in ${context.txHash}. Charged ${receipt.fee} wei.`,
      );
    return { ...receipt, transactionHash: context.txHash, logs: [] };
  }

  const Reader = nativeReader(config);
  const module: typeof Accounts = class extends Reader {
    static override readonly actions = {
      ...Reader.actions,
      nativeFrames: { ...nativeFrames, send },
    };
  };
  return { config: structuredClone(config), module, prepare, approve };
}

export type NativeHost = ReturnType<typeof createNativeHost>;
