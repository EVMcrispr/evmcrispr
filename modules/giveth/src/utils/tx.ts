import type { Task, TransactionAction } from "@evmcrispr/sdk";
import {
  descriptionOf,
  ErrorException,
  lowerFirst,
  phrase,
} from "@evmcrispr/sdk";

/**
 * Sends `actions` one by one, now, each as a step of `task` that says what
 * it was `described` as, and returns the hash of each: the Giveth backend
 * records donations by transaction hash. They are stamped with the current
 * chain id so the host sends them on the right network.
 */
export async function sendNow(
  task: Task,
  actions: TransactionAction[],
  chainId: number,
): Promise<string[]> {
  const hashes: string[] = [];
  /** What stays on chain whatever comes next. */
  const left: string[] = [];
  const many = actions.length > 1;
  for (const [i, action] of actions.entries()) {
    const { does, noun, leaves } = descriptionOf(action)!;
    action.chainId = chainId;
    const receipt = (await task.ask(does, action, {
      say: (status) =>
        many
          ? phrase("$turn of $total, $step: $status", {
              turn: i + 1,
              total: actions.length,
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
    hashes.push(receipt.transactionHash);
    if (leaves) left.push(leaves);
  }
  return hashes;
}
