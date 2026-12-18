import type { Hex, PublicClient } from "viem";
import { ErrorException } from "../errors";
import type { Action, RpcAction, TransactionAction } from "../types";

const HASH = /^0x[0-9a-fA-F]{64}$/;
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
    if (!HASH.test(result))
      throw new ErrorException(
        "the wallet answered with something that is not a transaction hash",
      );
    const client = await module.getClient();
    receipt = await client.waitForTransactionReceipt({ hash: result as Hex });
  } else if (result && typeof result === "object") {
    const hash = (result as { transactionHash?: unknown }).transactionHash;
    if (!("status" in result) && typeof hash === "string" && HASH.test(hash)) {
      const client = await module.getClient();
      receipt = await client.waitForTransactionReceipt({ hash: hash as Hex });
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
