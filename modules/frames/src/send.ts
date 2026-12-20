import {
  type ModuleAction,
  type ModuleActionSendCtx,
  words,
} from "@evmcrispr/sdk";
import { sendProofFrameTransaction } from "@evmcrispr/viem-frames";
import { describeProofAction, proofLabels } from "./describe";
import type { FrameAccountHost, ProofActionData } from "./frame-action";
import { checkProofAccount, proofReview } from "./proof-account";

export async function sendProofAction(
  input: ModuleAction<ProofActionData>,
  ctx: ModuleActionSendCtx,
  host: FrameAccountHost,
) {
  if (ctx.reviewedAction !== input)
    throw Error("ERC-8286 requires explicit host review before signing");
  const action = structuredClone(input);
  const signal =
    host.signal && ctx.signal
      ? AbortSignal.any([host.signal, ctx.signal])
      : (host.signal ?? ctx.signal);
  const serialize = (value: unknown) =>
    JSON.stringify(value, (_, v) => (typeof v === "bigint" ? String(v) : v));
  const expected = serialize(action.description);
  async function check() {
    signal?.throwIfAborted();
    const walletChain = await ctx.walletClient.getChainId().catch(() => {
      signal?.throwIfAborted();
      throw Error("Could not verify the wallet chain");
    });
    if (walletChain !== action.chainId) throw Error("Wallet chain changed");
    const data = await checkProofAccount(host, action, signal);
    if (
      data.nonce !== action.data.nonce ||
      data.network !== action.data.network ||
      serialize(data.selection) !== serialize(action.data.selection) ||
      serialize(describeProofAction({ ...action, data })) !== expected
    )
      throw Error("ERC-8286 review changed");
    return data;
  }
  const data = await check();
  const review = proofReview(data);
  const result = await sendProofFrameTransaction(review, {
    ...host,
    signal,
    request: (q) =>
      host.rpc.request(q.method === "eth_chainId" ? { method: q.method } : q, {
        retryCount: 0,
        signal,
      }),
    async revalidate(review, stage) {
      await host.revalidate?.(review, stage);
      await check();
    },
    onSent(hash) {
      ctx.onSent?.(hash);
      host.onSent?.(hash);
    },
  });
  const labels = proofLabels(data);
  ctx.report.note(words`Signed preflight ${result.preflight}`);
  const frames = result.frames.map((frame) => {
    const label = labels[frame.index];
    ctx.report.note(words`${label} · ${frame.outcome}`);
    return { ...frame, label };
  });
  if (frames.some((f) => f.outcome === "reverted"))
    throw Error(
      `A frame reverted in ${result.txHash}. See the outcomes of each frame.`,
    );
  return {
    ...result,
    frames,
    status: "success",
    transactionHash: result.txHash,
    logs: frames.flatMap((f) => f.logs),
  };
}
