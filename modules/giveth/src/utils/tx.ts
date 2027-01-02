import type { Task, TransactionAction } from "@evmcrispr/sdk";
import {
  descriptionOf,
  ErrorException,
  lowerFirst,
  phrase,
} from "@evmcrispr/sdk";

export interface DonationResult {
  txHash: string;
  tipTxHash?: string;
  /** Rethrow after recording the confirmed donation. */
  tipFailure?: { error: unknown };
}

/**
 * Sends `actions` one by one, now, each as a step of `task` that says what
 * it was `described` as. The last mandatory action is the donation.
 * A separate tip can fail after that donation has already settled.
 * Stamp each transaction with the current chain id for the host.
 */
export async function sendNow(
  task: Task,
  actions: TransactionAction[],
  chainId: number,
  tip?: TransactionAction,
): Promise<DonationResult> {
  const total = actions.length + (tip ? 1 : 0);
  /** What stays on chain whatever comes next. */
  const left: string[] = [];
  const many = total > 1;
  const send = async (action: TransactionAction, i: number) => {
    const { does, noun, leaves } = descriptionOf(action)!;
    action.chainId = chainId;
    const receipt = (await task.ask(does, action, {
      say: (status) =>
        many
          ? phrase("$turn of $total, $step: $status", {
              turn: i + 1,
              total,
              step: does,
              status,
            })
          : status,
      failed: (reason) =>
        many
          ? [
              reason === "Reverted"
                ? `The ${noun} reverted`
                : `The ${noun} was not made: ${lowerFirst(reason)}`,
              ...left,
            ].join(". ")
          : undefined,
    })) as { transactionHash?: unknown };
    if (typeof receipt.transactionHash !== "string")
      throw new ErrorException(
        "couldn't obtain the transaction hash from the wallet",
      );
    if (leaves) left.push(leaves);
    return receipt.transactionHash;
  };
  let txHash: string | undefined;
  for (const [i, action] of actions.entries()) txHash = await send(action, i);
  if (!txHash) throw new ErrorException("Missing donation transaction");
  if (!tip) return { txHash };
  try {
    return { txHash, tipTxHash: await send(tip, actions.length) };
  } catch (error) {
    return { txHash, tipFailure: { error } };
  }
}
