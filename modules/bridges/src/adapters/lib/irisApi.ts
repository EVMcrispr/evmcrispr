import { ErrorException } from "@evmcrispr/sdk";
import type { Hex } from "viem";
import { IRIS_API } from "../../addresses";

/**
 * Client for Circle's Iris attestation service (v2 API).
 * https://developers.circle.com/stablecoins/reference
 */

export interface IrisMessage {
  status: "pending_confirmations" | "complete" | string;
  message: Hex;
  attestation: Hex | "PENDING" | null;
  /** The nonce Circle assigned: the message emitted on the source chain
   *  carries zero, the attested one this. */
  eventNonce?: Hex;
  /** Why Circle holds a transfer back, when it says. */
  delayReason?:
    | "insufficient_fee"
    | "amount_above_max"
    | "insufficient_allowance_available"
    | string
    | null;
}

/** What Circle's `delayReason` means, in a sentence. */
export const IRIS_DELAY_REASONS: Record<string, string> = {
  insufficient_fee:
    "the fee paid is too low for a fast transfer, so it waits for the source chain to finalize",
  amount_above_max:
    "the amount is above Circle's limit for a fast transfer, so it waits for the source chain to finalize",
  insufficient_allowance_available:
    "Circle's fast-transfer allowance is used up for now, so it waits for the source chain to finalize",
};

/**
 * Ask Circle to sign a message again: an attestation whose
 * `expirationBlock` passed no longer works on the destination chain.
 */
export async function requestReattestation(nonce: Hex): Promise<void> {
  const res = await fetch(`${IRIS_API}/v2/reattest/${nonce}`, {
    method: "POST",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new ErrorException(
      `Circle refused to re-attest this transfer (${res.status}): ${await res.text()}`,
    );
  }
}

export async function fetchIrisMessages(
  sourceDomain: number,
  txHash: Hex,
): Promise<IrisMessage[]> {
  const url = `${IRIS_API}/v2/messages/${sourceDomain}?transactionHash=${txHash}`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (res.status === 404) return [];
  if (!res.ok) {
    throw new ErrorException(
      `Circle Iris API request failed (${res.status}): ${await res.text()}`,
    );
  }
  const body = (await res.json()) as { messages?: IrisMessage[] };
  return body.messages ?? [];
}
