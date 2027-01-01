import type { Hex, PublicClient, TransactionReceipt } from "viem";
import { ErrorException } from "../errors";
import type { Action, RpcAction, TransactionAction } from "../types";
import { checkLogOrigin } from "./logs";

export const isTxHash = (value: unknown): value is Hex =>
  typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value);
// Control and bidi characters a host could slip into text.
const UNSAFE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const printable = (v: unknown) => String(v).replace(UNSAFE, "").slice(0, 200);

export interface InlineReceipt {
  reason?: unknown;
  status?: unknown;
  contractAddress?: unknown;
  transactionHash?: unknown;
}

interface InlineInterpreters {
  actionCallback?: (action: Action) => Promise<unknown>;
  dispatch?: (actions: Action[]) => Promise<unknown[]>;
}

export function checkSubmittedReceipt(receipt: TransactionReceipt, hash: Hex) {
  if (
    !isTxHash(hash) ||
    !isTxHash(receipt?.transactionHash) ||
    receipt.transactionHash.toLowerCase() !== hash.toLowerCase()
  )
    throw new ErrorException(`Unexpected transaction receipt for ${hash}`);
  if (receipt.status !== "success" && receipt.status !== "reverted")
    throw new ErrorException(
      `Missing execution status in the receipt for ${hash}`,
    );
  for (const log of receipt.logs ?? []) checkLogOrigin(receipt, log);
}

/** viem also resolves with the mined receipt of a cancellation or a
 * different call at the same nonce. Only a repricing preserves the call. */
export async function waitForSubmittedTransaction(
  client: PublicClient,
  hash: Hex,
  onRepriced?: (hash: Hex) => void,
): Promise<TransactionReceipt> {
  if (!isTxHash(hash)) throw new ErrorException("Invalid transaction hash");
  let expected = hash;
  let failure: ErrorException | undefined;
  const receipt = await client.waitForTransactionReceipt({
    hash,
    onReplaced({ reason, transaction, replacedTransaction }) {
      if (
        !isTxHash(transaction.hash) ||
        !isTxHash(replacedTransaction.hash) ||
        replacedTransaction.hash.toLowerCase() !== expected.toLowerCase()
      ) {
        failure = new ErrorException(
          `Unexpected transaction replacement for ${hash}`,
        );
      } else if (reason !== "repriced") {
        failure = new ErrorException(
          `Transaction ${expected} was ${reason} by ${transaction.hash}`,
          { name: "TransactionReplacedError" },
        );
      } else {
        expected = transaction.hash;
      }
    },
  });
  if (failure) throw failure;
  checkSubmittedReceipt(receipt, expected);
  if (expected !== hash) onRepriced?.(expected);
  return receipt;
}

/**
 * Send one transaction now, through the host, and return its receipt,
 * refused unless it succeeded. The action is a wallet transaction, or an
 * `eth_sendRawTransaction` RPC action carrying an already signed one.
 */
export async function sendInline(
  module: { getClient(): Promise<PublicClient> },
  interpreters: InlineInterpreters,
  action: TransactionAction | RpcAction,
): Promise<InlineReceipt> {
  const { actionCallback, dispatch } = interpreters;
  if (!actionCallback)
    throw new ErrorException(
      "this command needs an execution context with a wallet: it sends a transaction now.",
    );
  // Through `dispatch`, the send shows in a box.
  const result = dispatch
    ? (await dispatch([action]))[0]
    : await actionCallback(action);

  let receipt: InlineReceipt | undefined;
  if (typeof result === "string") {
    if (!isTxHash(result))
      throw new ErrorException(
        "the wallet answered with something that is not a transaction hash",
      );
    const client = await module.getClient();
    receipt = await waitForSubmittedTransaction(client, result);
  } else if (result && typeof result === "object") {
    const hash = (result as { transactionHash?: unknown }).transactionHash;
    if (hash !== undefined && !isTxHash(hash))
      throw new ErrorException(
        "Invalid transaction hash in the host's receipt",
      );
    if (!("status" in result) && isTxHash(hash)) {
      const client = await module.getClient();
      receipt = await waitForSubmittedTransaction(client, hash);
    } else receipt = result as InlineReceipt;
  }

  if (receipt?.status !== "success") {
    const status = receipt?.status;
    const reason = receipt?.reason;
    const what = "type" in action || action.to ? "transaction" : "deployment";
    throw new ErrorException(
      `the ${what} did not succeed${status !== undefined ? ` (status ${printable(status)})` : ""}${reason !== undefined ? `: ${printable(reason)}` : ""}`,
    );
  }
  return receipt;
}
