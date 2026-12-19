import { ErrorException, fetchJson, WebRequestError } from "@evmcrispr/sdk";
import type { Address } from "viem";
import { ACROSS_API } from "../../addresses";

/** Client for Across's app API (suggested fees + deposit status). */

export interface AcrossFeeResponse {
  totalRelayFee: { pct: string; total: string };
  timestamp: string;
  fillDeadline?: string;
  exclusiveRelayer?: Address;
  exclusivityDeadline?: string | number;
  outputToken?: Address;
  outputAmount?: string;
  isAmountTooLow?: boolean;
  spokePoolAddress?: Address;
}

export async function fetchSuggestedFees(params: {
  inputToken: Address;
  outputToken: Address;
  originChainId: number;
  destinationChainId: number;
  amount: bigint;
  recipient?: Address;
}): Promise<AcrossFeeResponse> {
  const query = new URLSearchParams({
    inputToken: params.inputToken,
    outputToken: params.outputToken,
    originChainId: String(params.originChainId),
    destinationChainId: String(params.destinationChainId),
    amount: params.amount.toString(),
    ...(params.recipient ? { recipient: params.recipient } : {}),
  });
  const fees = await fetchJson<AcrossFeeResponse>(
    `${ACROSS_API}/suggested-fees?${query}`,
    { service: "Across" },
  );
  if (fees.isAmountTooLow) {
    throw new ErrorException(
      "Across rejected the deposit: amount is too low to cover relay fees",
    );
  }
  return fees;
}

export async function fetchDepositStatus(
  originChainId: number,
  depositId: bigint,
): Promise<{
  status?: string;
  fillTx?: string;
  depositRefundTxHash?: string | null;
}> {
  const query = new URLSearchParams({
    originChainId: String(originChainId),
    depositId: depositId.toString(),
  });
  try {
    return await fetchJson(`${ACROSS_API}/deposit/status?${query}`, {
      service: "Across",
    });
  } catch (err) {
    // Not listed yet.
    if (err instanceof WebRequestError) return {};
    throw err;
  }
}
